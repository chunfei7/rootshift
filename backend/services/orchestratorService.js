import db from "../database.js";

import {
  getCaseDetails,
  getCurrentTime,
  getMetrics
} from "./reconciliationService.js";

import { syncValidation, savedValidationReport } from "./operationalValidation.js";
import { describeDeskCase, sharedPrefixScope } from "./deskRules.js";
import {
  clearMorningReasoning, morningFinding, morningIsActive, morningStatus,
  queueMorningReasoning, readMorningReasoning
} from "./morningReasoning.js";
import { PREFIX_RULE } from "./matchingRules.js";
import { getMomWorkspace, momDraftRequest, saveQwenDraft } from "./momAgentService.js";

/*
  =========================================================
  ORCHESTRATOR DESK: Mei Ling's morning run

  POST /api/orchestrator/prepare prepares the desk without waiting for Qwen.
  The one automatic 09:00 AI review enriches it independently.
  For technical evaluation, POST /api/orchestrator/run asks the orchestrator agent
  (ai_service, /orchestrate-batch) to route every mismatch
  to the specialists it needs, then saves that run.
  GET  /api/orchestrator/run re-reads the saved run.

  The agents only read and suggest. Each case's outcome
  (matched, known_fix, waiting, needs_person) comes from the
  backend's own case state, never from an agent, so the
  summary stays correct as Mei Ling acts during the morning.
  =========================================================
*/

const AI_SERVICE_URL =
  process.env.AI_SERVICE_URL || "http://127.0.0.1:8001";

const BATCH_TIMEOUT_MS =
  Number(process.env.AI_BATCH_TIMEOUT_MS) || 120000;
// A full live morning review (every case sent to Qwen) takes several minutes.
const MORNING_FULL_TIMEOUT_MS =
  Number(process.env.AI_MORNING_FULL_TIMEOUT_MS) || Math.max(BATCH_TIMEOUT_MS, 900000);

