import db from "../database.js";

import {
  getCases,
  getCaseById,
  getCurrentTime,
  getMetrics
} from "./reconciliationService.js";

/*
  =========================================================
  ORCHESTRATOR DESK: Mei Ling's morning run

  POST /api/orchestrator/run asks the orchestrator agent
  (person3_ai, /orchestrate-batch) to route every mismatch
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

db.exec(`
  CREATE TABLE IF NOT EXISTS orchestrator_runs (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

export function clearOrchestratorRun() {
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
  const handoffs = failed ? [] : [...agents.handoffs];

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
    execution_authorized: false
  };
}

// Combine the saved agent work with the live case state.
function present(saved) {
  const metrics = getMetrics();
  const byId = new Map(saved.cases.map((c) => [c.case_id, c]));

  const cases = getCases().map((row) =>
    buildCase(getCaseById(row.case_id), byId.get(row.case_id))
  );

  const count = (outcome) =>
    cases.filter((c) => c.outcome === outcome).length;

  return {
    run_at: saved.run_at,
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

async function callAi(path, { body, timeout = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let response;
  try {
    response = await fetch(`${AI_SERVICE_URL}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal
    });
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
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`Orchestrator error: ${data.detail || response.status}`);
    error.status = 502;
    throw error;
  }
  return data;
}

const allCases = () => getCases().map((row) => getCaseById(row.case_id));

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
*/
let currentJob = null;

export async function beginOrchestratorRun({ useQwen = true } = {}) {
  const started = await callAi(
    `/orchestrate-batch/start?use_qwen=${useQwen ? "true" : "false"}`,
    { body: { cases: allCases() } }
  );
  currentJob = { id: started.job_id, saved: false };
  return { status: "running", total: started.total, done: 0 };
}

export async function getOrchestratorProgress() {
  if (!currentJob) {
    return { status: "idle" };
  }
  const job = await callAi(`/orchestrate-batch/jobs/${currentJob.id}`);
  if (job.status === "done" && !currentJob.saved) {
    currentJob.saved = true;
    saveRun(job.result);
  }
  const { result, ...progress } = job;
  return progress;
}

export function forgetOrchestratorJob() {
  currentJob = null;
}

function saveRun(body) {
  if (!Array.isArray(body?.cases)) {
    const error = new Error("Orchestrator error: no cases returned");
    error.status = 502;
    throw error;
  }

  const live = body.cases.some(
    (c) => c.mode === "qwen-agent" || c.mode === "qwen-route"
  );
  const saved = {
    run_at: getCurrentTime(),
    mode: live ? "qwen-agent" : "rule-based",
    ai: {
      qwen_routed: body.qwen_routed ?? 0,
      qwen_investigated: body.qwen_investigated ?? 0
    },
    cases: body.cases
  };

  const result = present(saved);

  // One audit entry per case, listing the hand-offs in order.
  const names = {
    orchestrator: "Orchestrator",
    reference: "Reference agent",
    late_payment: "Late-payment agent",
    amount: "Amount agent",
    missing_or_duplicate: "Missing or duplicate agent",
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
    `).run(JSON.stringify(saved), saved.run_at);

    for (const c of result.cases) {
      const path = c.handoffs
        .map((h) => `${names[h.from] || h.from} → ${names[h.to] || h.to}`)
        .join("; ");
      audit.run(
        c.case_id,
        saved.run_at,
        "ROOTSHIFT-AGENT",
        "ORCHESTRATOR_ROUTED",
        `Morning run (${saved.mode}). ${path || "No agent hand-offs."} Outcome: ${c.outcome.replace("_", " ")}.`
      );
    }
  })();

  return result;
}
