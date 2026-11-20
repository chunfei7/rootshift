/*
  =========================================================
  RECALL ("It earned its autonomy, and it just lost it")
  =========================================================

  When a spot-check reports a problem, the approved fix is
  suspended (reconciliationService does that). This service
  then puts every match that fix made under review.

  A recall never removes a link by itself. Nothing here calls
  the AI: recall, review and tests are rule-based and decided
  by people.
  =========================================================
*/

import db from "../database.js";

import {
  getCurrentTime
} from "./reconciliationService.js";

import {
  validationService,
  syncValidation,
  asLedger,
  asSettlement
} from "./operationalValidation.js";

import {
  runChallenges
} from "../../validation/counterexamples.mjs";

const RULE_ID = "PREFIX-B-V2";
const OPEN_VERSION = ["PROPOSED", "TESTED_PASS", "TESTED_FAIL"];

db.exec(`
  CREATE TABLE IF NOT EXISTS recall_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    data TEXT NOT NULL
  )
`);

function load() {
  const row = db.prepare("SELECT data FROM recall_state WHERE id = 1").get();
  return { recall: null, learned: [], ...(row ? JSON.parse(row.data) : {}) };
}

function save(data) {
  db.prepare(`
    INSERT INTO recall_state (id, data) VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET data = excluded.data
  `).run(JSON.stringify(data));
}

/*
  A new morning: the last recall is closed history, but what the
  fix learned from it stays. Learned tests are kept.
*/
export function startNewDayRecall() {
  const data = load();
  data.recall = null;
  save(data);
}

export function clearRecall() {
  db.prepare("DELETE FROM recall_state").run();
}

function audit(caseId, actor, eventType, details) {
  db.prepare(`
    INSERT INTO audit_events (case_id, event_time, actor, event_type, details)
    VALUES (?, ?, ?, ?, ?)
  `).run(caseId, getCurrentTime(), actor, eventType, details);
}

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

// The payments still under review for a recall in its current state.
function underReview(recall) {
  if (recall.status === "open") return recall.case_ids;
  if (recall.status === "upheld" && !recall.confirmed) {
    return recall.case_ids.filter((id) => id !== recall.reported_case_id);
  }
  return [];
}

function latestVersion() {
  return syncValidation().registry.versions.filter((v) => v.rule.id === RULE_ID).at(-1);
}

function present(data) {
  if (!data.recall) return null;
  const latest = latestVersion();
  return {
    ...data.recall,
    under_review: underReview(data.recall),
    learned_tests: data.learned
      .filter((t) => t.rule_id === data.recall.rule_id)
      .map(({ fixture, ...rest }) => rest),
    // Approved again, in a later version, after the manager's decision.
    reapproved: Boolean(
      data.recall.decision &&
      latest?.status === "APPROVED" &&
      latest.version > data.recall.rule_version
    )
  };
}

/*
  Learned tests join the standard tests whenever their fix is
  tested. The executable checks still decide pass or fail.
*/
const standardCounterexamples = validationService.counterexamples.bind(validationService);
validationService.counterexamples = (ruleId) => {
  const report = standardCounterexamples(ruleId);
  const rule = validationService.candidateRule(ruleId);
  const learned = load().learned.filter((t) => t.rule_id === rule.id);
  if (!learned.length) return report;

  const extra = runChallenges(rule, validationService.controls, learned.map((t) => t.fixture), {});
  const results = [...report.results, ...extra.results];
  const failed = results.filter((r) => !r.pass).map((r) => r.challenge_id);
  return {
    ...report,
    pass: failed.length === 0,
    passed: results.length - failed.length,
    total: results.length,
    failed,
    results
  };
};

// The reported payment's own two records, saved as a test for the fix.
function learnedTest(recall, expected) {
  const caseId = recall.reported_case_id;
  const row = db.prepare("SELECT * FROM reconciliation_cases WHERE id = ?").get(caseId);
  const link = db.prepare("SELECT * FROM reconciliation_links WHERE ledger_id = ?").get(row.ledger_id);
  if (!link) throw fail(409, `${caseId} has no match to learn from.`);

  const ledger = asLedger(db.prepare("SELECT * FROM ledger_transactions WHERE id = ?").get(link.ledger_id));
  const settlement = asSettlement(db.prepare("SELECT * FROM settlement_transactions WHERE id = ?").get(link.settlement_id));
  const blocked = expected === "BLOCK";

  return {
    challenge_id: `learned_${caseId.toLowerCase().replaceAll("-", "_")}_${blocked ? "must_not_match" : "must_still_match"}`,
    rule_id: recall.rule_id,
    case_id: caseId,
    expected,
    label: `Learned from ${caseId}: ${blocked ? "must not match" : "must still match"}`,
    fixture: {
      challenge_id: `learned_${caseId.toLowerCase().replaceAll("-", "_")}_${blocked ? "must_not_match" : "must_still_match"}`,
      expected,
      ledger: [ledger],
      settlements: [settlement],
      existing_links: []
    }
  };
}

export function getRecall() {
  return present(load());
}

