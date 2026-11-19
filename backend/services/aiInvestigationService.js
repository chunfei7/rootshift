import { randomUUID } from "node:crypto";
import db from "../database.js";

import {
  getCaseById,
  getCurrentTime
} from "./reconciliationService.js";

/*
  =========================================================
  AI INVESTIGATION (Person 3 service, Qwen)

  The backend calls the Python investigation service
  (person3_ai/api_service.py, default port 8001) and saves
  the result with the case so it appears in the audit trail
  and is not re-generated on every page load.

  The AI output is ADVISORY ONLY. It never changes case
  status or authorises an action; resolveCase still applies
  its own controls.
  =========================================================
*/

const AI_SERVICE_URL =
  process.env.AI_SERVICE_URL ||
  "http://127.0.0.1:8001";

// Qwen can take a while, especially with reasoning enabled.
const AI_TIMEOUT_MS =
  Number(process.env.AI_TIMEOUT_MS) ||
  90000;

// Background work has its own deadline, independent of browser requests.
const CASE_JOB_TIMEOUT_MS = Number(process.env.AI_CASE_JOB_TIMEOUT_MS) || 300000;
const caseJobs = new Map();

function statusError(message, status) {
  return Object.assign(new Error(message), { status });
}

db.exec(`
  CREATE TABLE IF NOT EXISTS ai_investigations (
    case_id TEXT PRIMARY KEY,
    result_json TEXT NOT NULL,
    ai_enabled INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
`);

function rowToInvestigation(row) {
  if (!row) {
    return null;
  }

  return {
    ...JSON.parse(row.result_json),
    saved_at: row.created_at
  };
}

export function getSavedInvestigation(caseId) {
  return rowToInvestigation(
    db.prepare(`
      SELECT *
      FROM ai_investigations
      WHERE case_id = ?
    `).get(caseId)
  );
}

export function forgetCaseInvestigationJobs() {
  for (const job of caseJobs.values()) job.controller.abort();
  caseJobs.clear();
}

export function clearInvestigations() {
  forgetCaseInvestigationJobs();
  db.exec(`DELETE FROM ai_investigations;`);
}

function snapshot(caseRecord) {
  // Audit events can be added independently without changing the evidence.
  const { audit_events, simulation_time, ...evidence } = caseRecord;
  return JSON.stringify(caseRecord.type === "Delayed settlement" ? { ...evidence, simulation_time } : evidence);
}

function publicJob(job) {
  return {
    job_id: job.id,
    status: job.status,
    ...(job.deskIntent ? { desk_intent: job.deskIntent } : {}),
    ...(job.error ? { error: job.error } : {})
  };
}

export function getCaseInvestigationJob(caseId, investigation) {
  const job = caseJobs.get(caseId);
  // Advancing the clock can invalidate delayed reports. Do not advertise a cleared
  // result as a successful job when opening the case again.
  if (!job || (job.status === "done" && !investigation)) return null;
  return publicJob(job);
}

function launchCaseInvestigation(caseId, useQwen, timeout, deskIntent = null) {
  const active = caseJobs.get(caseId);
  if (active?.status === "running") {
    if (active.useQwen !== useQwen || active.deskIntent !== deskIntent) {
      throw statusError("An investigation for this case is already running.", 409);
    }
    return active;
  }

  const caseRecord = getCaseById(caseId);
  if (!caseRecord) throw statusError("Case not found", 404);

  const job = { id: randomUUID(), status: "running", useQwen, deskIntent, controller: new AbortController() };
  caseJobs.set(caseId, job);
  job.promise = runCaseInvestigation(caseRecord, job, timeout).then(
    investigation => {
      job.status = "done";
      return investigation;
    },
    error => {
      job.status = "failed";
      job.error = error.status ? error.message : "The investigation could not be saved. Please try again.";
      if (!error.status) console.error("Case investigation failed:", error);
      throw error;
    }
  );
  // The job can finish or fail even if nobody is polling it.
  void job.promise.catch(() => {});
  return job;
}

export function startCaseInvestigation(caseId, { useQwen = true, deskIntent = null } = {}) {
  if (deskIntent !== null && deskIntent !== "prefix_fix") {
    throw statusError("Unsupported desk question.", 400);
  }
  return publicJob(launchCaseInvestigation(caseId, useQwen, CASE_JOB_TIMEOUT_MS, deskIntent));
}

// Retain the existing synchronous API for scripts and integrations.
export async function investigateCase(caseId, { useQwen = true } = {}) {
  return launchCaseInvestigation(caseId, useQwen, AI_TIMEOUT_MS).promise;
}

