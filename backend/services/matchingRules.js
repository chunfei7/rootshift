/*
  =========================================================
  ROOTSHIFT MATCHING RULES
  =========================================================

  Pure matching helpers with no database access, so they
  can be tested directly (see validation/test/backendConformance.test.mjs).
*/

export const ALL_MATCH_FIELDS = [
  "amount_minor",
  "currency",
  "account_id",
  "transaction_date",
  "direction"
];

export const NON_AMOUNT_FIELDS = [
  "currency",
  "account_id",
  "transaction_date",
  "direction"
];


/*
  =========================================================
  REFERENCE HELPERS
  =========================================================
*/

export function cleanReference(reference) {
  return String(reference ?? "")
    .trim()
    .toUpperCase();
}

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

export function fieldsMatch(ledger, settlement, fields) {
  return fields.every(
    (field) =>
      ledger[field] === settlement[field]
  );
}

export function requiredFieldsMatch(ledger, settlement) {
  return fieldsMatch(
    ledger,
    settlement,
    ALL_MATCH_FIELDS
  );
}

export function nonAmountFieldsMatch(ledger, settlement) {
  return fieldsMatch(
    ledger,
    settlement,
    NON_AMOUNT_FIELDS
  );
}


/*
  =========================================================
  ELIGIBILITY
  =========================================================

  The same checks getEligibleSettlements() applies to each
  visible settlement: correct source system, matching
  normalised reference and all required fields equal.
*/

export function isEligibleSettlement(ledger, settlement) {
  return (
    settlement.source_system ===
      ledger.expected_settlement_system &&
    normaliseReference(settlement.reference) ===
      normaliseReference(ledger.reference) &&
    requiredFieldsMatch(ledger, settlement)
  );
}