/*
  Called after a spot-check reports a problem. The fix has just
  been suspended; every match it made goes under review. Links
  and case statuses are left exactly as they are.
*/
export function openRecall(caseId, { actor, note } = {}) {
  const data = load();
  const reporter = String(actor ?? "").trim();
  const detail = String(note ?? "").trim();

  // One recall at a time: a further report is recorded on the open one.
  if (data.recall?.status === "open") {
    if (data.recall.reported_case_id !== caseId) {
      data.recall.also_reported.push({ case_id: caseId, note: detail, actor: reporter });
      save(data);
    }
    return present(data);
  }

  const suspended = syncValidation().registry.versions
    .filter((v) => v.rule.id === RULE_ID && v.status === "REVOKED")
    .at(-1);
  if (!suspended) return present(data);

  const caseIds = db.prepare(`
    SELECT id FROM reconciliation_cases
    WHERE type = 'Prefix mismatch' AND status = 'Resolved'
    ORDER BY id
  `).all().map((row) => row.id);

  db.transaction(() => {
    for (const id of caseIds) {
      audit(
        id,
        "SYSTEM",
        "MATCH_RECALLED",
        `Under review: the ${RULE_ID} v${suspended.version} fix that matched this payment was suspended after a problem was reported on ${caseId}. The match has not been undone.`
      );
    }
    data.recall = {
      status: "open",
      rule_id: RULE_ID,
      rule_version: suspended.version,
      reported_case_id: caseId,
      note: detail,
      reported_by: reporter,
      case_ids: caseIds,
      also_reported: [],
      decision: null,
      confirmed: false,
      retest: null
    };
    save(data);
  })();

  return present(data);
}

/*
  A manager decides whether the report is right. Either way the
  reported payment becomes a permanent test for the fix.

  uphold:   that one match is undone and the payment goes to a
            person; the test says it must not match.
  overrule: every match is released; the test says it must
            still match.
*/
export function decideRecall({ decision, reason, actor } = {}) {
  const data = load();
  const recall = data.recall;
  if (!recall || recall.status !== "open") {
    throw fail(409, "There is no report waiting for a decision.");
  }
  if (!["uphold", "overrule"].includes(decision)) {
    throw fail(400, "Decision must be uphold or overrule.");
  }
  const why = String(reason ?? "").trim();
  if (!why) throw fail(400, "Give a reason for the decision.");
  const manager = String(actor ?? "").trim();
  if (!manager) throw fail(400, "A manager must record the decision.");
  if (manager === recall.reported_by) {
    throw fail(400, "The person who reported the problem cannot also decide it.");
  }

  const caseId = recall.reported_case_id;

  db.transaction(() => {
    if (decision === "uphold") {
      // Build the test from the two records before the link is removed.
      data.learned.push(learnedTest(recall, "BLOCK"));
      const row = db.prepare("SELECT * FROM reconciliation_cases WHERE id = ?").get(caseId);
      db.prepare("DELETE FROM reconciliation_links WHERE ledger_id = ?").run(row.ledger_id);
      db.prepare(`
        UPDATE reconciliation_cases
        SET status = 'Escalated', resolution = NULL, next_action = 'With a reviewer',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(caseId);
      audit(caseId, manager, "RECALL_UPHELD", `The report was upheld: ${why}`);
      audit(caseId, "SYSTEM", "MATCH_UNDONE", "The match was undone and the payment sent to a reviewer. The original records are unchanged.");
      recall.status = "upheld";
    } else {
      data.learned.push(learnedTest(recall, "MATCH"));
      audit(caseId, manager, "RECALL_OVERRULED", `The report was overruled: ${why}`);
      for (const id of recall.case_ids) {
        audit(id, "SYSTEM", "RECALL_RELEASED", `No longer under review: the report on ${caseId} was overruled. The match stands.`);
      }
      recall.status = "overruled";
    }
    recall.decision = { decision, by: manager, reason: why };
    save(data);
  })();

  return present(data);
}

/*
  After a report is upheld, the fix's other matches stay under
  review until a person confirms them, in one action.
*/
export function confirmRemaining({ actor } = {}) {
  const data = load();
  const recall = data.recall;
  if (!recall || recall.status !== "upheld" || recall.confirmed) {
    throw fail(409, "There are no matches waiting to be confirmed.");
  }
  const person = String(actor ?? "").trim();
  if (!person) throw fail(400, "A person must confirm the matches.");

  db.transaction(() => {
    for (const id of underReview(recall)) {
      audit(id, person, "RECALL_CONFIRMED", `Confirmed after review: this match stands. The report concerned ${recall.reported_case_id} only.`);
    }
    recall.confirmed = true;
    save(data);
  })();

  return present(data);
}

/*
  Test the suspended fix again, now with its learned test. An open
  version is reused; otherwise the suspended version's own scope is
  proposed again. Passing only makes it eligible: a manager approves.
*/
export function retestFix() {
  const data = load();
  const recall = data.recall;
  if (!recall?.decision) {
    throw fail(409, "A manager must decide the report before the fix is tested again.");
  }

  const service = syncValidation();
  const latest = latestVersion();
  if (latest?.status === "APPROVED") {
    throw fail(409, "The fix is already approved.");
  }
  if (!latest || !OPEN_VERSION.includes(latest.status)) {
    const suspended = service.registry.versions
      .find((v) => v.rule.id === recall.rule_id && v.version === recall.rule_version);
    const { id, reference_transform, prefix, source_system, format_version } = suspended.rule;
    service.propose(
      { id, reference_transform, prefix, source_system, format_version },
      "ROOTSHIFT-RULES",
      `Proposed again after the report on ${recall.reported_case_id} was ${recall.status}. Same scope as the suspended version ${recall.rule_version}.`
    );
  }

  const report = syncValidation().testRule(recall.rule_id);
  recall.retest = {
    version: report.rule.version,
    passed: report.rule.status === "TESTED_PASS",
    tests_passed: report.challenges.passed,
    tests_total: report.challenges.total,
    failed: report.challenges.failed
  };
  save(data);
  return present(data);
}
