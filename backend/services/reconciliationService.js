import db from "../database.js";

/*
  Fields that must match before we allow
  an automatic reconciliation.
*/
const matchingFields = [
  "amount_minor",
  "currency",
  "account_id",
  "transaction_date",
  "direction"
];

/*
  Clean the reference before comparison.
*/
function cleanReference(reference) {
  return String(reference ?? "")
    .trim()
    .toUpperCase();
}

/*
  Approved Round 1 prefix normalisation.

  Example:
  OCBC-TRX-1001
  becomes
  TRX-1001
*/
export function normaliseReference(reference) {
  let value = cleanReference(reference);

  if (value.startsWith("OCBC-")) {
    value = value.substring(5);
  }

  return value;
}

/*
  Check whether all important transaction
  fields match.
*/
function requiredFieldsMatch(ledger, settlement) {
  return matchingFields.every(
    field => ledger[field] === settlement[field]
  );
}

/*
  Create a unique case ID.
*/
function generateCaseId() {
  const result = db.prepare(`
    SELECT COUNT(*) AS total
    FROM reconciliation_cases
  `).get();

  const nextNumber = result.total + 1;

  return `CASE-${String(nextNumber).padStart(4, "0")}`;
}

/*
  Create a reconciliation exception case.
*/
function createCase(ledger) {
  const existing = db.prepare(`
    SELECT *
    FROM reconciliation_cases
    WHERE ledger_id = ?
  `).get(ledger.id);

  if (existing) {
    return existing;
  }

  const caseId = generateCaseId();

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
    "Prefix mismatch",
    "New",
    "NORMALISE_APPROVED_PREFIX",
    "Review proposed fix"
  );

  return db.prepare(`
    SELECT *
    FROM reconciliation_cases
    WHERE id = ?
  `).get(caseId);
}

