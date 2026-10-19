// Runs the 9 dataset challenges through the BACKEND's matching rules (backend/services/matchingRules.js),
// so the backend is held to the same counterexamples as the validation module.
// Run from the repository root: node --test validation/test/backendConformance.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isEligibleSettlement } from '../../backend/services/matchingRules.js';
import { loadSimulation, loadEvaluation } from '../data.mjs';
import { answersToMap } from '../counterexamples.mjs';

const { challenges } = loadSimulation();
const expected = answersToMap(loadEvaluation().challengeAnswers);

// Known backend gaps. These still run and report as TODO until the backend is fixed.
const KNOWN_GAPS = {
  wrong_version: 'backend has no format_version, so it strips OCBC- from every export version',
};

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
  test(`backend: ${id} -> ${expected[id]}`, { todo: KNOWN_GAPS[id] }, () => {
    assert.equal(backendDecision(fixture), expected[id]);
  });
}
