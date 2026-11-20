// The Today screen groups the morning's payments into a short to-do list.
// Run: node --test frontend/today.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayGroups, needsYou, defaultGroup } from './today.mjs';

const c = (id, type, status = 'New', raw = {}) => ({ id, type, status, raw });
const outcomes = (map) => (id) => map[id];

const morning = () => {
  const cases = [
    c('CASE-0001', 'Unmatched transaction', 'New', { proposed_action: 'ESCALATE_MIXED' }),
    c('CASE-0002', 'Prefix mismatch'),
    c('CASE-0003', 'Prefix mismatch'),
    c('CASE-0004', 'Amount mismatch'),
    c('CASE-0005', 'Ambiguous match'),
    c('CASE-0006', 'Unmatched transaction', 'New', { proposed_action: 'HUMAN_REVIEW_REQUIRED' }),
    c('CASE-0007', 'Delayed settlement', 'Pending'),
  ];
  const outcome = outcomes({
    'CASE-0001': 'needs_person', 'CASE-0002': 'needs_person', 'CASE-0003': 'needs_person',
    'CASE-0004': 'needs_person', 'CASE-0005': 'needs_person', 'CASE-0006': 'needs_person',
    'CASE-0007': 'waiting',
  });
  return { cases, outcome };
};

const byId = (groups) => Object.fromEntries(groups.map(g => [g.id, g]));

test('the morning is grouped by kind of problem, in a fixed order, with counts', () => {
  const groups = todayGroups(morning());
  assert.deepEqual(groups.map(g => g.id), ['cause', 'two', 'amount', 'unclear', 'waiting']);
  const g = byId(groups);
  assert.deepEqual(g.cause.items.map(x => x.id), ['CASE-0002', 'CASE-0003']);
  assert.deepEqual(g.two.items.map(x => x.id), ['CASE-0001']);
  assert.deepEqual(g.amount.items.map(x => x.id), ['CASE-0004']);
  // A payment that fits no pattern sits with the unclear matches, not with the two-problem ones.
  assert.deepEqual(g.unclear.items.map(x => x.id), ['CASE-0005', 'CASE-0006']);
  assert.deepEqual(g.waiting.items.map(x => x.id), ['CASE-0007']);
  assert.equal(g.cause.tag, 'One fix');
  // She can open each one, but the action is a hand-off to a reviewer, so the tag says so.
  assert.equal(g.amount.tag, 'Human review');
  assert.equal(g.waiting.tag, 'Wait');
  // Waiting payments need nothing from her yet.
  assert.equal(needsYou(groups), 6);
  assert.equal(defaultGroup(groups), 'cause');
});

test('a group empties as its payments are fixed or decided, and stays in the list as done', () => {
  const { cases, outcome } = morning();
  cases[1].status = 'Resolved';
  cases[2].status = 'Resolved';
  cases[3].raw.reviewer = { decision: 'ESCALATE' };
  cases[3].status = 'Escalated';
  const g = byId(todayGroups({ cases, outcome }));
  assert.equal(g.cause.items.length, 0);
  assert.equal(g.cause.done, true);
  assert.equal(g.cause.total, 2);
  assert.equal(g.amount.items.length, 0);
  assert.equal(g.amount.done, true);
  assert.equal(g.two.done, false);
  // With the shared cause cleared, the next group that needs her comes first.
  assert.equal(defaultGroup(todayGroups({ cases, outcome })), 'two');
});

test('late payments past the deadline come to her; spot-checks appear once a fix has run', () => {
  const { cases, outcome: base } = morning();
  cases[1].status = 'Resolved';
  cases[1].raw.spot_check = { status: 'pending', every: 10 };
  cases[2].status = 'Resolved';
  cases[2].raw.spot_check = { status: 'confirmed', every: 10 };
  const outcome = (id) => (id === 'CASE-0007' ? 'needs_person' : base(id));
  const groups = todayGroups({ cases, outcome });
  assert.deepEqual(groups.map(g => g.id), ['cause', 'two', 'amount', 'unclear', 'overdue', 'waiting', 'check']);
  const g = byId(groups);
  assert.deepEqual(g.overdue.items.map(x => x.id), ['CASE-0007']);
  assert.equal(g.waiting.items.length, 0);
  assert.deepEqual(g.check.items.map(x => x.id), ['CASE-0002']);
  assert.equal(g.check.total, 2);
  assert.equal(g.check.tag, 'Check');
  // Spot-checks are a task but not an unresolved payment.
  assert.equal(needsYou(groups), 5);
});