async function runCaseInvestigation(caseRecord, job, timeout) {
  const caseId = caseRecord.case_id;
  const originalEvidence = snapshot(caseRecord);
  const timer = setTimeout(() => job.controller.abort(), timeout);
  let response, body;
  try {
    response = await fetch(
      `${AI_SERVICE_URL}/investigate?use_qwen=${job.useQwen}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(job.deskIntent ? { ...caseRecord, desk_intent: job.deskIntent } : caseRecord),
        signal: job.controller.signal
      }
    );
    // Keep the deadline active until the entire response has arrived.
    body = await response.json();
  } catch (error) {
    if (job.controller.signal.aborted) {
      throw statusError("The AI investigation service took too long to respond.", 503);
    }
    if (response) throw statusError("The AI investigation service returned an unreadable response.", 502);
    throw statusError(`AI investigation service is not reachable at ${AI_SERVICE_URL}. Check that the local AI service is running.`, 503);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw statusError(`AI investigation service error: ${body?.detail || response.status}`, 502);
  }
  if (body?.case_id !== caseId || !body.ai_report || typeof body.ai_report.ai_enabled !== "boolean") {
    throw statusError("The AI investigation service returned an invalid case report.", 502);
  }
  if (job.deskIntent && (body.desk_conversation?.intent !== job.deskIntent ||
      typeof body.desk_conversation.answer !== "string" || typeof body.desk_conversation.question !== "string" ||
      !["read", "backend_fallback"].includes(body.desk_conversation.evidence_tool?.status))) {
    throw statusError("The AI investigation service did not return the requested desk answer.", 502);
  }
  const current = getCaseById(caseId);
  if (caseJobs.get(caseId) !== job || !current || snapshot(current) !== originalEvidence) {
    throw statusError("Case evidence or the demo clock changed during investigation. Run it again for the current case.", 409);
  }
  return saveCaseInvestigation(caseId, body);
}

const saveCaseInvestigation = db.transaction((caseId, body) => {
  // Defence in depth: whatever the service returns, it cannot authorise execution.
  body.execution_authorized = false;

  const aiEnabled =
    body.ai_report?.ai_enabled === true;

  const now = getCurrentTime();

  db.prepare(`
    INSERT INTO ai_investigations (
      case_id,
      result_json,
      ai_enabled,
      created_at
    )
    VALUES (?, ?, ?, ?)
    ON CONFLICT(case_id) DO UPDATE SET
      result_json = excluded.result_json,
      ai_enabled = excluded.ai_enabled,
      created_at = excluded.created_at
  `).run(
    caseId,
    JSON.stringify(body),
    aiEnabled ? 1 : 0,
    now
  );

  db.prepare(`
    INSERT INTO audit_events (
      case_id,
      event_time,
      actor,
      event_type,
      details
    )
    VALUES (?, ?, ?, ?, ?)
  `).run(
    caseId,
    now,
    aiEnabled ? "ROOTSHIFT-AI (Qwen)" : "ROOTSHIFT-AI (rules)",
    "AI_INVESTIGATION",
    `Investigation saved. Likely cause: ${body.ai_report?.likely_root_cause || body.root_cause}. Suggested next step: ${body.proposed_action}. Advisory only, no action taken.`
  );

  return getSavedInvestigation(caseId);
});

/*
  =========================================================
  SHARED ROOT CAUSE (workflow step 5, advisory only)

  Sends every case plus the system-wide configuration logs
  (which seeding does not store per transaction) to the
  Python service. The service decides deterministically
  whether the shared cause is SUPPORTED_BY_LOG or only a
  HYPOTHESIS; Qwen only writes the summary.
  =========================================================
*/

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import {
  getCases
} from "./reconciliationService.js";

const SYSTEM_LOGS_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../rootshift-data/input/processing_logs.json"
);

function readSystemLogs() {
  try {
    return JSON.parse(
      fs.readFileSync(SYSTEM_LOGS_FILE, "utf8")
    ).filter(
      log => !log.reference
    );
  } catch {
    return [];
  }
}

export function getSavedRootCause() {
  const row =
    db.prepare(`
      SELECT *
      FROM ai_summaries
      WHERE summary_key = 'root_cause'
    `).get();

  return row
    ? { ...JSON.parse(row.result_json), saved_at: row.created_at }
    : null;
}

export async function investigateRootCause(
  { useQwen = true } = {}
) {
  const list = getCases();
  const rows = Array.isArray(list) ? list : (list.cases || []);

  const cases = rows
    .map(c => getCaseById(c.case_id || c.id))
    .filter(Boolean)
    .map(({ audit_events, ...rest }) => rest);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  let response;

  try {
    response = await fetch(
      `${AI_SERVICE_URL}/investigate-group?use_qwen=${useQwen ? "true" : "false"}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cases, system_logs: readSystemLogs() }),
        signal: controller.signal
      }
    );
  } catch (error) {
    const wrapped = new Error(
      error.name === "AbortError"
        ? "The AI investigation service took too long to respond."
        : `AI investigation service is not running at ${AI_SERVICE_URL}.`
    );
    wrapped.status = 503;
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }

  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      `AI investigation service error: ${body.detail || response.status}`
    );
    error.status = 502;
    throw error;
  }

  body.execution_authorized = false;

  db.prepare(`
    INSERT INTO ai_summaries (summary_key, result_json, created_at)
    VALUES ('root_cause', ?, ?)
    ON CONFLICT(summary_key) DO UPDATE SET
      result_json = excluded.result_json,
      created_at = excluded.created_at
  `).run(JSON.stringify(body), getCurrentTime());

  return getSavedRootCause();
}