/*
  Link a ledger record to a settlement record.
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
  ==========================================
  RUN RECONCILIATION

  Round 1:
  1. Exact matching
  2. Prefix mismatch detection
  ==========================================
*/
export function runReconciliation() {
  const ledgers = db.prepare(`
    SELECT *
    FROM ledger_transactions
  `).all();

  const settlements = db.prepare(`
    SELECT *
    FROM settlement_transactions
  `).all();

  for (const ledger of ledgers) {

    /*
      Do not process an already-linked ledger.
    */
    const existingLink = db.prepare(`
      SELECT *
      FROM reconciliation_links
      WHERE ledger_id = ?
    `).get(ledger.id);

    if (existingLink) {
      continue;
    }

    /*
      Only compare settlements from the
      expected settlement system.
    */
    const correctSystemSettlements =
      settlements.filter(
        settlement =>
          settlement.source_system ===
          ledger.expected_settlement_system
      );

    /*
      ======================================
      STEP 1: EXACT MATCH
      ======================================
    */

    const exactMatches =
      correctSystemSettlements.filter(
        settlement =>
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

    /*
      Automatic exact reconciliation is
      only allowed when exactly ONE match
      exists.
    */
    if (exactMatches.length === 1) {
      createLink(
        ledger.id,
        exactMatches[0].id
      );

      continue;
    }

    /*
      ======================================
      STEP 2: PREFIX MISMATCH
      ======================================
    */

    const prefixCandidates =
      correctSystemSettlements.filter(
        settlement =>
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

    /*
      If exactly one candidate matches
      after approved prefix normalisation,
      create an exception case.

      We do NOT automatically resolve it yet.
    */
    if (prefixCandidates.length === 1) {
      createCase(ledger);
    }
  }
}

/*
  Return all exception cases.
*/
export function getCases() {
  const rows = db.prepare(`
    SELECT
      c.id,
      c.type,
      c.status,
      c.proposed_action,
      c.next_action,

      l.reference,
      l.amount_minor,
      l.currency

    FROM reconciliation_cases c

    JOIN ledger_transactions l
      ON l.id = c.ledger_id

    ORDER BY c.id
  `).all();

  return rows.map(row => ({
    case_id: row.id,
    type: row.type,
    status: row.status,
    ledger_reference: row.reference,
    amount_minor: row.amount_minor,
    currency: row.currency,
    proposed_action: row.proposed_action,
    next_action: row.next_action
  }));
}

/*
  Return one case with evidence.
*/
export function getCaseById(caseId) {
  const caseRecord = db.prepare(`
    SELECT *
    FROM reconciliation_cases
    WHERE id = ?
  `).get(caseId);

  if (!caseRecord) {
    return null;
  }

  const ledger = db.prepare(`
    SELECT *
    FROM ledger_transactions
    WHERE id = ?
  `).get(caseRecord.ledger_id);

  const settlements = db.prepare(`
    SELECT *
    FROM settlement_transactions
    WHERE source_system = ?
  `).all(
    ledger.expected_settlement_system
  );

  const relatedSettlements =
    settlements.filter(
      settlement =>
        normaliseReference(
          settlement.reference
        ) ===
        normaliseReference(
          ledger.reference
        )
    );

  const eligibleSettlements =
    relatedSettlements.filter(
      settlement =>
        requiredFieldsMatch(
          ledger,
          settlement
        )
    );

  return {
    case_id: caseRecord.id,
    type: caseRecord.type,
    status: caseRecord.status,

    ledger,

    related_settlements:
      relatedSettlements,

    proposed_action:
      caseRecord.proposed_action,

    next_action:
      caseRecord.next_action,

    resolution:
      caseRecord.resolution,

    controls: {
      settlement_record_received:
        relatedSettlements.length > 0,

      required_fields_match:
        eligibleSettlements.length > 0,

      unique_match:
        eligibleSettlements.length === 1,

      reference_can_be_normalised:
        relatedSettlements.some(
          settlement =>
            normaliseReference(
              settlement.reference
            ) ===
            normaliseReference(
              ledger.reference
            )
        ),

      original_amount_preserved:
        true
    }
  };
}

/*
  Resolve a prefix mismatch case.

  IMPORTANT:
  The backend performs all checks again.
*/
export function resolveCase(
  caseId,
  {
    actor = "ROOTSHIFT",
    rule_approved = false
  } = {}
) {
  const caseRecord = db.prepare(`
    SELECT *
    FROM reconciliation_cases
    WHERE id = ?
  `).get(caseId);

  if (!caseRecord) {
    const error =
      new Error("Case not found");

    error.status = 404;

    throw error;
  }

  /*
    Prevent duplicate execution.
  */
  if (caseRecord.status === "Resolved") {
    return getCaseById(caseId);
  }

  /*
    Round 1 placeholder for Person 4's
    future approval/versioning service.
  */
  if (!rule_approved) {
    const error = new Error(
      "Approved prefix normalisation rule is required."
    );

    error.status = 409;

    throw error;
  }

  const ledger = db.prepare(`
    SELECT *
    FROM ledger_transactions
    WHERE id = ?
  `).get(caseRecord.ledger_id);

  const settlements = db.prepare(`
    SELECT *
    FROM settlement_transactions
    WHERE source_system = ?
  `).all(
    ledger.expected_settlement_system
  );

  /*
    Find eligible candidates again.

    Never trust the frontend or AI result.
  */
  const candidates =
    settlements.filter(
      settlement =>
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

  /*
    SAFETY CHECK:
    exactly one match is required.
  */
  if (candidates.length === 0) {
    const error = new Error(
      "No eligible settlement match found."
    );

    error.status = 409;

    throw error;
  }

  if (candidates.length > 1) {
    const error = new Error(
      "Multiple eligible settlements found. Automatic resolution is blocked."
    );

    error.status = 409;

    throw error;
  }

  const settlement =
    candidates[0];

  /*
    SAFETY CHECK:
    settlement must not already be used.
  */
  const settlementAlreadyLinked =
    db.prepare(`
      SELECT *
      FROM reconciliation_links
      WHERE settlement_id = ?
    `).get(settlement.id);

  if (settlementAlreadyLinked) {
    const error = new Error(
      "Settlement record is already linked."
    );

    error.status = 409;

    throw error;
  }

  /*
    IMPORTANT:
    We DO NOT modify:
    - ledger amount
    - settlement amount
    - references
    - original transaction data

    We only create a reconciliation link.
  */

  const transaction =
    db.transaction(() => {

      createLink(
        ledger.id,
        settlement.id,
        caseId
      );

      db.prepare(`
        UPDATE reconciliation_cases
        SET
          status = 'Resolved',
          resolution = 'AUTO_LINKED',
          next_action = 'View receipt'
        WHERE id = ?
      `).run(caseId);
    });

  transaction();

  /*
    Verification step:
    confirm the reconciliation link exists.
  */
  const verifiedLink = db.prepare(`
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
    const error = new Error(
      "Verification failed."
    );

    error.status = 500;

    throw error;
  }

  return getCaseById(caseId);
}