// Recall and learned tests, through the real HTTP API on a throwaway database.
// A spot-check that reports a problem suspends the fix and puts every match it made under
// review. A manager then upholds or overrules the report, and the reported payment becomes
// a permanent test for that fix.
// Run from the repository root: node --test backend/test/recall.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startBackend } from './server.mjs';

const RULE = '/validation/rules/PREFIX-B-V2';

// Prepare the desk, approve the fix and apply it to every prefix case.
async function setup(api) {
  const desk = (await api('/orchestrator/prepare', {})).body;
  const prefix = desk.cases.filter(c => c.type === 'Prefix mismatch').map(c => c.case_id);
  assert.equal((await api(RULE + '/approve', { approver: 'DEMO-APPROVER', reason: 'Tested' })).body.status, 'APPROVED');
  assert.equal((await api('/cases/batch/resolve-prefix', { case_ids: prefix })).body.saved.length, prefix.length);
  const flagged = (await workspace(api)).cases.filter(c => c.spot_check).map(c => c.case_id);
  assert.ok(flagged.length > 0);
  return { prefix, flagged };
}

const workspace = async api => (await api('/orchestrator/workspace')).body;
const recallOf = async api => (await api('/recall')).body.recall;
const report = (api, id, note = 'Wrong account') =>
  api(`/cases/${id}/spot-check`, { actor: 'DEMO-ANALYST', result: 'problem', note });

test('reporting a spot-check problem puts the fix\'s matches under review and undoes nothing', async () => {
  const { api, stop } = await startBackend();
  try {
    const { prefix, flagged } = await setup(api);
    assert.equal(await recallOf(api), null);

    assert.equal((await report(api, flagged[0])).status, 200);

    const recall = await recallOf(api);
    assert.equal(recall.status, 'open');
    assert.equal(recall.rule_id, 'PREFIX-B-V2');
    assert.equal(recall.reported_case_id, flagged[0]);
    assert.equal(recall.note, 'Wrong account');
    assert.equal(recall.reported_by, 'DEMO-ANALYST');
    assert.deepEqual([...recall.case_ids].sort(), [...prefix].sort());
    assert.deepEqual([...recall.under_review].sort(), [...prefix].sort());

    // Nothing is undone: every match stays linked and counted.
    const after = await workspace(api);
    assert.ok(after.cases.filter(c => prefix.includes(c.case_id)).every(c => c.status === 'Resolved'));
    assert.equal(after.run.summary.known_fix, prefix.length);
    const reported = after.cases.find(c => c.case_id === flagged[0]);
    assert.ok(reported.audit_events.some(e => e.event_type === 'MATCH_RECALLED' && e.actor === 'SYSTEM'));

    // A second report while one is open is recorded on the same recall.
    assert.equal((await report(api, flagged[1], 'Also odd')).status, 200);
    const again = await recallOf(api);
    assert.equal(again.reported_case_id, flagged[0]);
    assert.deepEqual(again.also_reported.map(r => r.case_id), [flagged[1]]);

    await api('/demo/reset', {});
    assert.equal(await recallOf(api), null);
  } finally {
    await stop();
  }
});

const decide = (api, decision, reason, actor = 'DEMO-APPROVER') =>
  api('/recall/decision', { decision, reason, actor });

test('uphold: the reported match is undone and the same fix can never be approved again', async () => {
  const { api, stop } = await startBackend();
  try {
    const { prefix, flagged } = await setup(api);
    const reported = flagged[0];
    await report(api, reported);

    const upheld = (await decide(api, 'uphold', 'Account differs')).body;
    assert.equal(upheld.status, 'upheld');
    assert.equal(upheld.under_review.length, prefix.length - 1);
    assert.ok(!upheld.under_review.includes(reported));
    assert.equal(upheld.learned_tests.length, 1);
    assert.equal(upheld.learned_tests[0].expected, 'BLOCK');
    assert.equal(upheld.learned_tests[0].case_id, reported);
    assert.equal(upheld.learned_tests[0].label, `Learned from ${reported}: must not match`);

    // Only the reported match is undone, and it goes to a person.
    const after = await workspace(api);
    const one = after.cases.find(c => c.case_id === reported);
    assert.equal(one.status, 'Escalated');
    const events = one.audit_events.map(e => e.event_type);
    assert.ok(events.includes('RECALL_UPHELD') && events.includes('MATCH_UNDONE'));
    const others = after.cases.filter(c => prefix.includes(c.case_id) && c.case_id !== reported);
    assert.ok(others.every(c => c.status === 'Resolved'));

    // The unchanged fix now fails the learned test, so it cannot be approved again.
    const retested = (await api('/recall/retest', {})).body;
    assert.equal(retested.retest.passed, false);
    assert.equal(retested.retest.tests_total, 16);
    assert.deepEqual(retested.retest.failed, [upheld.learned_tests[0].challenge_id]);
    assert.equal((await api(RULE + '/approve', { approver: 'DEMO-APPROVER', reason: 'Try again' })).status, 400);

    // A person confirms the rest in one action.
    const confirmed = (await api('/recall/confirm', { actor: 'DEMO-ANALYST' })).body;
    assert.equal(confirmed.confirmed, true);
    assert.deepEqual(confirmed.under_review, []);
    const kept = (await workspace(api)).cases.find(c => c.case_id === others[0].case_id);
    assert.ok(kept.audit_events.some(e => e.event_type === 'RECALL_CONFIRMED' && e.actor === 'DEMO-ANALYST'));
    assert.equal(kept.status, 'Resolved');
  } finally {
    await stop();
  }
});