test('with nothing left, the default group is the first one and nothing needs her', () => {
  const groups = todayGroups({ cases: [], outcome: () => undefined });
  assert.deepEqual(groups.map(g => g.id), ['cause', 'two', 'amount', 'unclear', 'waiting']);
  assert.equal(needsYou(groups), 0);
  assert.equal(defaultGroup(groups), 'cause');
});

import { trustStatus } from './today.mjs';

test('a fix earns trust in steps, and loses it when a double-check fails', () => {
  const none = { pending: 0, confirmed: 0, problem: 0 };
  assert.equal(trustStatus({ approved: false, suspended: false, checks: none }).level, 'Not trusted yet');
  // Approved, but nobody has double-checked its work yet.
  const probation = trustStatus({ approved: true, suspended: false, checks: { pending: 4, confirmed: 0, problem: 0 } });
  assert.equal(probation.level, 'On probation');
  // Probation is expected, not an error: it is shown as a note, never as a warning.
  assert.equal(probation.tone, 'note');
  assert.match(probation.detail, /0 of 4/);
  assert.equal(trustStatus({ approved: true, suspended: false, checks: { pending: 1, confirmed: 3, problem: 0 } }).level, 'On probation');
  // Every double-check came back clean.
  const trusted = trustStatus({ approved: true, suspended: false, checks: { pending: 0, confirmed: 4, problem: 0 } });
  assert.equal(trusted.level, 'Trusted');
  assert.equal(trusted.tone, 'ok');
  // A failed double-check switches it off, whatever else is true.
  const off = trustStatus({ approved: false, suspended: true, checks: { pending: 3, confirmed: 0, problem: 1 } });
  assert.equal(off.level, 'Suspended');
  assert.equal(off.tone, 'warn');
  // Approved with nothing to double-check yet is still probation, not trusted.
  const fresh = trustStatus({ approved: true, suspended: false, checks: none });
  assert.equal(fresh.level, 'On probation');
  assert.match(fresh.detail, /until its double-checks pass/);
});

test('trust earned on an earlier day carries into the next morning', () => {
  const none = { pending: 0, confirmed: 0, problem: 0 };
  const carried = trustStatus({ approved: true, suspended: false, checks: none, carriedTrusted: true });
  assert.equal(carried.level, 'Trusted');
  assert.match(carried.detail, /earlier day/);
  // Still trusted while today's double-checks are waiting, but not if one reports a problem.
  assert.equal(trustStatus({ approved: true, suspended: false, checks: { pending: 4, confirmed: 0, problem: 0 }, carriedTrusted: true }).level, 'Trusted');
  assert.equal(trustStatus({ approved: false, suspended: true, checks: { pending: 3, confirmed: 0, problem: 1 }, carriedTrusted: true }).level, 'Suspended');
  // Without the earlier trust, an approved fix with nothing checked is on probation.
  assert.equal(trustStatus({ approved: true, suspended: false, checks: none, carriedTrusted: false }).level, 'On probation');
});

import { agentBoard } from './today.mjs';

