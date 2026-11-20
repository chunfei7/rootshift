/*
  =========================================================
  MORNING FORECAST ("The exception that never happened")
  =========================================================

  Before the 9:00 run, ROOTSHIFT reads the settlement system's
  change notice and checks the incoming file. It then rehearses
  the 9:00 run on a copy that is thrown away, so the forecast is
  produced by the same rules as the real run.

  If a manager approves the tested fix before the run, the
  payments it covers are matched the moment the run finds them
  and never reach a person's queue. Each one still keeps its
  own record, checks and spot-check.

  Nothing here changes the matching rules. The real run is the
  normal runReconciliation().
  =========================================================
*/

import db from "../database.js";

import {
  runReconciliation,
  getCurrentTime,
  getCases
} from "./reconciliationService.js";

import {
  validationService,
  syncValidation,
  resetRuntime
} from "./operationalValidation.js";

import {
  cleanReference,
  requiredFieldsMatch,
  nonAmountFieldsMatch
} from "./matchingRules.js";

import {
  clearOrchestratorRun,
  forgetOrchestratorJob,
  runFixAgent
} from "./orchestratorService.js";

import {
  forgetCaseInvestigationJobs
} from "./aiInvestigationService.js";

import {
  seedDemoData
} from "../seed.js";

import {
  clearRecall,
  getRecall,
  startNewDayRecall
} from "./recallService.js";

export const EARLY_TIME = "07:30";
const RULE_ID = "PREFIX-B-V2";
const OPEN = ["PROPOSED", "TESTED_PASS", "TESTED_FAIL"];

db.exec(`
  CREATE TABLE IF NOT EXISTS morning_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    phase TEXT NOT NULL,
    result TEXT
  )
`);

let cache = null;

function state() {
  return db.prepare("SELECT * FROM morning_state WHERE id = 1").get() || null;
}

const NOTHING_CARRIED = { approved: false, trusted: false, approved_on_day: null };

/*
  What the morning knows about itself: which day it is, what was
  carried over from earlier days, and the result once the run is done.
*/
function meta() {
  const row = state();
  const saved = row?.result ? JSON.parse(row.result) : {};
  return { day: saved.day || 1, carried: saved.carried || NOTHING_CARRIED, result: saved.result || null };
}

function setState(phase, { day = 1, carried = NOTHING_CARRIED, result = null } = {}) {
  db.prepare(`
    INSERT INTO morning_state (id, phase, result) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET phase = excluded.phase, result = excluded.result
  `).run(phase, JSON.stringify({ day, carried, result }));
  cache = null;
}

export function clearMorning() {
  db.prepare("DELETE FROM morning_state").run();
  cache = null;
}

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function fixApproved() {
  return syncValidation().registry.versions.some(
    (x) => x.rule.id === RULE_ID && x.status === "APPROVED"
  );
}

/*
  The change notices the settlement systems published before the run.
  These are system-wide logs with no payment reference.
*/
function changeNotices() {
  return validationService.data.logs
    .filter((log) => log.event_type === "EXPORT_CONFIG_CHANGE")
    .map((log) => ({
      event_id: log.event_id,
      time: String(log.timestamp || "").slice(11, 16),
      source_system: log.source_system,
      format_version: String(log.format_version ?? ""),
      message: log.message
    }));
}

