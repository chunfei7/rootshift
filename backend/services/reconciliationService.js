import {executionDecision, executionContext, executionLinks, activeRule, syncValidation} from "./operationalValidation.js";
import db from "../database.js";
import { getMomCaseEvidence, observeUnexplainedCase } from "./momAgentService.js";

/*
  All matching rules live in matchingRules.js so the
  validation tests check exactly what the backend runs.
  Reference matching is case-sensitive, and the OCBC-
  prefix is removed only for SETTLEMENT_B export version 2.
*/
import {
  cleanReference,
  settlementComparisonReference,
  requiredFieldsMatch,
  nonAmountFieldsMatch,
  isEligibleSettlement
} from "./matchingRules.js";

export { settlementComparisonReference };

/*
  =========================================================
  ROOTSHIFT RECONCILIATION SERVICE
  =========================================================
*/

/*
  Case types that a person must resolve; automatic
  resolution is never allowed for them.
*/
const HUMAN_REVIEW_ONLY = [
  "Amount mismatch",
  "Ambiguous match",
  "Unmatched transaction"
];

/*
  Two-problem payment: the settlement has the scoped "OCBC-"
  prefix AND a different amount. It stays an "Unmatched
  transaction" (so the AI routing and frontend need no new
  type), and this proposed action marks it for its own
  risk reason. It is human-review-only, like every
  Unmatched transaction.
*/
const MIXED_ACTION = "ESCALATE_MIXED";

const ALLOWED_SIMULATION_TIMES = [
  "09:00",
  "09:15",
  "10:00"
];


/*
  =========================================================
  SIMULATION CLOCK
  =========================================================

  SQLite has CURRENT_TIME as a keyword,
  so "current_time" is always quoted.
  =========================================================
*/

function normaliseClockTime(value) {
  const text =
    String(value ?? "")
      .trim();

  if (/^\d{2}:\d{2}:\d{2}$/.test(text)) {
    return text.substring(0, 5);
  }

  if (/^\d{2}:\d{2}$/.test(text)) {
    return text;
  }

  return "09:00";
}


export function getCurrentTime() {
  const row =
    db.prepare(`
      SELECT "current_time" AS simulation_time
      FROM simulation_state
      WHERE id = 1
    `).get();

  return normaliseClockTime(
    row?.simulation_time
  );
}


function getVisibleSettlements() {
  const currentTime =
    getCurrentTime();

  return db.prepare(`
    SELECT *
    FROM settlement_transactions
    WHERE available_at <= ?
    ORDER BY id
  `).all(
    currentTime
  );
}


/*
  =========================================================
  BASIC DATABASE HELPERS
  =========================================================
*/

function getLedger(ledgerId) {
  return db.prepare(`
    SELECT *
    FROM ledger_transactions
    WHERE id = ?
  `).get(
    ledgerId
  );
}


function generateCaseId() {
  const result =
    db.prepare(`
      SELECT
        COALESCE(
          MAX(
            CAST(
              SUBSTR(id, 6)
              AS INTEGER
            )
          ),
          0
        ) AS max_number
      FROM reconciliation_cases
    `).get();

  const nextNumber =
    result.max_number + 1;

  return (
    `CASE-${String(nextNumber).padStart(4, "0")}`
  );
}


/*
  =========================================================
  AUDIT TRAIL
  =========================================================
*/

function addAuditEvent(
  caseId,
  actor,
  eventType,
  details
) {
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
    getCurrentTime(),
    actor,
    eventType,
    details
  );
}


/*
  =========================================================
  CASE CREATION
  =========================================================
*/