test('overrule: matches are released, the fix passes one more test and earns approval back', async () => {
  const { api, stop } = await startBackend();
  try {
    const { prefix, flagged } = await setup(api);
    const reported = flagged[0];
    await report(api, reported);

    const overruled = (await decide(api, 'overrule', 'Checked with the settlement team')).body;
    assert.equal(overruled.status, 'overruled');
    assert.deepEqual(overruled.under_review, []);
    assert.equal(overruled.learned_tests[0].expected, 'MATCH');
    assert.equal(overruled.learned_tests[0].label, `Learned from ${reported}: must still match`);
    assert.equal(overruled.reapproved, false);

    const after = await workspace(api);
    assert.ok(after.cases.filter(c => prefix.includes(c.case_id)).every(c => c.status === 'Resolved'));
    const one = after.cases.find(c => c.case_id === reported);
    const events = one.audit_events.map(e => e.event_type);
    assert.ok(events.includes('RECALL_OVERRULED') && events.includes('RECALL_RELEASED'));

    // The same fix is tested again, now with the learned test, and passes.
    const retested = (await api('/recall/retest', {})).body;
    assert.equal(retested.retest.passed, true);
    assert.equal(retested.retest.tests_total, 16);
    assert.equal(retested.retest.tests_passed, 16);
    assert.deepEqual(retested.retest.failed, []);

    // A manager approves it again; new payments with the pattern are fixed automatically once more.
    assert.equal((await api(RULE + '/approve', { approver: 'DEMO-APPROVER', reason: 'Report overruled' })).body.status, 'APPROVED');
    assert.equal((await recallOf(api)).reapproved, true);
    assert.equal((await api('/simulation/inject', { type: 'PREFIX_MISMATCH' })).body.case.status, 'Resolved');
  } finally {
    await stop();
  }
});

test('a report a manager overruled does not cost the fix its trust', async () => {
  const { api, stop } = await startBackend();
  try {
    const { flagged } = await setup(api);
    await report(api, flagged[0]);
    await decide(api, 'overrule', 'Checked with the settlement team');
    await api('/recall/retest', {});
    assert.equal((await api(RULE + '/approve', { approver: 'DEMO-APPROVER', reason: 'Report overruled' })).body.status, 'APPROVED');
    // Every other double-check comes back clean.
    for (const c of (await workspace(api)).cases.filter(x => x.spot_check?.status === 'pending')) {
      assert.equal((await api(`/cases/${c.case_id}/spot-check`, { result: 'confirmed', actor: 'DEMO-ANALYST' })).status, 200);
    }
    // The only "problem" on record is the one the manager overruled, so the trust is earned and carried.
    const next = (await api('/forecast/next-day', {})).body;
    assert.equal(next.carried.approved, true);
    assert.equal(next.carried.trusted, true);
  } finally {
    await stop();
  }
});

test('recall guards: wrong moment, missing reason, wrong person, repeats and resets', async () => {
  const { api, stop } = await startBackend();
  try {
    const { flagged } = await setup(api);

    // No recall is open yet.
    assert.equal((await decide(api, 'uphold', 'x')).status, 409);
    assert.equal((await api('/recall/retest', {})).status, 409);

    await report(api, flagged[0]);
    assert.equal((await decide(api, 'overrule', '   ')).status, 400);
    assert.equal((await decide(api, 'maybe', 'Reason')).status, 400);
    // The person who reported it cannot also decide it.
    assert.equal((await decide(api, 'overrule', 'Reason', 'DEMO-ANALYST')).status, 400);
    // Nothing to confirm before a decision.
    assert.equal((await api('/recall/confirm', { actor: 'DEMO-ANALYST' })).status, 409);
    assert.equal((await recallOf(api)).status, 'open');

    assert.equal((await decide(api, 'overrule', 'Checked')).status, 200);
    assert.equal((await decide(api, 'uphold', 'Changed my mind')).status, 409);
    assert.equal((await api('/recall/confirm', { actor: 'DEMO-ANALYST' })).status, 409);

    // Testing again twice reuses the open version instead of proposing another.
    await api('/recall/retest', {});
    const versions = (await api('/validation/rules')).body.filter(r => r.rule_id === 'PREFIX-B-V2').length;
    await api('/recall/retest', {});
    assert.equal((await api('/validation/rules')).body.filter(r => r.rule_id === 'PREFIX-B-V2').length, versions);

    // Starting the day at 07:30 leaves no recall and no learned tests behind.
    await api('/forecast/start', {});
    assert.equal(await recallOf(api), null);
    assert.equal((await api('/forecast/fix', {})).body.passed, true);
    assert.equal((await workspace(api)).testReport.result.challenges.total, 15);
  } finally {
    await stop();
  }
});