db.exec(`
  CREATE TABLE IF NOT EXISTS orchestrator_runs (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

export function clearOrchestratorRun() {
  clearMorningReasoning();
  db.exec(`DELETE FROM orchestrator_runs;`);
}

// The backend decides the outcome from the case itself.
function outcomeOf(caseRecord) {
  if (caseRecord.status === "Resolved") {
    return caseRecord.type === "Prefix mismatch" ? "known_fix" : "matched";
  }
  if (caseRecord.type === "Delayed settlement" && caseRecord.status === "Pending") {
    return "waiting";
  }
  return "needs_person";
}

// Why the orchestrator hands a case to Mei Ling, in plain words.
function personReason(caseRecord) {
  if (caseRecord.type === "Prefix mismatch") {
    return "Needs a one-time sign-off on the suggested fix, or a click to apply it.";
  }
  if (caseRecord.type === "Delayed settlement") {
    return caseRecord.status === "Escalated"
      ? "Past the 10:00 deadline, so a person decides."
      : "The record has arrived; confirm the match.";
  }
  return caseRecord.risk?.reason
    ? `${caseRecord.risk.reason}.`
    : "A person decides this one.";
}

function buildCase(caseRecord, agents) {
  const outcome = outcomeOf(caseRecord);
  const failed = !agents || agents.error;
  // A hand-off to a person only shows while the case still needs one.
  const handoffs = failed
    ? []
    : agents.handoffs.filter((h) => h.to !== "person" || outcome === "needs_person");

  if (outcome === "needs_person" && !handoffs.some((h) => h.to === "person")) {
    handoffs.push({
      from: "orchestrator",
      to: "person",
      message: failed
        ? "The agents could not look at this case, so a person checks it."
        : personReason(caseRecord)
    });
  }

  return {
    case_id: caseRecord.case_id,
    // Same "L0120" form as the synthetic dataset's answer key.
    ledger_id:
      caseRecord.ledger?.id == null
        ? undefined
        : "L" + String(caseRecord.ledger.id).padStart(4, "0"),
    type: caseRecord.type,
    status: caseRecord.status,
    reference: caseRecord.ledger?.reference,
    amount_minor: caseRecord.ledger?.amount_minor,
    currency: caseRecord.ledger?.currency,
    risk: {
      level: String(caseRecord.risk.level).toLowerCase(),
      reason: caseRecord.risk.reason
    },
    specialists: failed ? [] : agents.specialists,
    ...(caseRecord.novel_pattern ? { novel_pattern: caseRecord.novel_pattern } : {}),
    handoffs,
    trace: failed ? [] : agents.trace,
    instructions: failed ? {} : agents.instructions,
    knowledge: failed ? {} : agents.knowledge,
    explanation: failed ? null : agents.explanation,
    ai_explanation: failed ? null : agents.ai_explanation ?? null,
    orchestrator: failed ? null : agents.orchestrator ?? null,
    mode: failed ? "unavailable" : agents.mode,
    outcome,
    decision_draft:
      outcome === "needs_person" && !failed ? agents.decision_draft ?? null : null,
    spot_check: caseRecord.spot_check ?? null,
    execution_authorized: false
  };
}

// Combine the saved agent work with the live case state.
function present(saved, details = getCaseDetails(), metrics = getMetrics(), morning = readMorningReasoning()) {
  const byId = new Map(saved.cases.map((c) => [c.case_id, c]));

  const cases = details.map(c => {
    const savedCase = byId.get(c.case_id);
    const changedLateCase = c.type === "Delayed settlement" && metrics.simulation_time !== (saved.rechecked_at ?? saved.run_at);
    // A payment the Generalist or an approved specialist looked at is always described afresh.
    const refresh = changedLateCase || !savedCase || c.novel_pattern || savedCase.specialists?.some(
      key => key === "generalist" || key === "learned_specialist");
    const current = buildCase(c, refresh ? describeDeskCase(c) : savedCase);
    const finding = morningFinding(morning, c);
    // Display the model's reasoning separately. Never replace the deterministic
    // recommendation, execution status, risk, or the person's saved decision.
    if (finding) {
      current.morning_ai = buildCase(c, finding);
      // Kept from an earlier Qwen run, not asked this morning. The desk labels it.
      if (finding.saved) current.morning_ai.saved = true;
    }
    return current;
  });

  const count = (outcome) =>
    cases.filter((c) => c.outcome === outcome).length;

  return {
    run_at: saved.run_at,
    rechecked_at: saved.rechecked_at ?? null,
    clock: metrics.simulation_time,
    mode: saved.mode,
    ai: saved.ai ?? { qwen_routed: 0, qwen_investigated: 0 },
    summary: {
      total: metrics.total_ledger_transactions,
      matched: metrics.total_ledger_transactions - cases.length + count("matched"),
      known_fix: count("known_fix"),
      waiting: count("waiting"),
      needs_person: count("needs_person")
    },
    cases
  };
}

export function getOrchestratorRun() {
  const row = db
    .prepare(`SELECT * FROM orchestrator_runs WHERE id = 1`)
    .get();
  return row ? present(JSON.parse(row.result_json)) : null;
}

async function callAi(path, { body, timeout = 15000, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let response, data;
  try {
    response = await fetch(`${AI_SERVICE_URL}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    });
    data = await response.json();
  } catch (error) {
    const wrapped = new Error(
      error.name === "AbortError"
        ? "The orchestrator took too long to respond."
        : `The orchestrator (AI service) is not running at ${AI_SERVICE_URL}. Start the demo with: python run.py`
    );
    wrapped.status = 503;
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    const error = new Error(`Orchestrator error: ${data.detail || response.status}`);
    error.status = 502;
    throw error;
  }
  return data;
}

const allCases = getCaseDetails;

