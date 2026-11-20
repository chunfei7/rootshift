// The 07:30 forecast through the real HTTP API: before the 9:00 run there are no cases;
// the forecast is a rehearsal of the run; a fix approved early means the payments it covers
// never wait for a person; without it the morning is the normal one.
// Run from the repository root: node --test backend/test/forecast.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startBackend } from './server.mjs';

const RULE = 'PREFIX-B-V2';

test('07:30 forecast: approving the fix before the run means its payments never open', async () => {
  const { api, stop } = await startBackend();
  try {
    // A normal reset has no forecast phase.
    assert.equal((await api('/forecast')).body.phase, 'normal');
    const normal = (await api('/cases?limit=500')).body.cases;
    const normalOpen = normal.filter(c => c.status !== 'Resolved').length;
    const prefix = normal.filter(c => c.type === 'Prefix mismatch').length;
    assert.ok(prefix > 1);

    // Start early: nothing has run, so there are no cases and nothing saved by the rehearsal.
    let m = (await api('/forecast/start', {})).body;
    assert.equal(m.phase, 'before_run');
    assert.equal(m.time, '07:30');
    assert.equal((await api('/cases?limit=500')).body.cases.length, 0);
    assert.equal(m.expected_at_run.opening_without_fix, normal.length);
    assert.equal(m.expected_at_run.preventable, prefix);
    assert.equal(m.expected_at_run.opening_with_fix, normal.length - prefix);

    // The notice and the file check agree on the cause, read from the data.
    assert.equal(m.notices[0].source_system, 'SETTLEMENT_B');
    assert.equal(m.incoming_file.main_pattern.prefix, 'OCBC-');
    assert.equal(m.incoming_file.main_pattern.source_system, 'SETTLEMENT_B');
    assert.equal(m.incoming_file.main_pattern.everything_else_agrees, prefix);

    // Asking for the forecast again still leaves no cases behind.
    await api('/forecast');
    assert.equal((await api('/cases?limit=500')).body.cases.length, 0);

    // Prepare and test the fix from the incoming file, then approve before the run. The approval is stamped 07:30.
    assert.equal((await api('/forecast/fix', {})).body.passed, true);
    const approved = (await api(`/validation/rules/${RULE}/approve`, { approver: 'manager', reason: 'Tested before the run' })).body;
    assert.equal(approved.status, 'APPROVED');
    assert.equal((await api('/forecast')).body.fix.approved, true);
    const events = (await api('/validation/rules/events')).body;
    assert.match(JSON.stringify(events.at(-1)), /T07:30/);

    // The real run: the covered payments are matched as found; none waits for a person.
    m = (await api('/forecast/run', {})).body;
    assert.equal(m.phase, 'after_run');
    assert.equal(m.result.approved_early, true);
    assert.equal(m.result.prevented, prefix);
    assert.equal(m.result.opened_for_people, normalOpen - prefix);
    const after = (await api('/cases?limit=500')).body.cases;
    assert.equal(after.filter(c => c.type === 'Prefix mismatch' && c.status !== 'Resolved').length, 0);
    const one = after.find(c => c.type === 'Prefix mismatch');
    const audit = (await api(`/cases/${one.case_id}/audit`)).body;
    assert.match(JSON.stringify(audit), /PREVENTED_BY_EARLY_APPROVAL/);

    // The run cannot be started twice, and a normal reset leaves the forecast phase.
    assert.equal((await api('/forecast/run', {})).status, 409);
    await api('/demo/reset', {});
    assert.equal((await api('/forecast')).body.phase, 'normal');
    assert.equal((await api('/cases?limit=500')).body.cases.filter(c => c.status !== 'Resolved').length, normalOpen);
  } finally {
    await stop();
  }
});

test('07:30 forecast: without early approval the 9:00 run is the normal morning', async () => {
  const { api, stop } = await startBackend();
  try {
    const normal = (await api('/cases?limit=500')).body.cases.length;
    await api('/forecast/start', {});
    const m = (await api('/forecast/run', {})).body;
    assert.equal(m.result.approved_early, false);
    assert.equal(m.result.prevented, 0);
    assert.equal(m.result.exceptions_found, normal);
    assert.equal(m.result.opened_for_people, normal);
  } finally {
    await stop();
  }
});

