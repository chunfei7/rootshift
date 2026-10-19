// Runs the 9 dataset challenges through the BACKEND's matching rules (backend/services/matchingRules.js),
// so the backend is held to the same counterexamples as the validation module.
// Run from the repository root: node --test validation/test/backendConformance.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isEligibleSettlement } from '../../backend/services/matchingRules.js';
import { loadSimulation, loadEvaluation } from '../data.mjs';
import { answersToMap } from '../counterexamples.mjs';

const { challenges } = loadSimulation();
const expected = answersToMap(loadEvaluation().challengeAnswers);

// Dataset fields -> backend column names.
const toBackend = r => ({
  ...r,
  account_id: r.account_token,
  transaction_date: r.business_date,
});

// Mirrors the order of checks in resolveCase(): eligibility, one candidate, no existing links.
// An existing link to the same settlement counts as NO_OP (resolveCase returns a resolved case unchanged).
export function backendDecision(fixture) {
  const ledger = toBackend(fixture.ledger[0]);
  const settlements = fixture.settlements.map(toBackend);
  const links = fixture.existing_links ?? [];
  const candidates = settlements.filter(s => isEligibleSettlement(ledger, s));
  const ledgerLink = links.find(l => l.ledger_id === ledger.ledger_id);
  if (ledgerLink) return candidates.some(s => s.settlement_id === ledgerLink.settlement_id) ? 'NO_OP' : 'BLOCK';
  if (candidates.length !== 1) return 'BLOCK';
  if (links.some(l => l.settlement_id === candidates[0].settlement_id)) return 'BLOCK';
  return 'MATCH';
}

test('there are 9 challenges to check', () => {
  assert.equal(challenges.length, 9);
});

for (const fixture of challenges) {
  const id = fixture.challenge_id;
  test(`backend: ${id} -> ${expected[id]}`, () => {
    assert.equal(backendDecision(fixture), expected[id]);
  });
}

// Case-sensitive matching, from the generated counterexamples.
const valid = challenges.find(c => c.challenge_id === 'valid_scoped_prefix');
const withSettlementRef = reference => ({ ...valid, settlements: [{ ...valid.settlements[0], reference }] });
const withLedgerRef = reference => ({ ...valid, ledger: [{ ...valid.ledger[0], reference }] });

test('backend: lowercase ocbc- prefix is not stripped', () => {
  assert.equal(backendDecision(withSettlementRef('ocbc-' + valid.ledger[0].reference)), 'BLOCK');
});

test('backend: references differing only by case do not match', () => {
  assert.equal(backendDecision(withLedgerRef(valid.ledger[0].reference.toLowerCase())), 'BLOCK');
});

test('backend: surrounding whitespace is ignored', () => {
  assert.equal(backendDecision(withSettlementRef(` ${valid.settlements[0].reference} `)), 'MATCH');
});

// Guard: the tests above only prove anything if the backend really runs matchingRules.js.
// reconciliationService.js opens the database on import, so check its source instead.
const servicePath = new URL('../../backend/services/reconciliationService.js', import.meta.url);
const service = readFileSync(servicePath, 'utf8');

test('guard: backend imports the shared matching rules', () => {
  assert.match(service, /from\s+["']\.\/matchingRules\.js["']/);
});

test('guard: backend does not define its own reference or eligibility rules', () => {
  for (const name of ['cleanReference', 'normaliseReference', 'settlementComparisonReference', 'isEligibleSettlement', 'fieldsMatch', 'requiredFieldsMatch']) {
    assert.doesNotMatch(service, new RegExp(String.raw`function\s+${name}\s*\(`), `reconciliationService.js redefines ${name}(); move it back into matchingRules.js`);
  }
  assert.doesNotMatch(service, /startsWith\(\s*["']OCBC-["']\s*\)/, 'reconciliationService.js strips OCBC- itself; use settlementComparisonReference()');
});

test('guard: getEligibleSettlements uses isEligibleSettlement', () => {
  const body = service.match(/function\s+getEligibleSettlements\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(body, 'getEligibleSettlements() not found in reconciliationService.js');
  assert.match(body[1], /isEligibleSettlement\s*\(/);
});