// Rules-only run, answered in one request (used by tests and when Qwen is off).
export async function startOrchestratorRun({ useQwen = false } = {}) {
  const body = await callAi(
    `/orchestrate-batch?use_qwen=${useQwen ? "true" : "false"}`,
    { body: { cases: allCases() }, timeout: BATCH_TIMEOUT_MS }
  );
  return saveRun(body);
}

/*
  The Qwen run takes a couple of minutes, so it runs in the background:
  POST /api/orchestrator/start begins it, and the desk polls
  GET /api/orchestrator/progress to show the agents working.

  full: Qwen specialists investigate every case, not only the ones a
  person decides (slower). recheck: only the late payments, after the
  clock moves; the result is merged into the saved run.
*/
let currentJob = null;

export async function beginOrchestratorRun({ useQwen = true, full = false, recheck = false } = {}) {
  if (morningIsActive() || currentJob && !currentJob.saved && !currentJob.failed) {
    const error = new Error("A run is already in progress.");
    error.status = 409;
    throw error;
  }
  const cases = recheck
    ? allCases().filter((c) => c.type === "Delayed settlement")
    : allCases();
  if (recheck && (!getSavedRun() || !cases.length)) {
    return { status: "idle" };
  }
  const job = { saved:false, recheck, starting:true };
  currentJob = job;
  try {
    const started = await callAi(
      `/orchestrate-batch/start?use_qwen=${useQwen ? "true" : "false"}&full=${full || recheck ? "true" : "false"}`,
      { body: { cases } }
    );
    if (currentJob !== job) return {status:"idle"};
    Object.assign(job, {id:started.job_id, starting:false});
    return { status: "running", recheck, total: started.total, done: 0 };
  } catch (error) {
    if (currentJob === job) currentJob = null;
    throw error;
  }
}

export async function getOrchestratorProgress() {
  const active = currentJob;
  if (!active) return { status: "idle" };
  if (active.starting) return {status:"running", recheck:active.recheck, done:0};
  // Do not poll the AI service again after a terminal result.
  if (active.terminal) return active.terminal;

  try {
    const job = await callAi(`/orchestrate-batch/jobs/${active.id}`);
    // A reset or retry may have replaced this run while the request was in flight.
    if (currentJob !== active) return { status: "idle" };
    if (active.terminal) return active.terminal;

    if (job.status === "failed") {
      throw new Error(job.error || "The morning run failed.");
    }
    if (job.status !== "running" && job.status !== "done") {
      throw new Error("The AI service returned an invalid morning run status.");
    }

    const { result, ...progress } = job;
    const response = { ...progress, recheck: active.recheck };
    if (job.status === "done") {
      saveRun(result, { recheck: active.recheck });
      active.saved = true;
      active.terminal = response;
    }
    return response;
  } catch (error) {
    if (currentJob !== active) return { status: "idle" };
    if (active.terminal) return active.terminal;

    // Release the active slot so an outage or a lost job cannot block a retry.
    // Leave the last successful run in SQLite for the desk to keep showing.
    active.failed = true;
    active.terminal = { status: "failed", error: error.message, recheck: active.recheck };
    return active.terminal;
  }
}

export function forgetOrchestratorJob() {
  currentJob = null;
}

function getSavedRun() {
  const row = db.prepare(`SELECT * FROM orchestrator_runs WHERE id = 1`).get();
  return row ? JSON.parse(row.result_json) : null;
}