test('the agent board counts what the lead agent sent to each specialist and what Qwen has reviewed', () => {
  const rc = (case_id, specialists, reviewed = false) => ({ case_id, specialists, ...(reviewed ? { morning_ai: { mode: 'qwen-agent', ai_explanation: 'Found it.' } } : {}) });
  const board = agentBoard([
    rc('CASE-0001', ['reference', 'amount'], true),
    rc('CASE-0002', ['reference']),
    rc('CASE-0003', ['reference'], true),
    rc('CASE-0004', ['amount']),
    rc('CASE-0005', ['late_payment']),
    rc('CASE-0006', ['missing_or_duplicate'], true),
    rc('CASE-0007', []),
  ]);
  assert.equal(board.sent, 6);
  assert.equal(board.reviewed, 3);
  assert.equal(board.toTwo, 1);
  assert.deepEqual(board.specialists.map(s => [s.key, s.assigned, s.reviewed]), [
    ['reference', 3, 2], ['amount', 2, 1], ['late_payment', 1, 0], ['missing_or_duplicate', 1, 1],
  ]);
  // Nothing sent yet: every specialist is listed with zero.
  assert.deepEqual(agentBoard([]).specialists.map(s => s.assigned), [0, 0, 0, 0]);
});

test('while a fix is suspended, its matches need a person and an undone match counts as sent for review', () => {
  const cases = [
    c('CASE-0002', 'Prefix mismatch', 'Resolved'),
    c('CASE-0003', 'Prefix mismatch', 'Resolved'),
    c('CASE-0011', 'Prefix mismatch', 'Escalated'),
    c('CASE-0004', 'Amount mismatch'),
  ];
  const outcome = outcomes({
    'CASE-0002': 'known_fix', 'CASE-0003': 'known_fix', 'CASE-0011': 'needs_person', 'CASE-0004': 'needs_person',
  });
  const groups = todayGroups({ cases, outcome, underReview: (id) => id === 'CASE-0002' || id === 'CASE-0003' });
  const g = byId(groups);
  assert.deepEqual(g.review.items.map((x) => x.id), ['CASE-0002', 'CASE-0003']);
  // The undone match is with a reviewer: it is counted as sent for review, not left with her with no button.
  assert.equal(g.undone, undefined);
  assert.equal(needsYou(groups), 3);
  assert.equal(sentForReview(cases), 1);

  // With no recall, neither group is listed.
  const plain = byId(todayGroups({ cases: [cases[0], cases[1], cases[3]], outcome }));
  assert.equal(plain.review, undefined);
});

test('payments stopped by a fix approved before the run were never sent to an agent', () => {
  const rows = [
    { case_id: 'A', specialists: ['reference'] },
    { case_id: 'B', specialists: ['reference'] },
    { case_id: 'C', specialists: ['amount'], morning_ai: {} },
  ];
  const board = agentBoard(rows, { prevented: (id) => id === 'A' });
  assert.equal(board.sent, 2);
  assert.equal(board.byFix, 1);
  assert.equal(board.specialists.find((s) => s.key === 'reference').assigned, 1);
  assert.equal(agentBoard(rows).byFix, 0);
});

import { fixTrail } from './today.mjs';

test('the fix card says who proposed, who tested and who approves, and names Qwen only when Qwen wrote it', () => {
  const labels = (x) => fixTrail(x).map((s) => `${s.label}:${s.state}`);
  assert.deepEqual(labels({ proposedBy: 'ROOTSHIFT-RULES', status: 'TESTED_PASS' }),
    ['Rules proposed:done', 'Rules tested:done', 'Waiting for a manager:now']);
  assert.deepEqual(labels({ proposedBy: 'ROOTSHIFT-AGENT', status: 'TESTED_PASS' }),
    ['Qwen proposed:done', 'Rules tested:done', 'Waiting for a manager:now']);
  assert.deepEqual(labels({ proposedBy: 'ROOTSHIFT-AGENT', status: 'APPROVED' }),
    ['Qwen proposed:done', 'Rules tested:done', 'Manager approved:done']);
  assert.deepEqual(labels({ proposedBy: 'ROOTSHIFT-RULES', status: 'TESTED_FAIL' }),
    ['Rules proposed:done', 'Failed its tests:bad', 'Cannot be approved:todo']);
  assert.deepEqual(labels({ proposedBy: 'DEMO-ANALYST', status: 'PROPOSED' }),
    ['A person proposed:done', 'Not tested yet:now', 'Manager approves:todo']);
  assert.deepEqual(labels({ proposedBy: 'ROOTSHIFT-RULES', status: 'REVOKED' }),
    ['Rules proposed:done', 'Rules tested:done', 'Suspended:bad']);
  assert.deepEqual(fixTrail({}), []);
});

