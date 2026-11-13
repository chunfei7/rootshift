// Run from the repository root: node --test validation/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAll } from '../data.mjs';
import { BASELINE_RULE, BROAD_PREFIX_RULE, comparisonReference } from '../matching.mjs';
import { validateDataset } from '../datasetValidation.mjs';
import { runChallenges, challengeRuleProposal, answersToMap, generateMutations } from '../counterexamples.mjs';
import { compareRules, replay, score } from '../replay.mjs';
import { RuleRegistry, RuleError } from '../ruleRegistry.mjs';
import { ValidationService } from '../service.mjs';
import { handle, mountValidationRoutes } from '../routes.mjs';

const d = loadAll();
const scoped = d.rules.candidate_rule;
const controls = d.rules.controls;
const expected = answersToMap(d.challengeAnswers);
const snapshot = (extra = {}) => ({ ledger: d.ledger, settlements: d.settlements, logs: d.logs, controls, clock: d.rules.snapshot_at, ...extra });

test('dataset validation passes on the real fixtures', () => {
  const v = validateDataset(d);
  assert.equal(v.pass, true, JSON.stringify(v.results.filter(r => !r.pass)));
});

test('dataset validation catches broken records', () => {
  const broken = structuredClone(d);
  broken.ledger[0].amount_minor = 12.5;
  broken.ledger[1].reference = broken.ledger[2].reference;
  broken.arrivals[0].available_at = '2026-10-19T08:00:00+08:00';
  const failed = validateDataset(broken).results.filter(r => !r.pass).map(r => r.check);
  assert.ok(failed.includes('Ledger fields complete and valid'));
  assert.ok(failed.includes('Ledger references unique'));
  assert.ok(failed.includes('Arrivals are in the future of the snapshot'));
});

test('stored references are never modified', () => {
  const s = { ...d.settlements.find(x => x.reference.startsWith('OCBC-')) };
  const before = s.reference;
  assert.equal(comparisonReference(s, scoped), before.slice(5));
  assert.equal(s.reference, before);
});

test('scoped rule passes all 9 dataset challenges', () => {
  const r = runChallenges(scoped, controls, d.challenges, expected);
  assert.equal(r.pass, true, r.failed.join(','));
  assert.equal(r.total, 9);
});

test('broad rule is rejected by the wrong_version counterexample', () => {
  const r = runChallenges(BROAD_PREFIX_RULE, controls, d.challenges, expected);
  assert.deepEqual(r.failed, ['wrong_version']);
});

test('generated mutations all block under the scoped rule', () => {
  const valid = d.challenges.find(c => c.challenge_id === 'valid_scoped_prefix');
  const r = runChallenges(scoped, controls, generateMutations(valid, scoped), {});
  assert.equal(r.pass, true, JSON.stringify(r.results.filter(x => !x.pass)));
});

test('challenge story: broad rejected, scoped recommended', () => {
  const story = challengeRuleProposal(scoped, controls, d.challenges, expected);
  assert.equal(story.steps[0].verdict, 'REJECTED');
  assert.equal(story.steps[1].verdict, 'PASS');
  assert.equal(story.recommended_rule_id, 'PREFIX-B-V2');
});

test('replay: 119 baseline, 159 with rule, no wrong matches or regressions', () => {
  const c = compareRules(BASELINE_RULE, scoped, snapshot(), d.answerKey);
  assert.equal(c.baseline.matched, 119);
  assert.equal(c.candidate.matched, 159);
  assert.equal(c.newly_matched, 40);
  assert.equal(c.candidate.score.wrong_matches, 0);
  assert.equal(c.regressions.length, 0);
  assert.equal(c.safe, true);
});

test('replay after arrivals: 175 matched, 25 unresolved, all scored correct', () => {
  const run = replay(scoped, snapshot({ settlements: [...d.settlements, ...d.arrivals.map(a => a.record)], clock: '2026-10-19T10:00:00+08:00' }));
  const s = score(run, d.answerKey, 'after_replay');
  assert.equal(s.correct_matches, 175);
  assert.equal(s.wrong_matches + s.missed_matches, 0);
  assert.equal(run.outcomes.filter(o => o.category === 'OVERDUE_SETTLEMENT').length, 4);
});

test('broad rule replay flags a wrong match when a v1 prefixed record exists', () => {
  const ledger = d.ledger.find(l => l.expected_settlement_system === 'SETTLEMENT_B' && d.answerKey.find(a => a.ledger_id === l.ledger_id).scenario === 'delayed_settlement')
    ?? d.ledger.find(l => d.answerKey.find(a => a.ledger_id === l.ledger_id).scenario === 'delayed_settlement');
  const trap = { settlement_id: 'TRAP', source_system: ledger.expected_settlement_system, format_version: '1', reference: 'OCBC-' + ledger.reference,
    amount_minor: ledger.amount_minor, currency: ledger.currency, account_token: ledger.account_token, business_date: ledger.business_date, direction: ledger.direction };
  const c = compareRules(BASELINE_RULE, BROAD_PREFIX_RULE, snapshot({ settlements: [...d.settlements, trap] }), d.answerKey);
  assert.equal(c.candidate.score.wrong_matches, 1);
  assert.equal(c.safe, false);
});