function saveRun(body, { recheck = false, details } = {}) {
  if (!Array.isArray(body?.cases)) {
    const error = new Error("Orchestrator error: no cases returned");
    error.status = 502;
    throw error;
  }

  const previous = recheck ? getSavedRun() : null;
  let saved;
  if (previous) {
    // A recheck replaces only the late payments' agent work.
    const fresh = new Map(body.cases.map((c) => [c.case_id, c]));
    saved = {
      ...previous,
      rechecked_at: getCurrentTime(),
      ai: {
        qwen_routed: previous.ai?.qwen_routed ?? 0,
        qwen_investigated: previous.ai?.qwen_investigated ?? 0,
        late_payment_rechecked: body.qwen_investigated ?? 0
      },
      cases: previous.cases.map((c) => fresh.get(c.case_id) || c)
    };
  } else {
    const live = body.cases.some(
      (c) => c.mode === "qwen-agent" || c.mode === "qwen-route"
    );
    saved = {
      run_at: getCurrentTime(),
      mode: live ? "qwen-agent" : "rule-based",
      ai: {
        qwen_routed: body.qwen_routed ?? 0,
        qwen_investigated: body.qwen_investigated ?? 0
      },
      cases: body.cases
    };
  }

  const result = present(saved, details);
  const touched = new Set(body.cases.map((c) => c.case_id));

  // One audit entry per hand-off, then one summary entry per case.
  const names = {
    orchestrator: "Orchestrator",
    reference: "Reference agent",
    late_payment: "Late-payment agent",
    amount: "Amount agent",
    missing_or_duplicate: "Missing or duplicate agent",
    generalist: "Generalist",
    learned_specialist: "Approved read-only specialist",
    person: "a person"
  };
  const audit = db.prepare(`
    INSERT INTO audit_events (case_id, event_time, actor, event_type, details)
    VALUES (?, ?, ?, ?, ?)
  `);

  db.transaction(() => {
    db.prepare(`
      INSERT INTO orchestrator_runs (id, result_json, created_at)
      VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        result_json = excluded.result_json,
        created_at = excluded.created_at
    `).run(JSON.stringify(saved), getCurrentTime());

    for (const c of result.cases.filter((x) => touched.has(x.case_id))) {
      const actor = c.mode === "rule-based" ? "SYSTEM" : "ROOTSHIFT-AGENT";
      for (const h of c.handoffs) {
        audit.run(
          c.case_id,
          getCurrentTime(),
          actor,
          "AGENT_HANDOFF",
          `${names[h.from] || h.from} → ${names[h.to] || h.to}` +
            `${h.status ? ` (${h.status})` : ""}: ${h.message || "No message."}`
        );
      }

      const path = c.handoffs
        .map((h) => `${names[h.from] || h.from} → ${names[h.to] || h.to}`)
        .join("; ");
      audit.run(
        c.case_id,
        getCurrentTime(),
        actor,
        "ORCHESTRATOR_ROUTED",
        `${recheck ? "Late-payment recheck" : "Morning run"} (${c.mode}). ${path || "No agent hand-offs."} Outcome: ${c.outcome.replace("_", " ")}.`
      );
    }
  })();

  return result;
}

/*
  =========================================================
  REFERENCE AGENT: SUGGEST A FIX, NARROW IT IF IT FAILS

  The agent suggests a rule scope; the backend's 15 tricky
  tests and replay decide. If a try fails, the agent reads
  which tests failed and narrows it. At most 2 tries, never
  the same fix twice; then a person takes over. The agent
  never approves: a manager does, on the desk.
  =========================================================
*/

const RULE_ID = PREFIX_RULE.id;
const MAX_FIX_TRIES = 2;
const OPEN = ["PROPOSED", "TESTED_PASS", "TESTED_FAIL"];

// Prepare the static opening desk once. This endpoint is safe to repeat:
// existing work, human decisions and rule versions are never overwritten.
export function prepareDesk() {
  if (!getSavedRun() && getMetrics().total_ledger_transactions) {
    db.transaction(() => {
      const details = getCaseDetails();
      saveRun({cases: details.map(describeDeskCase)}, {details});
      if (!syncValidation().registry.versions.some(v => v.rule.id === RULE_ID)) {
        const open = details.filter(c => c.type === "Prefix mismatch" && c.status !== "Resolved");
        const scope = sharedPrefixScope(open);
        if (scope) registerPreparedFix(scope);
      }
    })();
  }
  return getDeskWorkspace({startMorning:true});
}