import { sentForReview } from './today.mjs';

test('payments sent for review are still counted, so the tiles always add up to the batch', () => {
  const cases = [
    c('CASE-0004', 'Amount mismatch', 'Escalated', { reviewer: { decision: 'ESCALATE' } }),
    c('CASE-0005', 'Ambiguous match', 'Escalated', { reviewer: { decision: 'ESCALATE' } }),
    c('CASE-0006', 'Amount mismatch'),
    c('CASE-0002', 'Prefix mismatch', 'Resolved'),
    // A match a manager undid is with a reviewer too, even though no decision is recorded on it yet.
    c('CASE-0011', 'Prefix mismatch', 'Escalated'),
  ];
  const outcome = outcomes({
    'CASE-0004': 'needs_person', 'CASE-0005': 'needs_person', 'CASE-0006': 'needs_person',
    'CASE-0002': 'known_fix', 'CASE-0011': 'needs_person',
  });
  assert.equal(sentForReview(cases), 3);
  const groups = todayGroups({ cases, outcome });
  // 1 handled by the fix + 1 still needing her + 3 sent for review = 5 payments.
  assert.equal(1 + needsYou(groups) + sentForReview(cases), cases.length);
});

test('once every late record has arrived or gone overdue, the waiting row is done, not "0 waiting"', () => {
  const cases = [
    c('CASE-0007', 'Delayed settlement', 'Resolved'),
    c('CASE-0008', 'Delayed settlement', 'Pending'),
  ];
  const still = byId(todayGroups({ cases, outcome: outcomes({ 'CASE-0007': 'matched', 'CASE-0008': 'waiting' }) }));
  assert.equal(still.waiting.done, false);
  assert.equal(still.waiting.items.length, 1);
  const after = byId(todayGroups({ cases, outcome: outcomes({ 'CASE-0007': 'matched', 'CASE-0008': 'needs_person' }) }));
  assert.equal(after.waiting.done, true);
  assert.equal(after.waiting.items.length, 0);
});

test('payments with a new kind of problem get their own row, and paused double-checks do not block the day', () => {
  const cases = [
    c('CASE-0086', 'Unmatched transaction', 'New', { proposed_action: 'HUMAN_REVIEW_REQUIRED', novel_pattern: { route: 'generalist' } }),
    c('CASE-0091', 'Unmatched transaction', 'New', { proposed_action: 'HUMAN_REVIEW_REQUIRED', novel_pattern: { route: 'learned_specialist', specialist: { name: 'BATCH specialist' } } }),
    c('CASE-0005', 'Ambiguous match'),
    c('CASE-0002', 'Prefix mismatch', 'Resolved', { spot_check: { status: 'pending', every: 10 } }),
  ];
  const outcome = outcomes({ 'CASE-0086': 'needs_person', 'CASE-0091': 'needs_person', 'CASE-0005': 'needs_person', 'CASE-0002': 'known_fix' });
  const g = byId(todayGroups({ cases, outcome }));
  assert.deepEqual(g.novel.items.map((x) => x.id), ['CASE-0086', 'CASE-0091']);
  assert.deepEqual(g.unclear.items.map((x) => x.id), ['CASE-0005']);
  assert.equal(g.check.items.length, 1);
  // While the fix is suspended its double-checks are paused: nothing is waiting for her there.
  const paused = byId(todayGroups({ cases, outcome, checksPaused: true }));
  assert.equal(paused.check.items.length, 0);
  assert.equal(paused.check.total, 1);
  // No new-problem row on an ordinary morning.
  assert.equal(byId(todayGroups({ cases: [cases[2]], outcome })).novel, undefined);
});