function createCase(
  ledger,
  type,
  status,
  proposedAction,
  nextAction
) {
  const existingCase =
    db.prepare(`
      SELECT *
      FROM reconciliation_cases
      WHERE ledger_id = ?
    `).get(
      ledger.id
    );

  if (existingCase) {
    return existingCase;
  }

  const caseId =
    generateCaseId();

  db.prepare(`
    INSERT INTO reconciliation_cases (
      id,
      ledger_id,
      type,
      status,
      proposed_action,
      next_action
    )
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    caseId,
    ledger.id,
    type,
    status,
    proposedAction,
    nextAction
  );

  addAuditEvent(
    caseId,
    "SYSTEM",
    "CASE_CREATED",
    `${type} detected for ${ledger.reference}.`
  );

  return db.prepare(`
    SELECT *
    FROM reconciliation_cases
    WHERE id = ?
  `).get(
    caseId
  );
}


/*
  =========================================================
  RECONCILIATION LINK
  =========================================================
*/

function createLink(
  ledgerId,
  settlementId,
  caseId = null
) {
  db.prepare(`
    INSERT INTO reconciliation_links (
      ledger_id,
      settlement_id,
      case_id
    )
    VALUES (?, ?, ?)
  `).run(
    ledgerId,
    settlementId,
    caseId
  );
}


/*
  =========================================================
  SETTLEMENT HELPERS
  =========================================================
*/

function getCorrectSystemSettlements(
  ledger, visible
) {
  return visible
    .filter(
      (settlement) =>
        settlement.source_system ===
        ledger.expected_settlement_system
    );
}


function getRelatedSettlements(ledger, decision = executionDecision(ledger), visible = getVisibleSettlements()) {
  return visible.filter(settlement =>
    settlement.source_system === ledger.expected_settlement_system &&
    (String(settlement.id) === decision.settlement_id ||
      settlementComparisonReference(settlement) === cleanReference(ledger.reference))
  );
}

function getEligibleSettlements(ledger, visible) {
  const settlements = visible ?? getVisibleSettlements();
  return settlements.filter(settlement => isEligibleSettlement(ledger, settlement));
}

/*
  =========================================================
  RULE APPROVAL
  =========================================================
*/

function validateRuleApproval(caseRecord, rule) {
 return caseRecord.type !== 'Prefix mismatch' || (rule ?? activeRule()).id !== 'EXACT-V1';
}


/*
  =========================================================
  KNOWN FIX ("FIXED THIS BEFORE?")
  =========================================================
*/

function applyKnownFix(caseRecord) {
  const rule = activeRule();

  try {
    resolveCase(caseRecord.id, { actor: "ROOTSHIFT-AUTO" });

    addAuditEvent(
      caseRecord.id,
      "ROOTSHIFT-AUTO",
      "KNOWN_FIX_APPLIED",
      `Fixed this before: the approved ${rule.id} v${rule.version || 1} fix covers this pattern, so it was applied automatically with no person involved.`
    );
  } catch (error) {
    addAuditEvent(
      caseRecord.id,
      "SYSTEM",
      "KNOWN_FIX_BLOCKED",
      `The approved fix was not applied automatically: ${error.message}`
    );
  }
}


/*
  =========================================================
  RISK LEVEL
  =========================================================

  Risk standard: how bad is it if the system is wrong, and has a
  person already approved this pattern? Checked in this order, and
  the first match wins.

  1. Could money move wrongly, or is the match unclear? That means a
     material amount gap, more than one candidate, no rule that covers
     it, or a late record past the deadline.
     High: a person decides every time.
  2. Is it a new pattern, or a small amount gap?
     Medium: a manager signs off.
  3. Otherwise: a late record still inside its deadline, or a pattern
     a person already approved.
     Low: the system acts. One in every SPOT_CHECK_EVERY automatic
     fixes is also flagged for a person to spot-check afterwards.

  The two numbers below are illustrative demo policy, not OCBC policy.
*/

export const AMOUNT_MATERIAL_PCT = 5;
export const SPOT_CHECK_EVERY = 10;

export function riskOf(caseRecord) {
  if (caseRecord.type === "Delayed settlement") {
    return caseRecord.status === "Escalated"
      ? { level: "High", reason: "Past the 10:00 deadline, so a person decides" }
      : { level: "Low", reason: "Closes by itself when the settlement record arrives" };
  }

  if (caseRecord.type === "Prefix mismatch") {
    return validateRuleApproval(caseRecord)
      ? { level: "Low", reason: "Fixed this before: an approved fix covers this pattern" }
      : { level: "Medium", reason: "New pattern: a manager signs off the fix once" };
  }

  if (caseRecord.proposed_action === MIXED_ACTION) {
    return {
      level: "High",
      reason:
        "Two problems: the reference has an extra OCBC- and the amount differs, so a person decides"
    };
  }

  if (caseRecord.type === "Amount mismatch") {
    const gap = caseRecord.amount_gap_pct;

    if (typeof gap === "number" && gap < AMOUNT_MATERIAL_PCT) {
      return {
        level: "Medium",
        reason: `Small amount gap (${gap.toFixed(1)}% of the payment, under ${AMOUNT_MATERIAL_PCT}%): a manager checks it`
      };
    }

    return {
      level: "High",
      reason:
        typeof gap === "number"
          ? `Money differs by ${gap.toFixed(1)}% of the payment, so a person decides`
          : "Money differs, so a person decides"
    };
  }

  return {
    level: "High",
    reason:
      caseRecord.type === "Ambiguous match"
        ? "More than one record could match, so a person decides"
        : "No approved rule covers it, so a person decides"
  };
}


/*
  The size of an amount gap, as a percentage of the ledger amount.
  Only a case with exactly one candidate settlement has a gap.
*/
function amountGapPercent(ledgerId, ledger = getLedger(ledgerId), settlements) {

  if (!ledger || !ledger.amount_minor) {
    return null;
  }

  const candidates = (settlements ?? getRelatedSettlements(ledger)).filter(
    (settlement) =>
      nonAmountFieldsMatch(ledger, settlement) &&
      settlement.amount_minor !== ledger.amount_minor
  );

  if (candidates.length !== 1) {
    return null;
  }

  return (
    (Math.abs(candidates[0].amount_minor - ledger.amount_minor) /
      ledger.amount_minor) *
    100
  );
}

function riskInput(caseRecord, ledger, settlements) {
  return {
    ...caseRecord,
    amount_gap_pct:
      caseRecord.type === "Amount mismatch"
        ? amountGapPercent(caseRecord.ledger_id, ledger, settlements)
        : undefined
  };
}


/*
  =========================================================
  SPOT-CHECK OF AUTOMATIC FIXES

  Every SPOT_CHECK_EVERY-th prefix case (by case number, so the
  choice never changes during a demo) is flagged. Once the case is
  resolved, a person confirms it looks right, or reports a problem.
  A problem suspends the approved fix until it is reviewed.
  =========================================================
*/

const SPOT_CHECK_EVENTS = {
  SPOT_CHECK_CONFIRMED: "confirmed",
  SPOT_CHECK_PROBLEM: "problem"
};

function spotCheckIds() {
  const ids = db
    .prepare(
      `SELECT id FROM reconciliation_cases WHERE type = 'Prefix mismatch' ORDER BY id`
    )
    .all()
    .map((row) => row.id);

  return new Set(ids.filter((_, index) => (index + 1) % SPOT_CHECK_EVERY === 0));
}

function spotCheckResults() {
  const results = new Map();

  for (const row of db
    .prepare(
      `SELECT case_id, event_type FROM audit_events
       WHERE event_type IN ('SPOT_CHECK_CONFIRMED', 'SPOT_CHECK_PROBLEM')
       ORDER BY id`
    )
    .all()) {
    results.set(row.case_id, SPOT_CHECK_EVENTS[row.event_type]);
  }

  return results;
}

function spotCheckFor(caseRecord, flagged, results) {
  const id = caseRecord.case_id ?? caseRecord.id;

  if (!flagged.has(id) || caseRecord.status !== "Resolved") {
    return null;
  }

  return {
    status: results.get(id) ?? "pending",
    every: SPOT_CHECK_EVERY
  };
}

function spotCheckError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function recordSpotCheck(caseId, { result, actor, note } = {}) {
  if (!["confirmed", "problem"].includes(result)) {
    throw spotCheckError(400, "Result must be confirmed or problem.");
  }

  const person = String(actor ?? "").trim();

  if (!person || person === "ROOTSHIFT-AUTO") {
    throw spotCheckError(400, "A person must record a spot-check.");
  }

  const detail = String(note ?? "").trim();

  if (result === "problem" && !detail) {
    throw spotCheckError(400, "Say what looked wrong.");
  }

  const caseRecord = db
    .prepare(`SELECT * FROM reconciliation_cases WHERE id = ?`)
    .get(caseId);

  if (!caseRecord) {
    throw spotCheckError(404, "Case not found.");
  }

  const check = spotCheckFor(
    caseRecord,
    spotCheckIds(),
    spotCheckResults()
  );

  if (!check) {
    throw spotCheckError(409, "This case is not flagged for a spot-check.");
  }

  if (check.status !== "pending") {
    throw spotCheckError(409, "This spot-check was already recorded.");
  }

  addAuditEvent(
    caseId,
    person,
    result === "confirmed" ? "SPOT_CHECK_CONFIRMED" : "SPOT_CHECK_PROBLEM",
    result === "confirmed"
      ? `Spot-check: the automatic fix looks right.${detail ? ` ${detail}` : ""}`
      : `Spot-check: problem reported. ${detail}`
  );

  if (result === "problem") {
    const rule = activeRule();

    if (rule.id !== "EXACT-V1") {
      syncValidation().revoke(rule.id, {
        reviewer: person,
        reason: `Spot-check of ${caseId} found a problem: ${detail}`
      });

      addAuditEvent(
        caseId,
        "SYSTEM",
        "APPROVED_FIX_SUSPENDED",
        `The approved ${rule.id} fix was suspended until a manager reviews it. Records already linked keep their audit trail.`
      );
    }
  }

  return getCaseById(caseId);
}


/*
  =========================================================
  MAIN RECONCILIATION ENGINE
  =========================================================
*/

export function runReconciliation(ledgerReference = null) {
  const ledgers = ledgerReference === null
    ? db.prepare("SELECT * FROM ledger_transactions ORDER BY id").all()
    : db.prepare("SELECT * FROM ledger_transactions WHERE reference = ? ORDER BY id").all(ledgerReference);

  // This scan writes links and cases, not settlement records.
  const visible = getVisibleSettlements();
  for (const ledger of ledgers) {

    /*
      -------------------------------------------------------
      Already reconciled
      -------------------------------------------------------
    */

    const existingLink =
      db.prepare(`
        SELECT *
        FROM reconciliation_links
        WHERE ledger_id = ?
      `).get(
        ledger.id
      );

    if (existingLink) {
      continue;
    }


    /*
      -------------------------------------------------------
      Existing exception case
      -------------------------------------------------------
    */

    const existingCase =
      db.prepare(`
        SELECT *
        FROM reconciliation_cases
        WHERE ledger_id = ?
      `).get(
        ledger.id
      );

    if (existingCase) {
      continue;
    }


    const settlements =
      getCorrectSystemSettlements(
        ledger, visible
      );


    /*
      ======================================================
      1. EXACT MATCH
      ======================================================

      Reference comparison is CASE-SENSITIVE.
    */

    const exactMatches =
      settlements.filter(
        (settlement) =>
          cleanReference(
            settlement.reference
          ) ===
            cleanReference(
              ledger.reference
            ) &&

          requiredFieldsMatch(
            ledger,
            settlement
          )
      );


    if (
      exactMatches.length === 1
    ) {
      createLink(
        ledger.id,
        exactMatches[0].id,
        null
      );

      continue;
    }


    if (
      exactMatches.length > 1
    ) {
      createCase(
        ledger,
        "Ambiguous match",
        "New",
        "HUMAN_REVIEW_REQUIRED",
        "Review evidence"
      );

      continue;
    }


    /*
      ======================================================
      2. AMOUNT MISMATCH
      ======================================================
    */

    const sameReferenceCandidates =
      settlements.filter(
        (settlement) =>
          cleanReference(
            settlement.reference
          ) ===
            cleanReference(
              ledger.reference
            ) &&

          nonAmountFieldsMatch(
            ledger,
            settlement
          )
      );


    if (
      sameReferenceCandidates.length ===
        1 &&

      sameReferenceCandidates[0]
        .amount_minor !==
        ledger.amount_minor
    ) {
      createCase(
        ledger,
        "Amount mismatch",
        "New",
        "HUMAN_REVIEW_REQUIRED",
        "Review evidence"
      );

      continue;
    }


    if (
      sameReferenceCandidates.length >
      1
    ) {
      createCase(
        ledger,
        "Ambiguous match",
        "New",
        "HUMAN_REVIEW_REQUIRED",
        "Review evidence"
      );

      continue;
    }


    /*
      ======================================================
      2b. TWO PROBLEMS: REFERENCE AND AMOUNT
      ======================================================
      The settlement has the scoped "OCBC-" prefix AND a
      different amount. Neither problem alone explains it,
      so it is never linked: a person always decides, even
      after the prefix fix is approved.
    */
    const mixedCandidates =
      settlements.filter(
        (settlement) =>
          cleanReference(settlement.reference) !==
            cleanReference(ledger.reference) &&
          settlementComparisonReference(settlement) ===
            cleanReference(ledger.reference) &&
          nonAmountFieldsMatch(ledger, settlement) &&
          settlement.amount_minor !== ledger.amount_minor
      );

    if (mixedCandidates.length === 1) {
      createCase(
        ledger,
        "Unmatched transaction",
        "New",
        MIXED_ACTION,
        "Review evidence"
      );
      continue;
    }


    /*
      ======================================================
      3. PREFIX MISMATCH
      ======================================================

      Prefix matching is intentionally
      case-sensitive.

      Only:

          OCBC-

      is recognised.

      Lowercase:

          ocbc-

      is NOT approved.
    */

    const prefixCandidates =
      settlements.filter(
        (settlement) =>

          cleanReference(
            settlement.reference
          ) !==
            cleanReference(
              ledger.reference
            ) &&

          settlementComparisonReference(
            settlement
          ) ===
            cleanReference(
              ledger.reference
            ) &&

          requiredFieldsMatch(
            ledger,
            settlement
          )
      );


    if (
      prefixCandidates.length === 1
    ) {
      const created =
        createCase(
          ledger,
          "Prefix mismatch",
          "New",
          "NORMALISE_APPROVED_PREFIX",
          "Review proposed fix"
        );

      /*
        "Fixed this before?" A person already approved a
        fix for this pattern, so a new case with the same
        pattern is resolved with no person involved. The
        usual controls in resolveCase still run.
      */
      if (validateRuleApproval(created)) {
        applyKnownFix(created);
      }

      continue;
    }


    if (
      prefixCandidates.length > 1
    ) {
      createCase(
        ledger,
        "Ambiguous match",
        "New",
        "HUMAN_REVIEW_REQUIRED",
        "Review evidence"
      );

      continue;
    }


    /*
      ======================================================
      4. DELAYED / MISSING SETTLEMENT
      ======================================================
    */

    const processingLog =
      db.prepare(`
        SELECT *
        FROM processing_logs
        WHERE ledger_reference = ?
        ORDER BY id DESC
        LIMIT 1
      `).get(
        ledger.reference
      );


    if (
      processingLog?.status ===
      "PROCESSING"
    ) {
      createCase(
        ledger,
        "Delayed settlement",
        "Pending",
        "WAIT_AND_RECHECK",
        "Wait for settlement"
      );

      continue;
    }


    /*
      ======================================================
      5. UNMATCHED (fits none of the known patterns)
      ======================================================

      e.g. a settlement with an unapproved format, or no
      settlement and no processing log. Every unreconciled
      transaction must still appear in the queue for a
      person; it must never silently disappear.
    */

    db.transaction(() => {
      const created = createCase(
        ledger,
        "Unmatched transaction",
        "New",
        "HUMAN_REVIEW_REQUIRED",
        "Investigate settlement"
      );
      observeUnexplainedCase(created, ledger, settlements);
    })();
  }
}


/*
  =========================================================
  GET ALL CASES
  =========================================================
*/

export function getCases() {
  const rows =
    db.prepare(`
      SELECT
        c.id,
        c.ledger_id,
        c.type,
        c.status,
        c.proposed_action,
        c.next_action,
        c.resolution,

        l.reference,
        l.amount_minor,
        l.currency

      FROM reconciliation_cases c

      JOIN ledger_transactions l
        ON l.id = c.ledger_id

      ORDER BY c.id
    `).all();


  const flagged = spotCheckIds();
  const checked = spotCheckResults();

  return rows.map(
    (row) => ({
      case_id:
        row.id,

      type:
        row.type,

      status:
        row.status,

      ledger_reference:
        row.reference,

      amount_minor:
        row.amount_minor,

      currency:
        row.currency,

      proposed_action:
        row.proposed_action,

      next_action:
        row.next_action,

      resolution:
        row.resolution,

      risk:
        riskOf(riskInput(row)),

      spot_check:
        spotCheckFor(row, flagged, checked)
    })
  );
}


/*
  =========================================================
  GET AUDIT EVENTS
  =========================================================
*/

export function getAuditEvents(
  caseId
) {
  return db.prepare(`
    SELECT
      id,
      event_time,
      actor,
      event_type,
      details

    FROM audit_events

    WHERE case_id = ?

    ORDER BY id
  `).all(
    caseId
  );
}


/*
  =========================================================
  GET ONE CASE
  =========================================================
*/

export function getCaseById(
  caseId, visible = getVisibleSettlements(), context, spotChecks
) {
  const caseRecord =
    db.prepare(`
      SELECT *
      FROM reconciliation_cases
      WHERE id = ?
    `).get(
      caseId
    );


  if (!caseRecord) {
    return null;
  }


  const ledger =
    getLedger(
      caseRecord.ledger_id
    );


  const decision = executionDecision(ledger, context);
  const settlements = getRelatedSettlements(ledger, decision, visible);
  const eligible = getEligibleSettlements(ledger, visible);
  const momEvidence = caseRecord.type === "Unmatched transaction" && caseRecord.proposed_action === "HUMAN_REVIEW_REQUIRED"
    ? getMomCaseEvidence(caseRecord, ledger, visible, context) : null;
  if (momEvidence && !settlements.some(s => s.id === momEvidence.settlement.id)) {
    settlements.push(momEvidence.settlement); // Evidence only. This cannot add an eligible match.
  }


  const processingLogs =
    db.prepare(`
      SELECT *
      FROM processing_logs
      WHERE ledger_reference = ?
      ORDER BY id
    `).all(
      ledger.reference
    );


  const amountMismatch =
    settlements.some(
      (settlement) =>
        nonAmountFieldsMatch(
          ledger,
          settlement
        ) &&

        settlement.amount_minor !==
          ledger.amount_minor
    );


  const missingInformation = [];


  if (
    settlements.length === 0
  ) {
    missingInformation.push(
      "Settlement record not currently available"
    );
  }


  if (
    caseRecord.type ===
      "Prefix mismatch" &&

    caseRecord.status !==
      "Resolved"
  ) {
    missingInformation.push(
      "Approved prefix rule required before automatic resolution"
    );
  }


  if (
    caseRecord.type ===
    "Amount mismatch"
  ) {
    missingInformation.push(
      "Human decision required because transaction amounts differ"
    );
  }


  if (
    caseRecord.type ===
    "Ambiguous match"
  ) {
    missingInformation.push(
      "Unique settlement match cannot be established"
    );
  }

  if (
    caseRecord.type ===
    "Unmatched transaction"
  ) {
    missingInformation.push(
      "No settlement matches under any approved rule"
    );
  }


  return {
    case_id:
      caseRecord.id,

    type:
      caseRecord.type,

    status:
      caseRecord.status,

    ledger,

    related_settlements:
      settlements,
    ...(momEvidence ? { novel_pattern: momEvidence.pattern } : {}),

    evidence: {
      processing_logs:
        processingLogs,

      amount_mismatch_detected:
        amountMismatch
    },

    missing_information:
      missingInformation,

    proposed_action:
      caseRecord.proposed_action,

    next_action:
      caseRecord.next_action,

    resolution:
      caseRecord.resolution,

    risk:
      riskOf(riskInput(caseRecord, ledger, settlements)),

    spot_check:
      spotCheckFor(caseRecord, spotChecks?.flagged ?? spotCheckIds(), spotChecks?.checked ?? spotCheckResults()),

    reviewer: {
      decision:
        caseRecord.reviewer_decision,

      reason:
        caseRecord.reviewer_reason,

      actor:
        caseRecord.reviewer_actor
    },

    controls: {
      settlement_record_received:
        settlements.length > 0,

      required_fields_match:
        eligible.length > 0,

      unique_match:
        eligible.length === 1,

      reference_can_be_normalised:
        settlements.some(
          (settlement) =>
            settlementComparisonReference(
              settlement
            ) ===
            cleanReference(
              ledger.reference
            )
        ),

      original_amount_preserved:
        true,

      automatic_resolution_allowed:
        decision.action === 'MATCH' && !HUMAN_REVIEW_ONLY.includes(caseRecord.type)
    },

    audit_events:
      getAuditEvents(
        caseId
      ),

    simulation_time:
      getCurrentTime()
  };
}


// A single workspace snapshot reuses the same visible settlement rows.
export function getCaseDetails() {
  const visible = getVisibleSettlements(), context = executionContext();
  const spotChecks = { flagged: spotCheckIds(), checked: spotCheckResults() };
  return db.prepare("SELECT id FROM reconciliation_cases ORDER BY id")
    .all().map(({id}) => getCaseById(id, visible, context, spotChecks));
}


/*
  =========================================================
  AUTOMATIC CASE RESOLUTION
  =========================================================
*/

export function resolveCase(
  caseId,
  payload = {},
  includeDetail = true,
  batchContext
) {
  const caseRecord =
    db.prepare(`
      SELECT *
      FROM reconciliation_cases
      WHERE id = ?
    `).get(
      caseId
    );


  if (!caseRecord) {
    const error =
      new Error(
        "Case not found"
      );

    error.status = 404;

    throw error;
  }


  /*
    ========================================================
    IDEMPOTENCY
    ========================================================
  */

  if (
    caseRecord.status ===
    "Resolved"
  ) {
    return includeDetail ? getCaseById(caseId) : null;
  }


  /*
    ========================================================
    HUMAN-ONLY CASES
    ========================================================
  */

  if (
    HUMAN_REVIEW_ONLY.includes(
      caseRecord.type
    )
  ) {
    const error =
      new Error(
        "This case requires human review and cannot be automatically resolved."
      );

    error.status = 409;

    throw error;
  }


  /*
    ========================================================
    APPROVED PREFIX RULE
    ========================================================
  */

  if (
    !validateRuleApproval(
      caseRecord,
      batchContext?.rule
    )
  ) {
    const error =
      new Error(
        "Approved prefix normalisation rule is required."
      );

    error.status = 409;

    throw error;
  }


  const ledger =
    getLedger(
      caseRecord.ledger_id
    );


  /*
    Re-run the authoritative controls
    immediately before execution.
  */
  // The bulk transaction fixes ledger/settlement inputs and approval for its duration.
  // Reload links for each case because earlier successful rows can change them.
  const decision = executionDecision(ledger, batchContext && {...batchContext, links:executionLinks()});
  if (decision.action !== 'MATCH') {
    const error = new Error(decision.reason); error.status=409; throw error;
  }
  const candidates = [db.prepare('SELECT * FROM settlement_transactions WHERE id=?').get(Number(decision.settlement_id))];
  const settlement = candidates[0];

  /*
    ========================================================
    DUPLICATE LEDGER PROTECTION
    ========================================================
  */

  const existingLedgerLink =
    db.prepare(`
      SELECT *
      FROM reconciliation_links
      WHERE ledger_id = ?
    `).get(
      ledger.id
    );


  if (existingLedgerLink) {
    const error =
      new Error(
        "Ledger transaction is already linked."
      );

    error.status = 409;

    throw error;
  }


  /*
    ========================================================
    DUPLICATE SETTLEMENT PROTECTION
    ========================================================
  */

  const existingSettlementLink =
    db.prepare(`
      SELECT *
      FROM reconciliation_links
      WHERE settlement_id = ?
    `).get(
      settlement.id
    );


  if (existingSettlementLink) {
    const error =
      new Error(
        "Settlement transaction is already linked."
      );

    error.status = 409;

    throw error;
  }


  const actor =
    payload.actor ??
    "ROOTSHIFT";


  /*
    One "Apply fix" click resolves many cases. The shared batch ID
    lets metrics count that click as a single human action.
  */
  const batchNote =
    typeof payload.batch_id === "string" &&
    /^[A-Za-z0-9-]{1,40}$/.test(payload.batch_id)
      ? ` Batch ${payload.batch_id}.`
      : "";


  const resolution =
    caseRecord.type ===
      "Delayed settlement"

      ? "DELAYED_SETTLEMENT_LINKED"

      : "AUTO_LINKED";


  /*
    ========================================================
    ATOMIC EXECUTION
    ========================================================
  */

  const transaction =
    db.transaction(() => {

      createLink(
        ledger.id,
        settlement.id,
        caseId
      );


      /*
        Verify the link immediately.
      */
      const verifiedLink =
        db.prepare(`
          SELECT *
          FROM reconciliation_links

          WHERE ledger_id = ?
            AND settlement_id = ?
            AND case_id = ?
        `).get(
          ledger.id,
          settlement.id,
          caseId
        );


      if (!verifiedLink) {
        throw new Error(
          "Reconciliation verification failed."
        );
      }


      db.prepare(`
        UPDATE reconciliation_cases

        SET
          status = 'Resolved',
          resolution = ?,
          next_action = 'View receipt',
          updated_at = CURRENT_TIMESTAMP

        WHERE id = ?
      `).run(
        resolution,
        caseId
      );


      addAuditEvent(
        caseId,
        actor,
        "AUTOMATIC_RESOLUTION",
        `Linked ledger ${ledger.reference} to settlement ${settlement.reference} under ${decision.rule_id} v${decision.rule_version}. Original transaction amounts were preserved.${batchNote}`
      );


      addAuditEvent(
        caseId,
        "SYSTEM",
        "VERIFICATION_PASSED",
        "Reconciliation link verified successfully."
      );
    });


  transaction();


  return includeDetail ? getCaseById(caseId) : null;
}


/*
  =========================================================
  HUMAN REVIEW
  =========================================================
*/

export function reviewCase(
  caseId,
  payload = {},
  includeDetail = true
) {
  const decision =
    String(
      payload.decision ?? ""
    )
      .trim()
      .toUpperCase();


  const reason =
    String(
      payload.reason ?? ""
    )
      .trim();


  const actor =
    String(
      payload.actor ??
      "ANALYST"
    )
      .trim();


  if (
    !decision ||
    !reason
  ) {
    const error =
      new Error(
        "Decision and reason are required."
      );

    error.status = 400;

    throw error;
  }


  const allowedDecisions = [
    "ESCALATE",
    "KEEP_OPEN"
  ];


  if (
    !allowedDecisions.includes(
      decision
    )
  ) {
    const error =
      new Error(
        `Decision must be one of: ${allowedDecisions.join(", ")}.`
      );

    error.status = 400;

    throw error;
  }


  const caseRecord =
    db.prepare(`
      SELECT *
      FROM reconciliation_cases
      WHERE id = ?
    `).get(
      caseId
    );


  if (!caseRecord) {
    const error =
      new Error(
        "Case not found"
      );

    error.status = 404;

    throw error;
  }


  if (
    caseRecord.status ===
    "Resolved"
  ) {
    const error =
      new Error(
        "Resolved cases cannot be sent for human review."
      );

    error.status = 409;

    throw error;
  }


  // Read the original recommendation from persisted evidence, never from client text.
  let original = null;
  if (payload.override === true) {
    const row = db.prepare("SELECT result_json FROM ai_investigations WHERE case_id = ?").get(caseId);
    original = row ? JSON.parse(row.result_json) : null;
    if (!original?.ai_report?.recommended_next_step ||
        JSON.stringify(original) !== payload.expected_report) {
      const error = new Error("The saved investigation changed or is missing. Reload the investigation before overriding it.");
      error.status = 409;
      throw error;
    }
  }

  const newStatus =
    decision === "ESCALATE"
      ? "Escalated"
      : caseRecord.status;


  const nextAction =
    decision === "ESCALATE"
      ? "Analyst follow-up"
      : "Review evidence";


  db.prepare(`
    UPDATE reconciliation_cases

    SET
      reviewer_decision = ?,
      reviewer_reason = ?,
      reviewer_actor = ?,
      status = ?,
      next_action = ?,
      updated_at = CURRENT_TIMESTAMP

    WHERE id = ?
  `).run(
    original ? `OVERRIDE_${decision}` : decision,
    reason,
    actor,
    newStatus,
    nextAction,
    caseId
  );


  addAuditEvent(
    caseId,
    actor,
    original ? "AI_RECOMMENDATION_OVERRIDDEN" : "HUMAN_REVIEW",
    original ? JSON.stringify({decision, reason, original_recommendation: original.ai_report.recommended_next_step,
      original_investigation: original, automation_held: decision === "KEEP_OPEN"}) : `${decision}: ${reason}`
  );


  return includeDetail ? getCaseById(caseId) : null;
}


/*
  =========================================================
  DELAYED SETTLEMENT RECHECK
  =========================================================
*/

export function recheckCase(
  caseId, includeDetail = true, visible, batchContext
) {
  const caseRecord =
    db.prepare(`
      SELECT *
      FROM reconciliation_cases
      WHERE id = ?
    `).get(
      caseId
    );


  if (!caseRecord) {
    const error =
      new Error(
        "Case not found"
      );

    error.status = 404;

    throw error;
  }


  if (
    caseRecord.type !==
    "Delayed settlement"
  ) {
    const error =
      new Error(
        "Only delayed settlement cases can be rechecked."
      );

    error.status = 409;

    throw error;
  }


  /*
    Already completed.
  */
  if (
    [
      "Resolved",
      "Escalated"
    ].includes(
      caseRecord.status
    )
  ) {
    return includeDetail ? getCaseById(caseId) : null;
  }


  if (caseRecord.reviewer_decision === "OVERRIDE_KEEP_OPEN") {
    return includeDetail ? getCaseById(caseId) : null;
  }

  const ledger =
    getLedger(
      caseRecord.ledger_id
    );


  const candidates =
    getEligibleSettlements(ledger, visible);


  addAuditEvent(
    caseId,
    "ROOTSHIFT_RECHECK",
    "RECHECK_STARTED",
    `Delayed settlement recheck performed at ${getCurrentTime()}.`
  );


  /*
    ========================================================
    SETTLEMENT ARRIVED
    ========================================================
  */

  if (
    candidates.length === 1
  ) {
    /*
      Self-healing: the settlement has arrived. If every
      control passes (executionDecision = MATCH), link,
      verify and close the case automatically. Otherwise
      leave it open for a person.
    */
    const decision = executionDecision(ledger, batchContext && {...batchContext, links:executionLinks()});
    if (decision.action !== "MATCH") return includeDetail ? getCaseById(caseId) : null;
    return resolveCase(
      caseId,
      {
        actor:
          "ROOTSHIFT_RECHECK"
      },
      includeDetail,
      batchContext
    );
  }


  /*
    ========================================================
    AMBIGUOUS RECHECK
    ========================================================
  */

  if (
    candidates.length > 1
  ) {
    db.prepare(`
      UPDATE reconciliation_cases

      SET
        status = 'Escalated',
        next_action = 'Analyst follow-up',
        updated_at = CURRENT_TIMESTAMP

      WHERE id = ?
    `).run(
      caseId
    );


    addAuditEvent(
      caseId,
      "SYSTEM",
      "AMBIGUOUS_RECHECK",
      "Multiple eligible settlement records were found during recheck."
    );


    return includeDetail ? getCaseById(caseId) : null;
  }


  /*
    ========================================================
    STILL NO SETTLEMENT
    ========================================================
  */

  const processingLog =
    db.prepare(`
      SELECT *
      FROM processing_logs

      WHERE ledger_reference = ?

      ORDER BY id DESC
      LIMIT 1
    `).get(
      ledger.reference
    );


  const currentTime =
    getCurrentTime();


  const deadline =
    normaliseClockTime(
      processingLog?.deadline
    );


  /*
    Deadline reached.
  */
  if (
    processingLog?.deadline &&
    currentTime >= deadline
  ) {
    db.prepare(`
      UPDATE reconciliation_cases

      SET
        status = 'Escalated',
        next_action = 'Analyst follow-up',
        updated_at = CURRENT_TIMESTAMP

      WHERE id = ?
    `).run(
      caseId
    );


    addAuditEvent(
      caseId,
      "SYSTEM",
      "DEADLINE_EXCEEDED",
      `Settlement was still missing at the ${deadline} deadline.`
    );
  }

  /*
    Still waiting.
  */
  else {
    db.prepare(`
      UPDATE reconciliation_cases

      SET
        status = 'Pending',
        next_action = 'Wait for settlement',
        updated_at = CURRENT_TIMESTAMP

      WHERE id = ?
    `).run(
      caseId
    );


    addAuditEvent(
      caseId,
      "SYSTEM",
      "STILL_PENDING",
      "Settlement is still unavailable; case remains pending."
    );
  }


  return includeDetail ? getCaseById(caseId) : null;
}


/*
  =========================================================
  ADVANCE SIMULATION
  =========================================================
*/

export function advanceSimulation(
  requestedTime
) {
  const current =
    getCurrentTime();


  let target =
    requestedTime
      ? normaliseClockTime(
          requestedTime
        )
      : null;


  /*
    Default advancement:

    09:00 -> 09:15
    09:15 -> 10:00
  */
  if (!target) {
    if (
      current === "09:00"
    ) {
      target =
        "09:15";
    }

    else if (
      current === "09:15"
    ) {
      target =
        "10:00";
    }

    else {
      target =
        "10:00";
    }
  }


  if (
    !ALLOWED_SIMULATION_TIMES
      .includes(
        target
      )
  ) {
    const error =
      new Error(
        "Simulation time must be 09:00, 09:15 or 10:00."
      );

    error.status = 400;

    throw error;
  }


  const currentIndex =
    ALLOWED_SIMULATION_TIMES
      .indexOf(
        current
      );


  const targetIndex =
    ALLOWED_SIMULATION_TIMES
      .indexOf(
        target
      );


  /*
    Prevent backwards movement.
  */
  if (
    currentIndex !== -1 &&
    targetIndex < currentIndex
  ) {
    const error =
      new Error(
        "Simulation time cannot move backwards."
      );

    error.status = 400;

    throw error;
  }


  db.transaction(() => {
    db.prepare(`
      UPDATE simulation_state
      SET "current_time" = ?
      WHERE id = 1
    `).run(
      target
    );


    // Clock checkpoints only change evidence for delayed settlements.
    // Keep saved work for other cases, including the analyst's desk answer.
    if (current !== target) {
      db.exec(`
        DELETE FROM ai_investigations
        WHERE case_id IN (SELECT id FROM reconciliation_cases WHERE type = 'Delayed settlement');
        DELETE FROM ai_summaries;
      `);
    }

    /*
      Recheck all pending delayed cases.
    */
    const pendingCases =
      db.prepare(`
        SELECT id

        FROM reconciliation_cases

        WHERE type =
          'Delayed settlement'

          AND status =
          'Pending'

        ORDER BY id
      `).all();


    if (pendingCases.length) {
      const visible = getVisibleSettlements(), context = executionContext();
      for (const {id} of pendingCases) recheckCase(id, false, visible, context);
    }

  })();

  return {
    previous_time:
      current,

    current_time:
      getCurrentTime(),

    cases:
      getCases()
  };
}


/*
  =========================================================
  METRICS
  =========================================================
*/

export function getMetrics() {
  const totalLedger =
    db.prepare(`
      SELECT COUNT(*) AS count
      FROM ledger_transactions
    `).get().count;


  const totalCases =
    db.prepare(`
      SELECT COUNT(*) AS count
      FROM reconciliation_cases
    `).get().count;


  const newCases =
    db.prepare(`
      SELECT COUNT(*) AS count
      FROM reconciliation_cases
      WHERE status = 'New'
    `).get().count;


  const pendingCases =
    db.prepare(`
      SELECT COUNT(*) AS count
      FROM reconciliation_cases
      WHERE status = 'Pending'
    `).get().count;


  const resolvedCases =
    db.prepare(`
      SELECT COUNT(*) AS count
      FROM reconciliation_cases
      WHERE status = 'Resolved'
    `).get().count;


  const escalatedCases =
    db.prepare(`
      SELECT COUNT(*) AS count
      FROM reconciliation_cases
      WHERE status = 'Escalated'
    `).get().count;


  /*
    Exact matches do not have a case ID.
  */
  const exactLinks =
    db.prepare(`
      SELECT COUNT(*) AS count
      FROM reconciliation_links
      WHERE case_id IS NULL
    `).get().count;


  /*
    Exception cases automatically resolved.
  */
  const automaticCaseLinks =
    db.prepare(`
      SELECT COUNT(*) AS count
      FROM reconciliation_links
      WHERE case_id IS NOT NULL
    `).get().count;


  /*
    Successful verification events.
  */
  const verificationEvents =
    db.prepare(`
      SELECT COUNT(*) AS count

      FROM audit_events

      WHERE event_type =
        'VERIFICATION_PASSED'
    `).get().count;


  const verificationPercentage =
    automaticCaseLinks === 0
      ? 0
      : Number(
          (
            (
              verificationEvents /
              automaticCaseLinks
            ) *
            100
          ).toFixed(2)
        );


  return {
    simulation_time:
      getCurrentTime(),

    total_ledger_transactions:
      totalLedger,

    exceptions_detected:
      totalCases,

    exact_matches_reconciled:
      exactLinks,

    automatically_resolved_exceptions:
      automaticCaseLinks,

    case_status_counts: {
      new:
        newCases,

      pending:
        pendingCases,

      resolved:
        resolvedCases,

      escalated:
        escalatedCases
    },

    verified_auto_resolution_accuracy: {
      numerator:
        verificationEvents,

      denominator:
        automaticCaseLinks,

      percentage:
        verificationPercentage
    }
  };
}