export function getDeskWorkspace({startMorning = false} = {}) {
  const cases = getCaseDetails();
  const metrics = getMetrics();
  const saved = getSavedRun();
  const validation = syncValidation();
  if (startMorning && saved && metrics.simulation_time === "09:00" &&
      (!currentJob || currentJob.saved || currentJob.failed)) {
    queueMorningReasoning(cases.filter(c => c.status !== "Resolved"), callAi,
      {timeout:BATCH_TIMEOUT_MS, longTimeout:MORNING_FULL_TIMEOUT_MS});
  }
  const morning = readMorningReasoning();
  return {cases, metrics, run: saved ? present(saved, cases, metrics, morning) : null,
    morning_ai: morningStatus(morning),
    ruleEntries: validation.registry.list(), ruleEvents: validation.registry.events,
    testReport: savedValidationReport(RULE_ID), mom: getMomWorkspace()};
}

export function prepareScopedFix(open = getCaseDetails().filter(c => c.type === "Prefix mismatch" && c.status !== "Resolved")) {
  const v = syncValidation();
  if (v.activeRule().id === RULE_ID)
    throw Object.assign(new Error("A fix is already approved."), {status:409});
  const latest = v.registry.versions.filter(x => x.rule.id === RULE_ID).at(-1);
  // Never silently replace a version the analyst is already reviewing.
  if (latest && OPEN.includes(latest.status)) {
    return {passed: latest.status === "TESTED_PASS", version: latest.version, existing: true};
  }
  const rule = sharedPrefixScope(open);
  if (!rule) throw Object.assign(new Error("The cases do not support one narrow prefix rule. Review them on the Fixes page."), {status:422});
  return db.transaction(() => registerPreparedFix(rule))();
}

function registerPreparedFix(rule) {
  // SYSTEM is reserved for the permanent baseline rule. This proposal can be revoked.
  syncValidation().propose(rule, "ROOTSHIFT-RULES", `Recorded evidence agrees on one leading ${rule.prefix} in ${rule.source_system}, file version ${rule.format_version}. Amount, currency, account, date and direction agree in the observed group.`);
  const report = syncValidation().testRule(RULE_ID);
  return {passed:report.rule.status === "TESTED_PASS", version:report.rule.version};
}

