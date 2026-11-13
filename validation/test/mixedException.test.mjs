// Yun Fei: multi-issue exception validation (one case, two specialist findings).
// Tests use the dataset and executable matching logic rather than hard-coded AI output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAll } from '../data.mjs';
import { BASELINE_RULE, candidatesFor } from '../matching.mjs';
import { replay } from '../replay.mjs';

const data = loadAll();
const scopedRule = data.rules.candidate_rule;
const mixedTruth = data.answerKey.filter(a => a.scenario === 'mixed_reference_amount');

test('the dataset still contains exactly 200 ledger transactions', () => {
  assert.equal(data.ledger.length, 200);
  assert.equal(data.answerKey.length, 200);
  assert.equal(data.summary.ledger_records, 200);
  assert.equal(data.summary.scenarios.mixed_reference_amount, 1);
});

test('exactly one formerly clean transaction is now a mixed exception', () => {
  assert.equal(mixedTruth.length, 1);
  assert.equal(mixedTruth[0].ledger_id, 'L0120');
  assert.equal(mixedTruth[0].expected_match_id, null);
  assert.deepEqual(mixedTruth[0].expected_specialists, ['reference', 'amount']);
  assert.equal(mixedTruth[0].expected_risk_level, 'high');
  assert.equal(mixedTruth[0].initial_expected_action, 'ESCALATE_MIXED');
  assert.equal(mixedTruth[0].after_rule_expected_action, 'ESCALATE_MIXED');
  assert.equal(mixedTruth[0].after_replay_expected_action, 'ESCALATE_MIXED');
});

test('mixed case has one settlement with both prefix and amount differences', () => {
  const target = mixedTruth[0];
  const ledger = data.ledger.find(l => l.ledger_id === target.ledger_id);
  const settlement = data.settlements.find(s => s.settlement_id === target.candidate_settlement_ids[0]);
  assert.ok(ledger && settlement, 'both source records must exist');
  assert.equal(settlement.reference, `OCBC-${ledger.reference}`);
  assert.equal(settlement.amount_minor - ledger.amount_minor, 5000);
  assert.equal(settlement.currency, ledger.currency);
  assert.equal(settlement.account_token, ledger.account_token);
  assert.equal(settlement.business_date, ledger.business_date);
  assert.equal(settlement.direction, ledger.direction);
  assert.equal(ledger.expected_settlement_system, 'SETTLEMENT_B');
  assert.equal(settlement.source_system, 'SETTLEMENT_B');
  assert.equal(settlement.format_version, '2');
});

test('correcting the prefix alone NEVER makes the amount discrepancy eligible', () => {
  const target = mixedTruth[0];
  const ledger = data.ledger.find(l => l.ledger_id === target.ledger_id);
  assert.equal(candidatesFor(ledger, data.settlements, BASELINE_RULE, data.rules.controls).length, 0);
  assert.equal(candidatesFor(ledger, data.settlements, scopedRule, data.rules.controls).length, 0);
});

test('the mixed case remains unresolved before and after rule approval and arrivals', () => {
  const ledgerId = mixedTruth[0].ledger_id;
  const snapshot = {ledger: data.ledger, settlements: data.settlements, logs: data.logs,
    controls: data.rules.controls, clock: data.rules.snapshot_at};
  const later = {...snapshot, settlements: [...data.settlements, ...data.arrivals.map(a => a.record)],
    clock: '2026-10-19T10:00:00+08:00'};
  for (const [rule, state] of [[BASELINE_RULE, snapshot], [scopedRule, snapshot], [scopedRule, later]]) {
    const result = replay(rule, state);
    const outcome = result.outcomes.find(o => o.ledger_id === ledgerId);
    assert.ok(outcome);
    assert.notEqual(outcome.outcome, 'MATCH');
    assert.equal(result.links[ledgerId], undefined);
  }
});

test('scenario counts remain consistent with one added mixed exception', () => {
  assert.deepEqual(data.summary.scenarios, {
    exact_match: 119,
    mixed_reference_amount: 1,
    prefix_mismatch: 40,
    delayed_settlement: 20,
    amount_mismatch: 15,
    ambiguous_match: 5,
  });
  assert.equal(data.summary.initial_exact_matches, 119);
  assert.equal(data.summary.matches_after_approved_prefix_rule, 159);
  assert.equal(data.summary.matches_after_all_arrivals, 175);
  assert.equal(data.summary.final_unresolved, 25);
});
