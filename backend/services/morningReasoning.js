// The 09:00 AI run is advisory. Its lifecycle and findings are independent
// of both the rule-based desk snapshot and validated payment operations.
import {createHash, randomUUID} from "node:crypto";
import {setTimeout as pause} from "node:timers/promises";
import {existsSync, readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import db from "../database.js";

const KEY = "morning-ai-reasoning";
const ACTIVE = new Set(["queued", "running"]);
const MODES = new Set(["qwen-route", "qwen-agent", "partial-fallback"]);
const AGENTS = new Set(["reference", "amount", "late_payment", "missing_or_duplicate"]);
const read = () => {
  const row = db.prepare("SELECT value FROM runtime_state WHERE key = ?").get(KEY);
  return row ? JSON.parse(row.value) : null;
};
const write = state => db.prepare(`INSERT INTO runtime_state(key,value) VALUES (?,?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(KEY, JSON.stringify(state));

// Saved reviews: real Qwen findings kept from an earlier complete run (see
// backend/saveMorningReview.mjs). When the file exists, the opening run loads
// them and sends only a small sample to Qwen live, so the desk does not wait
// minutes for 85 model investigations. A saved finding is only shown while
// the case's evidence is unchanged, and it is always labelled as saved.
export const SAVED_FILE = process.env.ROOTSHIFT_MORNING_SAVED_FILE ||
  fileURLToPath(new URL("../data/morning-saved.json", import.meta.url));
const LIVE_DEFAULT = 10;
function liveLimit() {
  const raw = String(process.env.ROOTSHIFT_MORNING_LIVE ?? "").trim().toLowerCase();
  if (raw === "all") return Infinity;
  const n = Number(raw);
  return raw !== "" && Number.isSafeInteger(n) && n >= 0 ? n : LIVE_DEFAULT;
}
function loadSaved() {
  try {
    if (!existsSync(SAVED_FILE)) return {};
    const rows = JSON.parse(readFileSync(SAVED_FILE, "utf8")).rows;
    return rows && typeof rows === "object" ? rows : {};
  } catch {
    return {};
  }
}
// A few of each kind of problem, so every specialist is seen working live.
// Cases with no saved review go first: they have nothing else to show.
function pickLive(cases, hasSaved, limit) {
  if (limit >= cases.length) return cases;
  const groups = new Map();
  for (const c of [...cases].sort((a, b) =>
    (hasSaved(a) - hasSaved(b)) || String(a.case_id).localeCompare(String(b.case_id)))) {
    if (!groups.has(c.type)) groups.set(c.type, []);
    groups.get(c.type).push(c);
  }
  const picked = [];
  while (picked.length < limit) {
    let took = false;
    for (const list of groups.values()) {
      if (picked.length < limit && list.length) { picked.push(list.shift()); took = true; }
    }
    if (!took) break;
  }
  return picked;
}

let active = null;
export const morningIsActive = () => active !== null;
export function clearMorningReasoning() {
  active?.controller.abort();
  active = null;
  db.prepare("DELETE FROM runtime_state WHERE key = ?").run(KEY);
}

// Include the evidence and decision state the Python agent actually saw,
// excluding audit events (which change when a finding is published).
function evidenceKey(c) {
  return createHash("sha256").update(JSON.stringify([
    c.type, c.status, c.ledger, c.related_settlements, c.evidence,
    c.controls, c.missing_information, c.reviewer, c.proposed_action,
    c.type === "Delayed settlement" ? c.simulation_time : null
  ])).digest("hex");
}

export function readMorningReasoning() {
  const saved = read();
  if (!saved) return null;
  if (ACTIVE.has(saved.status) && active?.id !== saved.id) {
    // The Node process was restarted. Keep useful reports, do not reissue
    // provider requests for a snapshot that already had an attempt.
    saved.status = "unavailable";
    saved.version++;
    write(saved);
  }
  return saved;
}

export function morningStatus(saved = readMorningReasoning()) {
  if (!saved) return {status:"idle", version:0, total:0, done:0, routed:0, investigated:0};
  const {id, status, version, total, done, rows} = saved;
  const entries = Object.values(rows);
  const reports = entries.map(entry => entry.report);
  const fromSaved = entries.filter(entry => entry.saved).length;
  return {id, status, version, total, done,
    // How the reviews were produced: asked of Qwen in this run, or loaded from the saved file.
    live_total: saved.live ?? total, live_done: entries.length - fromSaved, saved: fromSaved,
    routed: reports.filter(report => report.orchestrator?.ai === true).length,
    investigated: reports.filter(report => report.mode === "qwen-agent").length};
}

export function morningFinding(saved, caseRecord) {
  const entry = saved?.rows[caseRecord.case_id];
  if (!entry || entry.evidence !== evidenceKey(caseRecord)) return null;
  return entry.saved ? {...entry.report, saved:true} : entry.report;
}

function advisory(row) {
  if (!row || !MODES.has(row.mode) ||
      !(row.orchestrator?.ai === true || row.mode === "qwen-agent") ||
      (row.mode === "qwen-agent" && !row.ai_explanation) ||
      !Array.isArray(row.specialists) || !row.specialists.length ||
      !row.specialists.every(x => AGENTS.has(x)) ||
      !Array.isArray(row.handoffs) || !row.handoffs.every(h => h && typeof h.from === "string" && typeof h.to === "string")) return null;
  const {case_id, mode, specialists, handoffs, orchestrator, ai_explanation} = row;
  return {case_id, mode, specialists, handoffs, orchestrator,
    ai_explanation: mode === "qwen-agent" ? ai_explanation : null,
    trace:Array.isArray(row.trace) ? row.trace.filter(t => t && typeof t.agent === "string") : [],
    instructions:row.instructions || {}, knowledge:row.knowledge || {}, execution_authorized:false};
}

export function queueMorningReasoning(cases, callAi, {timeout, longTimeout = timeout, interval = 1200}) {
  if (process.env.ROOTSHIFT_MORNING_AI === "off" || active || readMorningReasoning() || !cases.length) return;
  const evidence = new Map(cases.map(c => [c.case_id, evidenceKey(c)]));
  const savedRows = loadSaved();
  const savedFor = c => {
    const entry = savedRows[c.case_id];
    return entry && entry.evidence === evidence.get(c.case_id) && advisory(entry.report) ? entry : null;
  };
  // With no saved file, every case goes to Qwen (the run that makes the file).
  const live = Object.keys(savedRows).length
    ? pickLive(cases, c => savedFor(c) ? 1 : 0, liveLimit()) : cases;
  const liveIds = new Set(live.map(c => c.case_id));
  const state = {id:randomUUID(), status:"queued", total:cases.length, live:live.length, done:0, version:1, rows:{}};
  const audit = db.prepare(`INSERT INTO audit_events(case_id,event_time,actor,event_type,details)
    VALUES (?, (SELECT "current_time" FROM simulation_state WHERE id=1), 'ROOTSHIFT-AGENT', 'MORNING_AI_REVIEW', ?)`);
  // Show a saved review for these cases. Returns how many were added.
  function useSaved(list) {
    let added = 0;
    db.transaction(() => {
      for (const c of list) {
        const entry = savedFor(c);
        if (!entry || state.rows[c.case_id]) continue;
        const report = advisory(entry.report);
        state.rows[c.case_id] = {evidence:evidence.get(c.case_id), report, saved:true};
        audit.run(c.case_id, `Saved Qwen advisory review shown (${report.mode}), kept from an earlier run. Specialists: ${report.specialists.join(", ")}. No payment action taken.`);
        added++;
      }
    })();
    return added;
  }
  const savedCount = useSaved(cases.filter(c => !liveIds.has(c.case_id)));
  state.done = savedCount;
  if (!live.length) {
    state.status = savedCount ? "done" : "unavailable";
    write(state);
    return;
  }
  const controller = new AbortController();
  const job = {id:state.id, controller};
  write(state);
  active = job;
  const alive = () => active === job && read()?.id === job.id && !controller.signal.aborted;

  function record(payload) {
    const rows = [...(Array.isArray(payload.completed) ? payload.completed : []),
      ...(Array.isArray(payload.result?.cases) ? payload.result.cases : [])];
    db.transaction(() => {
      let changed = false;
      const exists = db.prepare("SELECT 1 FROM reconciliation_cases WHERE id = ?");
      for (const row of rows) {
        const id = row?.case_id;
        if (!liveIds.has(id) || state.rows[id] || !exists.get(id)) continue;
        const report = advisory(row);
        if (!report) continue;
        state.rows[id] = {evidence:evidence.get(id), report};
        audit.run(id, `09:00 Qwen advisory review (${report.mode}). Specialists: ${report.specialists.join(", ")}. No payment action taken.`);
        changed = true;
      }
      const done = Number.isSafeInteger(payload.done) ? Math.min(state.total, Math.max(state.done, savedCount + payload.done)) : state.done;
      const status = payload.status === "done"
        ? Object.keys(state.rows).length ? "done" : "unavailable" : "running";
      if (changed || done !== state.done || status !== state.status) {
        Object.assign(state, {done, status, version:state.version + 1});
        write(state);
      }
    })();
  }

  // The HTTP prepare response does not await any AI work. Poll in Node so
  // closing/reloading the browser cannot start a second run or discard one.
  setImmediate(async () => {
    // A small live sample finishes quickly; a full live review needs much longer.
    const deadline = AbortSignal.timeout(live.length > 20 ? longTimeout : timeout);
    const signal = AbortSignal.any([controller.signal, deadline]);
    try {
      if (!alive()) return;
      const started = await callAi("/orchestrate-batch/start?use_qwen=true&full=false",
        {body:{cases:live}, signal});
      if (!alive()) return;
      if (typeof started.job_id !== "string" || !started.job_id) throw new Error("Missing AI job ID");
      record({status:"running"});
      while (alive()) {
        const payload = await callAi(`/orchestrate-batch/jobs/${encodeURIComponent(started.job_id)}?include_completed=true`, {signal});
        if (!alive()) return;
        if (!["running","done"].includes(payload.status)) throw new Error("The AI review did not finish");
        record(payload);
        if (payload.status === "done") {
          // A live case Qwen could not report on still shows its saved review, if any.
          if (useSaved(live)) {
            const complete = Object.keys(state.rows).length === state.total;
            Object.assign(state, {status:"done", done:complete ? state.total : state.done, version:state.version + 1});
            write(state);
          }
          return;
        }
        await pause(interval, undefined, {signal, ref:false});
      }
    } catch {
      if (alive()) {
        // Qwen stopped part-way. Cases it did not reach fall back to their saved
        // review when there is one, so the desk is only "interrupted" if some case has neither.
        const filled = useSaved(live);
        const complete = Object.keys(state.rows).length === state.total;
        Object.assign(state, {status:complete ? "done" : "unavailable",
          done:complete ? state.total : Math.min(state.total, state.done + filled), version:state.version + 1});
        write(state);
      }
    } finally {
      if (active === job) active = null;
    }
  });
}