export async function runFixAgent({ useQwen = true, examples = null, fallback = prepareScopedFix } = {}) {
  const v = syncValidation();
  if (v.registry.versions.some((x) => x.rule.id === RULE_ID && x.status === "APPROVED")) {
    const error = new Error("A fix is already approved.");
    error.status = 409;
    throw error;
  }

  examples ??= getCaseDetails()
    .filter((c) => c.type === "Prefix mismatch" && c.status !== "Resolved")
    .slice(0, 6)
    .map((c) => {
      const s = c.related_settlements?.[0];
      return {
        case_id: c.case_id,
        ledger_reference: c.ledger?.reference,
        settlement_reference: s?.reference,
        source_system: s?.source_system,
        format_version: s ? String(s.format_version) : null
      };
    });

  const latestVersion = () =>
    syncValidation().registry.versions.filter((x) => x.rule.id === RULE_ID).at(-1);
  const isOpen = (x) => Boolean(x) && OPEN.includes(x.status);

  // The fix that was available before Qwen was asked. It must survive a failed or unreachable try.
  const first = latestVersion();
  const kept = isOpen(first)
    ? { rule: { ...first.rule }, proposed_by: first.proposed_by, evidence: first.evidence, version: first.version }
    : null;

  const attempts = [];
  let accepted = false;
  for (let n = 1; n <= MAX_FIX_TRIES; n++) {
    const suggestion = await callAi(
      `/suggest-fix?use_qwen=${useQwen ? "true" : "false"}`,
      { body: { examples, attempts }, timeout: 90000 }
    ).catch((error) => ({ error: error.message }));
    if (suggestion.error) {
      attempts.push({ try: n, error: suggestion.error });
      break;
    }
    // Only an answer Qwen actually wrote is recorded as the agent's fix.
    if (suggestion.mode !== "qwen-agent") {
      attempts.push({ try: n, error: "Qwen did not answer, so there is no AI suggestion to test." });
      break;
    }

    const service = syncValidation();
    if (isOpen(latestVersion())) {
      service.withdraw(RULE_ID, {
        actor: "ROOTSHIFT-AGENT",
        reason: n > 1 ? "Replaced by a narrower try after failed tests." : "Set aside while Qwen's suggestion is tested."
      });
    }

    const scope = suggestion.rule;
    const rule = {
      id: RULE_ID,
      reference_transform: "REMOVE_ONE_LEADING_LITERAL_PREFIX",
      prefix: scope.prefix,
      ...(scope.source_system ? { source_system: scope.source_system } : {}),
      ...(scope.format_version ? { format_version: scope.format_version } : {})
    };
    service.propose(rule, "ROOTSHIFT-AGENT", `Qwen Reference agent, try ${n}: ${suggestion.reason}`);
    const result = service.testRule(RULE_ID);
    const passed = Boolean(result.challenges.pass && result.replay.safe);

    attempts.push({
      try: n,
      version: result.rule.version,
      rule: scope,
      reason: suggestion.reason,
      mode: suggestion.mode,
      passed,
      challenges: {
        passed: result.challenges.passed,
        total: result.challenges.total,
        failed: result.challenges.results
          .filter((r) => !r.pass)
          .map((r) => ({ challenge_id: r.challenge_id, expected: r.expected, actual: r.actual, reason: r.reason }))
      },
      replay: {
        safe: result.replay.safe,
        newly_matched: result.replay.newly_matched,
        wrong_matches: result.replay.candidate?.wrong_matches ?? 0
      }
    });
    if (passed) {
      accepted = true;
      break;
    }
  }

  // Qwen's fix did not make it. Put back the fix that was there, or prepare the rules fix.
  let restored = false;
  if (!accepted) {
    const now = latestVersion();
    if (isOpen(now) && now.proposed_by === "ROOTSHIFT-AGENT") {
      syncValidation().withdraw(RULE_ID, {
        actor: "ROOTSHIFT-AGENT",
        reason: "Qwen's suggestion did not pass its tests. The earlier fix is kept."
      });
    }
    if (!isOpen(latestVersion())) {
      if (kept) {
        syncValidation().propose(kept.rule, kept.proposed_by, kept.evidence);
        syncValidation().testRule(RULE_ID);
        restored = true;
      } else if (fallback) {
        try { fallback(); restored = true; } catch { /* no shared pattern: a person takes over */ }
      }
    } else {
      restored = true;
    }
  }

  const current = latestVersion();
  return {
    attempts,
    passed: accepted,
    kept: !accepted && restored && isOpen(current),
    current: isOpen(current)
      ? { version: current.version, status: current.status, proposed_by: current.proposed_by }
      : null,
    handed_to_person: !accepted && !isOpen(current)
  };
}

/*
  Ask Qwen to write the working instructions for a drafted specialist.
  Only an answer Qwen actually wrote is saved. If Qwen is down, or its
  answer is not usable, the rules draft stays exactly as it was.
*/
export async function askQwenForSpecialist(id) {
  const request = momDraftRequest(id);
  const reply = await callAi("/draft-specialist?use_qwen=true", { body: request, timeout: 90000 })
    .catch((error) => ({ error: error.message }));
  if (reply.error) return { used: false, reason: reply.error };
  if (reply.mode !== "qwen-agent") {
    return { used: false, reason: "Qwen did not answer, so the rules draft stays." };
  }
  try {
    return { used: true, pattern: saveQwenDraft(id, reply.card) };
  } catch (error) {
    if (error.status === 422) return { used: false, reason: error.message };
    throw error;
  }
}