// Day 1 the normal way: prepare the desk, approve the fix, apply it, and pass every double-check.
async function dayOne(api, { trusted = true } = {}) {
  const desk = (await api('/orchestrator/prepare', {})).body;
  const prefix = desk.cases.filter(c => c.type === 'Prefix mismatch').map(c => c.case_id);
  assert.equal((await api(`/validation/rules/${RULE}/approve`, { approver: 'DEMO-APPROVER', reason: 'Tested' })).body.status, 'APPROVED');
  assert.equal((await api('/cases/batch/resolve-prefix', { case_ids: prefix })).body.saved.length, prefix.length);
  const flagged = (await api('/orchestrator/workspace')).body.cases.filter(c => c.spot_check).map(c => c.case_id);
  if (trusted) for (const id of flagged) await api(`/cases/${id}/spot-check`, { actor: 'DEMO-ANALYST', result: 'confirmed' });
  return { prefix, open: desk.cases.filter(c => c.status !== 'Resolved').length };
}

test('day 2: a fix approved and trusted on day 1 handles the same problem with no approval', async () => {
  const { api, stop } = await startBackend();
  try {
    const { prefix, open } = await dayOne(api);
    const versions = (await api('/validation/rules')).body.length;
    const approvals = (await api('/validation/rules/events')).body.length;

    // The next morning: fresh payments, but the fix and the trust it earned carry over.
    let m = (await api('/forecast/next-day', {})).body;
    assert.equal(m.phase, 'before_run');
    assert.equal(m.day, 2);
    assert.equal((await api('/cases?limit=500')).body.cases.length, 0);
    assert.equal(m.fix.approved, true);
    assert.deepEqual(m.carried, { approved: true, trusted: true, approved_on_day: 1 });
    assert.equal(m.expected_at_run.already_handled, prefix.length);
    assert.equal(m.expected_at_run.opening_with_fix, m.expected_at_run.opening_without_fix - prefix.length);

    // The run needs nothing from anyone: no new version, no new approval.
    m = (await api('/forecast/run', {})).body;
    assert.equal(m.day, 2);
    assert.equal(m.result.prevented, prefix.length);
    assert.equal(m.result.no_approval_needed, true);
    assert.equal(m.result.opened_for_people, open - prefix.length);
    assert.equal((await api('/validation/rules')).body.length, versions);
    assert.equal((await api('/validation/rules/events')).body.length, approvals);
    const after = (await api('/cases?limit=500')).body.cases;
    assert.equal(after.filter(c => c.type === 'Prefix mismatch' && c.status !== 'Resolved').length, 0);
    const one = after.find(c => c.type === 'Prefix mismatch');
    assert.match(JSON.stringify((await api(`/cases/${one.case_id}/audit`)).body), /approved on day 1/);

    // A demo reset goes back to day 1 with nothing approved.
    await api('/demo/reset', {});
    assert.equal((await api('/forecast')).body.phase, 'normal');
    assert.ok(!(await api('/validation/rules')).body.some(r => r.rule_id === RULE && r.status === 'APPROVED'));
  } finally {
    await stop();
  }
});

test('day 2: trust is not carried when double-checks are unfinished, and nothing is carried without a fix', async () => {
  const { api, stop } = await startBackend();
  try {
    // No fix was approved on day 1: day 2 is an ordinary forecast.
    let m = (await api('/forecast/next-day', {})).body;
    assert.equal(m.day, 2);
    assert.deepEqual(m.carried, { approved: false, trusted: false, approved_on_day: null });
    assert.equal(m.expected_at_run.already_handled, 0);

    // A fix approved but not fully double-checked carries over on probation.
    await api('/demo/reset', {});
    await dayOne(api, { trusted: false });
    m = (await api('/forecast/next-day', {})).body;
    assert.deepEqual(m.carried, { approved: true, trusted: false, approved_on_day: 1 });
    // A further morning counts on.
    await api('/forecast/run', {});
    assert.equal((await api('/forecast/next-day', {})).body.day, 3);
  } finally {
    await stop();
  }
});