test('registry: approval requires passing tests, a reason and a different approver', () => {
  const reg = new RuleRegistry();
  reg.registerBaseline(BASELINE_RULE);
  reg.propose(scoped, 'ROOTSHIFT-AGENT');
  assert.throws(() => reg.approve('PREFIX-B-V2', { approver: 'analyst', reason: 'ok' }), RuleError);
  reg.recordTests('PREFIX-B-V2', { challenges: { pass: false, passed: 8, total: 9, failed: ['x'] }, replay: { safe: true } });
  assert.throws(() => reg.approve('PREFIX-B-V2', { approver: 'analyst', reason: 'ok' }), /pass tests/);
  reg.recordTests('PREFIX-B-V2', { challenges: { pass: true, passed: 9, total: 9 }, replay: { safe: true } });
  assert.throws(() => reg.approve('PREFIX-B-V2', { approver: 'ROOTSHIFT-AGENT', reason: 'ok' }), /different/);
  assert.throws(() => reg.approve('PREFIX-B-V2', { approver: 'analyst', reason: ' ' }), /reason/);
  assert.equal(reg.approve('PREFIX-B-V2', { approver: 'analyst', reason: 'Scoped and tested' }).status, 'APPROVED');
});

test('registry: a new approved version supersedes the old one', () => {
  const reg = new RuleRegistry();
  const pass = { challenges: { pass: true, passed: 9, total: 9 }, replay: { safe: true } };
  for (let i = 0; i < 2; i++) {
    reg.propose(scoped, 'agent');
    reg.recordTests('PREFIX-B-V2', pass);
    reg.approve('PREFIX-B-V2', { approver: 'analyst', reason: `v${i + 1}` });
  }
  assert.deepEqual(reg.list().map(v => v.status), ['SUPERSEDED', 'APPROVED']);
  assert.equal(reg.approvedRules().length, 1);
});

test('service: full flow and simulated clock', () => {
  const s = new ValidationService();
  s.propose(undefined, 'ROOTSHIFT-AGENT');
  assert.equal(s.testRule('PREFIX-B-V2').rule.status, 'TESTED_PASS');
  s.approve('PREFIX-B-V2', { approver: 'analyst', reason: 'Tested' });
  assert.equal(s.activeRule().id, 'PREFIX-B-V2');
  assert.throws(() => s.advance('2026-10-19T08:00:00+08:00'), /backwards/);
  assert.equal(s.advance('2026-10-19T09:15:00+08:00').released.length, 16);
  assert.equal(s.advance('2026-10-19T09:30:00+08:00').released.length, 0);
  assert.equal(s.currentReplay().score.correct_matches, 175);
});

test('service: injections behave as designed', () => {
  const s = new ValidationService();
  const before = s.inject('PREFIX_MISMATCH');
  assert.equal(before.outcome_now.outcome, 'EXCEPTION');
  assert.equal(s.inject('AMOUNT_MISMATCH').outcome_now.category, 'FIELD_MISMATCH');
  assert.equal(s.inject('AMBIGUOUS').outcome_now.category, 'AMBIGUOUS');
  const delayed = s.inject('DELAYED_SETTLEMENT');
  assert.equal(delayed.outcome_now.outcome, 'PENDING');
  assert.ok(s.advance('2026-10-19T09:15:00+08:00').released.includes(delayed.arrivals[0].event_id));
  assert.throws(() => s.inject('NOPE'));
});

test('service: injected collision shows up as a regression in the replay', () => {
  const s = new ValidationService();
  s.inject('PREFIX_COLLISION');
  const c = s.compare();
  assert.equal(c.regressions.length, 1);
  assert.equal(c.safe, false);
});

test('routes: 200, 400 and 404 responses', () => {
  const s = new ValidationService();
  assert.equal(handle(s, { method: 'GET', path: '/status' }).status, 200);
  assert.equal(handle(s, { method: 'POST', path: '/rules/PREFIX-B-V2/approve', body: {} }).status, 400);
  assert.equal(handle(s, { method: 'GET', path: '/nope' }).status, 404);
  assert.equal(handle(s, { method: 'GET', path: '/rules/PREFIX-B-V2/counterexamples' }).body.total, 15);
});

test('routes: mountValidationRoutes works with an Express-style app', () => {
  let mw;
  const app = { use: (prefix, fn) => { assert.equal(prefix, '/api/validation'); mw = fn; } };
  mountValidationRoutes(app, new ValidationService());
  let status, json;
  const res = { status(c) { status = c; return this; }, json(b) { json = b; } };
  mw({ method: 'GET', path: '/dataset/validate', body: {}, query: {} }, res, () => assert.fail('next called'));
  assert.equal(status, 200);
  assert.equal(json.pass, true);
});