/*
  Check the incoming file against the bank's records. Nothing is
  assumed about the prefix: it is whatever text sits in front of a
  bank reference in records that otherwise have no exact match.
*/
function checkIncomingFile() {
  const ledgers = db.prepare("SELECT * FROM ledger_transactions ORDER BY id").all();
  const settlements = db.prepare(
    "SELECT * FROM settlement_transactions WHERE available_at <= ? ORDER BY id"
  ).all(getCurrentTime());

  const exact = new Set(ledgers.map((l) => `${l.expected_settlement_system}|${cleanReference(l.reference)}`));
  const groups = new Map();

  for (const s of settlements) {
    const reference = cleanReference(s.reference);
    if (exact.has(`${s.source_system}|${reference}`)) continue;

    const ledger = ledgers.find((l) => {
      const own = cleanReference(l.reference);
      return l.expected_settlement_system === s.source_system &&
        reference.length > own.length &&
        reference.endsWith(own);
    });
    if (!ledger) continue;

    const prefix = reference.slice(0, reference.length - cleanReference(ledger.reference).length);
    const key = `${s.source_system}|${s.format_version}|${prefix}`;
    const group = groups.get(key) || {
      source_system: s.source_system,
      format_version: String(s.format_version),
      prefix,
      records: 0,
      everything_else_agrees: 0,
      amount_also_differs: 0,
      examples: []
    };

    group.records += 1;
    if (requiredFieldsMatch(ledger, s)) group.everything_else_agrees += 1;
    else if (nonAmountFieldsMatch(ledger, s)) group.amount_also_differs += 1;
    if (group.examples.length < 6 && requiredFieldsMatch(ledger, s)) {
      group.examples.push({
        ledger_reference: ledger.reference,
        settlement_reference: s.reference,
        source_system: s.source_system,
        format_version: String(s.format_version)
      });
    }
    groups.set(key, group);
  }

  const patterns = [...groups.values()].sort((a, b) => b.records - a.records);
  for (const p of patterns) {
    p.records_in_file = settlements.filter(
      (s) => s.source_system === p.source_system && String(s.format_version) === p.format_version
    ).length;
  }

  return {
    records_checked: settlements.length,
    main_pattern: patterns[0] || null,
    other_patterns: patterns.slice(1).map(({ examples, ...rest }) => rest)
  };
}

/*
  Rehearse the 9:00 run. The real reconciliation runs inside a
  transaction that is always rolled back, so nothing is saved.
*/
function rehearse() {
  const rollback = new Error("rehearsal");
  let outcome = null;

  try {
    db.transaction(() => {
      runReconciliation();

      const rows = db.prepare(`
        SELECT type, status, proposed_action, COUNT(*) AS n
        FROM reconciliation_cases
        GROUP BY type, status, proposed_action
      `).all();

      const byType = {};
      let closedByFix = 0;
      for (const row of rows) {
        // A payment with two problems at once is shown on its own line.
        const kind = row.proposed_action === "ESCALATE_MIXED" ? "Two problems" : row.type;
        byType[kind] = (byType[kind] || 0) + row.n;
        if (row.type === "Prefix mismatch" && row.status === "Resolved") closedByFix += row.n;
      }

      const exceptions = rows.reduce((sum, row) => sum + row.n, 0);
      const total = db.prepare("SELECT COUNT(*) AS n FROM ledger_transactions").get().n;

      outcome = {
        payments: total,
        matched_straight_away: total - exceptions,
        exceptions_found: exceptions,
        by_type: byType,
        share_one_cause: byType["Prefix mismatch"] || 0,
        closed_by_approved_fix: closedByFix
      };

      throw rollback;
    })();
  } catch (error) {
    if (error !== rollback) throw error;
  }

  // The rehearsal touched the database and was undone; make the validation service read it again.
  db.prepare("UPDATE morning_state SET phase = phase WHERE id = 1").run();
  syncValidation();
  return outcome;
}

function buildForecast() {
  const approved = fixApproved();
  if (cache && cache.approved === approved) return cache.value;

  const run = rehearse();
  const file = checkIncomingFile();
  const preventable = run.share_one_cause;

  const value = {
    notices: changeNotices(),
    incoming_file: file,
    expected_at_run: {
      ...run,
      // What reaches a person's queue at 9:00, with and without the fix.
      opening_without_fix: run.exceptions_found,
      opening_with_fix: run.exceptions_found - preventable,
      preventable,
      // Covered by a fix approved on an earlier day: nothing to approve today.
      already_handled: meta().carried.approved ? run.closed_by_approved_fix : 0
    }
  };

  cache = { approved, value };
  return value;
}

