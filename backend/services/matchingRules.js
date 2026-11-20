/*
  =========================================================
  ROOTSHIFT MATCHING RULES
  =========================================================

  Pure matching helpers with no database access, so they
  can be tested directly (see validation/test/backendConformance.test.mjs).
*/

import { loadCandidateRule } from "../../validation/data.mjs";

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

/*
  Reference matching is intentionally CASE-SENSITIVE:
  OCBC-PFX-0001 != ocbc-PFX-0001 and PFX-0001 != pfx-0001.
  Only surrounding whitespace is ignored.
*/
export function cleanReference(reference) {
  return String(reference ?? "")
    .trim();
}

/*
  The prefix rule is scoped: only the source system and export
  version named in rules.json (candidate_rule) add the prefix, so
  only those records have it removed. Stripping it from every
  source or version is the unsafe broad rule that the counterexample
  engine rejects (wrong_version).

  The scope is read from rules.json, the same file the validation
  service proposes the rule from, so there is one copy of it.
*/
const candidate = loadCandidateRule();

export const PREFIX_RULE = {
  id: candidate.id,
  source_system: candidate.source_system,
  format_version: String(candidate.format_version),
  prefix: candidate.prefix
};

export function prefixRuleApplies(settlement) {
  return (
    settlement.source_system ===
      PREFIX_RULE.source_system &&
    String(settlement.format_version) ===
      PREFIX_RULE.format_version &&
    cleanReference(settlement.reference)
      .startsWith(PREFIX_RULE.prefix)
  );
}

/*
  Reference used only for comparison.
  The stored settlement reference is never changed.
*/
export function settlementComparisonReference(settlement) {
  const value = cleanReference(settlement.reference);

  return prefixRuleApplies(settlement)
    ? value.substring(PREFIX_RULE.prefix.length)
    : value;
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
  comparison reference (scoped prefix rule) and all
  required fields equal.
*/

export function isEligibleSettlement(ledger, settlement) {
  return (
    settlement.source_system ===
      ledger.expected_settlement_system &&
    settlementComparisonReference(settlement) ===
      cleanReference(ledger.reference) &&
    requiredFieldsMatch(ledger, settlement)
  );
}
