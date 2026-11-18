import { cleanReference, requiredFieldsMatch, settlementComparisonReference } from "./matchingRules.js";

// The prototype learns the literal suffix and file scope from evidence. Only
// this data-only template can become a specialist, never arbitrary code.
const SUFFIX = /^~[A-Z][A-Z0-9]{1,11}$/;
const SYSTEM = /^[A-Z][A-Z0-9_]{0,31}$/;
const VERSION = /^[0-9]{1,4}$/;
const FIELDS = ["amount_minor", "currency", "account_id", "transaction_date", "direction"];

export function novelReference(ledger, settlements, linkedIds = new Set(), ledgerReferences = new Set()) {
  const ref = cleanReference(ledger.reference);
  const system = ledger.expected_settlement_system;
  if (!ref || ref.length > 128 || ref.includes("~") || !SYSTEM.test(system) ||
      !Number.isSafeInteger(ledger.amount_minor) || !FIELDS.every(field => ledger[field] != null)) return null;

  let candidate = null;
  for (const row of settlements) {
    if (row.source_system !== system) continue;
    const recorded = cleanReference(row.reference);
    if (settlementComparisonReference(row) === ref) return null; // A known route takes precedence.
    if (!recorded.startsWith(ref)) continue;
    const suffix = recorded.slice(ref.length);
    if (!SUFFIX.test(suffix)) continue;
    if (candidate) return null; // Even a different suffix/version/amount is competing evidence.
    candidate = { row, suffix };
  }
  if (!candidate) return null;
  const { row, suffix } = candidate;
  const version = String(row.format_version);
  if (!VERSION.test(version) || !requiredFieldsMatch(ledger, row) ||
      linkedIds.has(String(row.id)) || ledgerReferences.has(cleanReference(row.reference))) return null;
  return {
    settlement: row,
    scope: { template: "LITERAL_REFERENCE_SUFFIX", source_system: system, format_version: version, suffix }
  };
}

export function sameNovelScope(left, right) {
  return left.template === right.template && left.source_system === right.source_system &&
    left.format_version === right.format_version && left.suffix === right.suffix;
}