function fixStatus() {
  const entry = syncValidation().registry.list().filter((r) => r.rule_id === RULE_ID).at(-1);
  return { status: entry?.status || "NONE", approved: entry?.status === "APPROVED" };
}

export function getMorning() {
  const row = state();
  if (!row) return { phase: "normal" };

  if (row.phase === "before_run") {
    const { day, carried } = meta();
    return {
      phase: "before_run",
      day,
      carried,
      time: EARLY_TIME,
      run_time: getCurrentTime(),
      fix: fixStatus(),
      ...buildForecast()
    };
  }

  const { day, carried, result } = meta();
  return { phase: row.phase, day, carried, result };
}

/*
  Start the demo day early: the data is loaded and the incoming
  file is in, but the 9:00 run has not happened, so no case exists.
*/
export function startEarlyMorning() {
  seedDemoData({ reconcile: false });
  clearRecall();
  forgetCaseInvestigationJobs();
  resetRuntime();
  clearOrchestratorRun();
  forgetOrchestratorJob();
  setState("before_run");
  syncValidation();
  return getMorning();
}

/*
  The next morning. The demo has one synthetic file, so it is replayed
  as the next day's batch: the payments, references and case numbers are
  the same as day 1. What carries over is real: an approved fix, the
  trust it earned and the tests it learned, so a problem ROOTSHIFT has
  already been told about needs nothing from anyone.
*/
export function startNextMorning() {
  const previous = meta();
  const day = previous.day + 1;
  const approved = fixApproved();
  // A reported problem that a manager overruled was a correct match, so it counts as a clean check.
  const recall = getRecall();
  const cleared = recall?.status === "overruled" ? recall.reported_case_id : null;
  const checks = getCases().filter((c) => c.spot_check).map((c) => ({
    status: c.spot_check.status === "problem" && (c.case_id ?? c.id) === cleared ? "confirmed" : c.spot_check.status
  }));
  const cleanToday = checks.length > 0 && checks.every((s) => s.status === "confirmed");
  const carried = {
    approved,
    // Trust is earned when every double-check came back clean, and kept unless one reports a problem.
    trusted: approved && !checks.some((s) => s.status === "problem") && (previous.carried.trusted || cleanToday),
    approved_on_day: approved ? (previous.carried.approved_on_day ?? previous.day) : null
  };
  const registry = db.prepare("SELECT value FROM runtime_state WHERE key = 'registry'").get();

  seedDemoData({ reconcile: false });
  forgetCaseInvestigationJobs();
  resetRuntime();
  if (approved && registry) {
    db.prepare(`
      INSERT INTO runtime_state (key, value) VALUES ('registry', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(registry.value);
  }
  startNewDayRecall();
  clearOrchestratorRun();
  forgetOrchestratorJob();
  setState("before_run", { day, carried });
  syncValidation();
  return getMorning();
}

/*
  Prepare and test a fix before the run. There are no cases yet,
  so its scope comes from the incoming file check. The same tests
  decide as on the desk, and only a manager can approve it.
*/
export function prepareEarlyFix() {
  if (state()?.phase !== "before_run") {
    throw fail(409, "The morning run has already started. Use the fix on the desk.");
  }
  const pattern = checkIncomingFile().main_pattern;
  if (!pattern || !pattern.everything_else_agrees) {
    throw fail(422, "The incoming file shows no shared pattern to fix.");
  }

  const v = syncValidation();
  const latest = v.registry.versions.filter((x) => x.rule.id === RULE_ID).at(-1);
  if (latest?.status === "APPROVED") {
    throw fail(409, "A fix is already approved.");
  }
  // Never silently replace a version that is already under review.
  if (latest && OPEN.includes(latest.status)) {
    return { passed: latest.status === "TESTED_PASS", version: latest.version, existing: true };
  }

  v.propose(
    {
      id: RULE_ID,
      reference_transform: "REMOVE_ONE_LEADING_LITERAL_PREFIX",
      prefix: pattern.prefix,
      source_system: pattern.source_system,
      format_version: pattern.format_version
    },
    "ROOTSHIFT-RULES",
    `Incoming file check at ${EARLY_TIME}, before the run: ${pattern.records} references in ${pattern.source_system}, file version ${pattern.format_version}, carry one leading ${pattern.prefix}. ${pattern.everything_else_agrees} agree on amount, currency, account and date.`
  );
  const report = syncValidation().testRule(RULE_ID);
  cache = null;
  return { passed: report.rule.status === "TESTED_PASS", version: report.rule.version };
}

/*
  Before the run, ask Qwen to propose the fix from the incoming file.
  The tests decide. If Qwen is down or its fix fails, the rules fix
  from the same file is kept (or prepared), so a tested fix is never lost.
*/
export async function askQwenEarly({ useQwen = true } = {}) {
  if (state()?.phase !== "before_run") {
    throw fail(409, "The morning run has already started. Use the fix on the desk.");
  }
  const pattern = checkIncomingFile().main_pattern;
  if (!pattern || !pattern.everything_else_agrees) {
    throw fail(422, "The incoming file shows no shared pattern to fix.");
  }
  try {
    return await runFixAgent({ useQwen, examples: pattern.examples, fallback: prepareEarlyFix });
  } finally {
    cache = null;
  }
}

/*
  The real 9:00 run. Payments covered by a fix approved before the
  run are matched as the run finds them; each is marked so the audit
  trail shows it never waited for a person.
*/
export function runMorning() {
  if (state()?.phase !== "before_run") {
    throw fail(409, "The morning run has already started.");
  }

  const forecast = buildForecast().expected_at_run;
  const { day, carried } = meta();
  const approvedEarly = fixApproved();
  // Approved on an earlier day and still in force: today needed no approval at all.
  const noApprovalNeeded = approvedEarly && carried.approved;
  const rule = approvedEarly ? syncValidation().activeRule() : null;

  let prevented = 0;

  // Any desk prepared before the run is out of date once the run has happened.
  clearOrchestratorRun();
  forgetOrchestratorJob();

  db.transaction(() => {
    runReconciliation();

    if (approvedEarly) {
      const covered = db.prepare(`
        SELECT DISTINCT case_id
        FROM audit_events
        WHERE event_type = 'KNOWN_FIX_APPLIED'
      `).all();

      const mark = db.prepare(`
        INSERT INTO audit_events (case_id, event_time, actor, event_type, details)
        VALUES (?, ?, 'SYSTEM', 'PREVENTED_BY_EARLY_APPROVAL', ?)
      `);

      for (const row of covered) {
        mark.run(
          row.case_id,
          getCurrentTime(),
          noApprovalNeeded
            ? `The ${rule.id} v${rule.version || 1} fix was approved on day ${carried.approved_on_day} and still applies. No approval was needed today: this payment was matched as the run found it and never waited for a person.`
            : `The ${rule.id} v${rule.version || 1} fix was approved at ${EARLY_TIME}, before the run. This payment was matched as the run found it and never waited for a person.`
        );
      }
      prevented = covered.length;
    }

    const found = db.prepare("SELECT COUNT(*) AS n FROM reconciliation_cases").get().n;
    const open = db.prepare("SELECT COUNT(*) AS n FROM reconciliation_cases WHERE status <> 'Resolved'").get().n;

    setState("after_run", { day, carried, result: {
      approved_early: approvedEarly,
      approved_at: noApprovalNeeded ? `day ${carried.approved_on_day}` : approvedEarly ? EARLY_TIME : null,
      no_approval_needed: noApprovalNeeded,
      forecast_without_fix: forecast.opening_without_fix,
      forecast_with_fix: forecast.opening_with_fix,
      exceptions_found: found,
      prevented,
      opened_for_people: open
    } });
  })();

  syncValidation();
  return getMorning();
}
