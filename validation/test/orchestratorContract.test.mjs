// Yun Fei — test the proposed Orchestrator Desk JSON contract independently.
// These are contract/fixture tests, NOT a claim that Peiling's endpoint exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateOrchestratorRun, assertOrchestratorRun } from '../orchestratorContract.mjs';

const mixedCase = () => ({
  case_id: 'CASE-MIXED',
  ledger_id: 'L0120',
  risk: { level: 'high', reason: 'Amount differs even after reference formatting is explained' },
  handoffs: [
    { from: 'orchestrator', to: 'reference', message: 'Investigate prefixed reference' },
    { from: 'reference', to: 'orchestrator', message: 'Prefix found; amount still conflicts', status: 'needs_other', next_specialist: 'amount' },
    { from: 'orchestrator', to: 'amount', message: 'Investigate remaining amount discrepancy' },
    { from: 'amount', to: 'orchestrator', message: 'USD 50.00 discrepancy unresolved', status: 'done' },
  ],
  trace: [
    { agent: 'reference', step: 'look_up_records', saw: 'OCBC- prefix on SETTLEMENT_B v2' },
    { agent: 'amount', step: 'read_fee_schedule', saw: 'No verified fee explanation' },
  ],
  outcome: 'needs_person',
  decision_draft: null,
});
const validRun = () => ({
  summary: { total: 200, matched: 119, known_fix: 0, waiting: 20, needs_person: 61 },
  // Representative cases only: the live endpoint may list all 81 exceptions.
  cases: [mixedCase(), {
    case_id: 'CASE-REFERENCE', ledger_id: 'L0121',
    risk: { level: 'medium', reason: 'New prefix rule requires approval' },
    handoffs: [
      { from: 'orchestrator', to: 'reference', message: 'Reference mismatch' },
      { from: 'reference', to: 'orchestrator', message: 'Prepare scoped proposal', status: 'done' },
    ],
    trace: [{ agent: 'reference', step: 'read_export_logs', saw: 'Format v2 changed' }],
    outcome: 'needs_person', decision_draft: null,
  }],
});
const check = (run, opts = { mixedLedgerId: 'L0120' }) => validateOrchestratorRun(run, opts);
const mustReject = (run, hint, opts) => {
  const result = check(run, opts);
  assert.equal(result.ok, false, 'bad response should be rejected');
  assert.match(result.errors.join('\n'), hint);
};

test('valid illustrative two-specialist contract passes', () => {
  assert.equal(check(validRun()).ok, true);
  assert.doesNotThrow(() => assertOrchestratorRun(validRun(), { mixedLedgerId: 'L0120' }));
});
test('non-JSON-object payload fails clearly', () => mustReject([], /response/));
test('all four summary buckets must sum to exactly 200', () => {
  const run = validRun(); run.summary.needs_person = 60;
  mustReject(run, /outcome buckets total/);
});
test('missing or negative summary count is rejected', () => {
  const run = validRun(); run.summary.waiting = -1;
  mustReject(run, /summary\.waiting/);
});
test('summary total must remain 200', () => {
  const run = validRun(); run.summary.total = 201;
  mustReject(run, /summary\.total/);
});
test('duplicate case IDs are rejected', () => {
  const run = validRun(); run.cases[1].case_id = run.cases[0].case_id;
  mustReject(run, /duplicate case ID/);
});
test('two case entries cannot represent the same ledger payment', () => {
  const run = validRun(); run.cases[1].ledger_id = 'L0120';
  mustReject(run, /one ledger transaction must not appear as two cases/);
});
test('each case needs a valid risk level and explanation', () => {
  const run = validRun(); run.cases[1].risk = { level: 'critical', reason: '' };
  mustReject(run, /risk\.level/);
  mustReject(run, /risk\.reason/);
});
test('unrecognised outcome is rejected', () => {
  const run = validRun(); run.cases[1].outcome = 'resolved_by_ai';
  mustReject(run, /invalid case outcome/);
});
test('high-risk mixed case cannot be automatically matched', () => {
  const run = validRun(); run.cases[0].outcome = 'matched';
  mustReject(run, /high-risk case needs an auditable human decision/);
});
test('mixed case must visit BOTH reference and amount specialists', () => {
  const run = validRun();
  run.cases[0].handoffs = run.cases[0].handoffs.slice(0, 2);
  mustReject(run, /must visit reference and amount/);
});
test('agent may not call a third specialist', () => {
  const run = validRun(); run.cases[0].handoffs.push(
    { from: 'orchestrator', to: 'late_payment', message: 'Third delegation' },
    { from: 'late_payment', to: 'orchestrator', message: 'Investigated', status: 'done' },
  );
  mustReject(run, /more than two specialists/);
});
test('specialists must report via orchestrator (no direct handoff)', () => {
  const run = validRun(); run.cases[0].handoffs[1].to = 'amount';
  mustReject(run, /invalid hand-off direction/);
});
test('orchestrator must wait for specialist result before next call', () => {
  const run = validRun(); run.cases[0].handoffs.splice(1, 1);
  mustReject(run, /must report back before another/);
});
test('specialist return requires allowed handoff status', () => {
  const run = validRun(); run.cases[0].handoffs[1].status = 'approved';
  mustReject(run, /return must be done, not_mine or needs_other/);
});
test('agent traces must be read-only', () => {
  const run = validRun(); run.cases[0].trace[0].step = 'apply_fix';
  mustReject(run, /agent trace must be read-only/);
});
test('reading approved rules is permitted', () => {
  const run = validRun(); run.cases[0].trace[0].step = 'read_approved_rule';
  assert.equal(check(run).ok, true);
});
test('each tool trace must include a result', () => {
  const run = validRun(); run.cases[0].trace[0].saw = '';
  mustReject(run, /expected a short evidence result/);
});
test('missing mixed case is rejected when required for final integration', () => {
  const run = validRun(); run.cases.shift();
  mustReject(run, /expected exactly one L0120 mixed exception/);
});
test('optional full exception count checks 81 cases', () => {
  const run = validRun();
  const result = check(run, { mixedLedgerId: 'L0120', expectedCaseCount: 81 });
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /expected 81 case entries, got 2/);
});
test('the model cannot set decision draft to a free-form string', () => {
  const run = validRun(); run.cases[0].decision_draft = 'approve now';
  mustReject(run, /structured object/);
});
