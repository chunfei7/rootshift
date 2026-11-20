// The 09:00 AI run is advisory. Its lifecycle and findings are independent
// of both the rule-based desk snapshot and validated payment operations.
import {createHash, randomUUID} from "node:crypto";
import {setTimeout as pause} from "node:timers/promises";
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
  const reports = Object.values(rows).map(entry => entry.report);
  return {id, status, version, total, done,
    routed: reports.filter(report => report.orchestrator?.ai === true).length,
    investigated: reports.filter(report => report.mode === "qwen-agent").length};
}

export function morningFinding(saved, caseRecord) {
  const entry = saved?.rows[caseRecord.case_id];
  return entry && entry.evidence === evidenceKey(caseRecord) ? entry.report : null;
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

export function queueMorningReasoning(cases, callAi, {timeout, interval = 1200}) {
  if (process.env.ROOTSHIFT_MORNING_AI === "off" || active || readMorningReasoning() || !cases.length) return;
  const state = {id:randomUUID(), status:"queued", total:cases.length, done:0, version:1, rows:{}};
  const controller = new AbortController();
  const job = {id:state.id, controller};
  const evidence = new Map(cases.map(c => [c.case_id, evidenceKey(c)]));
  write(state);
  active = job;
  const alive = () => active === job && read()?.id === job.id && !controller.signal.aborted;

  function record(payload) {
    const rows = [...(Array.isArray(payload.completed) ? payload.completed : []),
      ...(Array.isArray(payload.result?.cases) ? payload.result.cases : [])];
    db.transaction(() => {
      let changed = false;
      const audit = db.prepare(`INSERT INTO audit_events(case_id,event_time,actor,event_type,details)
        VALUES (?, (SELECT "current_time" FROM simulation_state WHERE id=1), 'ROOTSHIFT-AGENT', 'MORNING_AI_REVIEW', ?)`);
      const exists = db.prepare("SELECT 1 FROM reconciliation_cases WHERE id = ?");
      for (const row of rows) {
        const id = row?.case_id;
        if (!evidence.has(id) || state.rows[id] || !exists.get(id)) continue;
        const report = advisory(row);
        if (!report) continue;
        state.rows[id] = {evidence:evidence.get(id), report};
        audit.run(id, `09:00 Qwen advisory review (${report.mode}). Specialists: ${report.specialists.join(", ")}. No payment action taken.`);
        changed = true;
      }
      const done = Number.isSafeInteger(payload.done) ? Math.min(state.total, Math.max(state.done, payload.done)) : state.done;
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
    const deadline = AbortSignal.timeout(timeout);
    const signal = AbortSignal.any([controller.signal, deadline]);
    try {
      if (!alive()) return;
      const started = await callAi("/orchestrate-batch/start?use_qwen=true&full=false",
        {body:{cases}, signal});
      if (!alive()) return;
      if (typeof started.job_id !== "string" || !started.job_id) throw new Error("Missing AI job ID");
      record({status:"running"});
      while (alive()) {
        const payload = await callAi(`/orchestrate-batch/jobs/${encodeURIComponent(started.job_id)}?include_completed=true`, {signal});
        if (!alive()) return;
        if (!["running","done"].includes(payload.status)) throw new Error("The AI review did not finish");
        record(payload);
        if (payload.status === "done") return;
        await pause(interval, undefined, {signal, ref:false});
      }
    } catch {
      if (alive()) {
        Object.assign(state, {status:"unavailable", version:state.version + 1});
        write(state);
      }
    } finally {
      if (active === job) active = null;
    }
  });
}
