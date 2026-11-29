// Matching core shared by every validation module.
// A rule only changes how references are compared; the controls in rules.json always apply.

export const BASELINE_RULE = { id: 'EXACT-V1', reference_transform: 'NONE' };

// Deliberately too broad: strips the prefix from every source and version.
// Used to show the counterexample engine rejecting an unsafe fix.
export const BROAD_PREFIX_RULE = {
  id: 'PREFIX-ANY',
  reference_transform: 'REMOVE_ONE_LEADING_LITERAL_PREFIX',
  prefix: 'OCBC-',
};

export function ruleApplies(rule, settlement) {
  if (rule.reference_transform === 'NONE') return false;
  if (rule.source_system && settlement.source_system !== rule.source_system) return false;
  if (rule.format_version && settlement.format_version !== rule.format_version) return false;
  return settlement.reference.startsWith(rule.prefix);
}

// Comparison key only; the stored reference is never modified.
export function comparisonReference(settlement, rule) {
  return ruleApplies(rule, settlement) ? settlement.reference.slice(rule.prefix.length) : settlement.reference;
}

export function isEligible(ledger, settlement, rule, controls) {
  if (controls.require_expected_source && settlement.source_system !== ledger.expected_settlement_system) return false;
  if (comparisonReference(settlement, rule) !== ledger.reference) return false;
  return controls.equal_fields.every(f => settlement[f] === ledger[f]);
}

export function candidatesFor(ledger, settlements, rule, controls) {
  return settlements.filter(s => isEligible(ledger, s, rule, controls));
}

// Decide what may happen to one ledger record.
// links: { ledger_id: settlement_id }. Returns { action, settlement_id?, reason }.
export function decideLink(ledger, ledgers, settlements, links, rule, controls) {
  const found = candidatesFor(ledger, settlements, rule, controls);
  const linkedTo = links[ledger.ledger_id];
  if (linkedTo) {
    return found.some(s => s.settlement_id === linkedTo)
      ? { action: 'NO_OP', settlement_id: linkedTo, reason: 'Already linked to this settlement' }
      : { action: 'BLOCK', reason: 'Ledger already linked to a different settlement' };
  }
  if (found.length === 0) return { action: 'BLOCK', reason: 'No eligible settlement candidate' };
  if (controls.require_unique_candidate && found.length > 1) {
    return { action: 'BLOCK', reason: `${found.length} eligible settlement candidates` };
  }
  const s = found[0];
  if (controls.require_unlinked_records && Object.values(links).includes(s.settlement_id)) {
    return { action: 'BLOCK', reason: 'Settlement already linked to another ledger' };
  }
  if (controls.require_unique_ledger_candidate) {
    const ledgerMatches = ledgers.filter(l => isEligible(l, s, rule, controls)).length;
    if (ledgerMatches !== 1) return { action: 'BLOCK', reason: `${ledgerMatches} ledger records match this settlement` };
  }
  return { action: 'MATCH', settlement_id: s.settlement_id, reason: 'All controls passed' };
}

// Why a ledger could not be matched, for exception reporting.
export function classifyException(ledger, settlements, rule, controls) {
  const found = candidatesFor(ledger, settlements, rule, controls);
  if (found.length > 1) return 'AMBIGUOUS';
  const sameRef = settlements.filter(s => comparisonReference(s, rule) === ledger.reference);
  if (sameRef.length) return 'FIELD_MISMATCH';
  return 'NO_SETTLEMENT';
}
