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

export function clearInvestigations() {
  db.exec(`DELETE FROM ai_investigations;`);
}

export async function investigateCase(
  caseId,
  { useQwen = true } = {}
) {
  const caseRecord =
    getCaseById(caseId);

  if (!caseRecord) {
    const error = new Error("Case not found");
    error.status = 404;
    throw error;
  }

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    AI_TIMEOUT_MS
  );

  let response;

  try {
    response = await fetch(
      `${AI_SERVICE_URL}/investigate?use_qwen=${useQwen ? "true" : "false"}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(caseRecord),
        signal: controller.signal
      }
    );
  } catch (error) {
    const wrapped = new Error(
      error.name === "AbortError"
        ? "The AI investigation service took too long to respond."
        : `AI investigation service is not running at ${AI_SERVICE_URL}. Start it with: python -m uvicorn person3_ai.api_service:app --port 8001`
    );
    wrapped.status = 503;
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }

  const body =
    await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      `AI investigation service error: ${body.detail || response.status}`
    );
    error.status = 502;
    throw error;
  }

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
}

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
