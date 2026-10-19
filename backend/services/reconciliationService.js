import db from "../database.js";

/*
  =========================================================
  ROOTSHIFT RECONCILIATION SERVICE
  =========================================================
*/

const ALL_MATCH_FIELDS = [
  "amount_minor",
  "currency",
  "account_id",
  "transaction_date",
  "direction"
];

const NON_AMOUNT_FIELDS = [
  "currency",
  "account_id",
  "transaction_date",
  "direction"
];

const ALLOWED_SIMULATION_TIMES = [
  "09:00",
  "09:15",
  "10:00"
];


/*
  =========================================================
  REFERENCE HELPERS
  =========================================================

  IMPORTANT:
  Reference matching is intentionally CASE-SENSITIVE.

  Therefore:

  OCBC-PFX-0001  !=  ocbc-PFX-0001
  PFX-0001       !=  pfx-0001

  This keeps backend behaviour aligned with the
  validation controls.
  =========================================================
*/

function cleanReference(reference) {
  return String(reference ?? "")
    .trim();
}


/*
  Approved prefix normalisation is also case-sensitive.

  Only the literal prefix:

      OCBC-

  may be removed.

  Examples:

  OCBC-PFX-0001 -> PFX-0001
  ocbc-PFX-0001 -> unchanged
*/
export function normaliseReference(reference) {
  let value = cleanReference(reference);

  if (value.startsWith("OCBC-")) {
    value = value.substring(5);
  }

  return value.trim();
}


/*
  =========================================================
  FIELD MATCHING
  =========================================================
*/

function fieldsMatch(
  ledger,
  settlement,
  fields
) {
  return fields.every(
    (field) =>
      ledger[field] ===
      settlement[field]
  );
}


function requiredFieldsMatch(
  ledger,
  settlement
) {
  return fieldsMatch(
    ledger,
    settlement,
    ALL_MATCH_FIELDS
  );
}


function nonAmountFieldsMatch(
  ledger,
  settlement
) {
  return fieldsMatch(
    ledger,
    settlement,
    NON_AMOUNT_FIELDS
  );
}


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
  ledger
) {
  return getVisibleSettlements()
    .filter(
      (settlement) =>
        settlement.source_system ===
        ledger.expected_settlement_system
    );
}


function getRelatedSettlements(
  ledger
) {
  return getCorrectSystemSettlements(
    ledger
  ).filter(
    (settlement) =>
      normaliseReference(
        settlement.reference
      ) ===
      normaliseReference(
        ledger.reference
      )
  );
}


function getEligibleSettlements(
  ledger
) {
  return getRelatedSettlements(
    ledger
  ).filter(
    (settlement) =>
      requiredFieldsMatch(
        ledger,
        settlement
      )
  );
}


/*
  =========================================================
  RULE APPROVAL
  =========================================================
*/

function validateRuleApproval(
  caseRecord,
  payload
) {
  if (
    caseRecord.type !==
    "Prefix mismatch"
  ) {
    return true;
  }

  if (
    payload?.rule_approved === true
  ) {
    return true;
  }

  if (
    payload?.rule_approval
      ?.approved === true
  ) {
    return true;
  }

  return false;
}


/*
  =========================================================
  MAIN RECONCILIATION ENGINE
  =========================================================
*/

export function runReconciliation() {
  const ledgers =
    db.prepare(`
      SELECT *
      FROM ledger_transactions
      ORDER BY id
    `).all();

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
        ledger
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

          normaliseReference(
            settlement.reference
          ) ===
            normaliseReference(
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
      createCase(
        ledger,
        "Prefix mismatch",
        "New",
        "NORMALISE_APPROVED_PREFIX",
        "Review proposed fix"
      );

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
    }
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
        row.resolution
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
  caseId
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


  const settlements =
    getRelatedSettlements(
      ledger
    );


  const eligible =
    getEligibleSettlements(
      ledger
    );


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
            normaliseReference(
              settlement.reference
            ) ===
            normaliseReference(
              ledger.reference
            )
        ),

      original_amount_preserved:
        true,

      automatic_resolution_allowed:
        eligible.length === 1 &&
        ![
          "Amount mismatch",
          "Ambiguous match"
        ].includes(
          caseRecord.type
        )
    },

    audit_events:
      getAuditEvents(
        caseId
      ),

    simulation_time:
      getCurrentTime()
  };
}


/*
  =========================================================
  AUTOMATIC CASE RESOLUTION
  =========================================================
*/

export function resolveCase(
  caseId,
  payload = {}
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
    return getCaseById(
      caseId
    );
  }


  /*
    ========================================================
    HUMAN-ONLY CASES
    ========================================================
  */

  if (
    [
      "Amount mismatch",
      "Ambiguous match"
    ].includes(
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
      payload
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
  const candidates =
    getEligibleSettlements(
      ledger
    );


  if (
    candidates.length === 0
  ) {
    const error =
      new Error(
        "No eligible settlement record is currently available."
      );

    error.status = 409;

    throw error;
  }


  if (
    candidates.length > 1
  ) {
    const error =
      new Error(
        "Multiple eligible settlements found. Automatic resolution is blocked."
      );

    error.status = 409;

    throw error;
  }


  const settlement =
    candidates[0];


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
        `Linked ledger ${ledger.reference} to settlement ${settlement.reference}. Original transaction amounts were preserved.`
      );


      addAuditEvent(
        caseId,
        "SYSTEM",
        "VERIFICATION_PASSED",
        "Reconciliation link verified successfully."
      );
    });


  transaction();


  return getCaseById(
    caseId
  );
}


/*
  =========================================================
  HUMAN REVIEW
  =========================================================
*/

export function reviewCase(
  caseId,
  payload = {}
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
    decision,
    reason,
    actor,
    newStatus,
    nextAction,
    caseId
  );


  addAuditEvent(
    caseId,
    actor,
    "HUMAN_REVIEW",
    `${decision}: ${reason}`
  );


  return getCaseById(
    caseId
  );
}


/*
  =========================================================
  DELAYED SETTLEMENT RECHECK
  =========================================================
*/

export function recheckCase(
  caseId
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
    return getCaseById(
      caseId
    );
  }


  const ledger =
    getLedger(
      caseRecord.ledger_id
    );


  const candidates =
    getEligibleSettlements(
      ledger
    );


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
    return resolveCase(
      caseId,
      {
        actor:
          "ROOTSHIFT_RECHECK"
      }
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


    return getCaseById(
      caseId
    );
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


  return getCaseById(
    caseId
  );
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


  db.prepare(`
    UPDATE simulation_state
    SET "current_time" = ?
    WHERE id = 1
  `).run(
    target
  );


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


  for (
    const pendingCase
    of pendingCases
  ) {
    recheckCase(
      pendingCase.id
    );
  }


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