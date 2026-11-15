// "Fixed this before?" and risk levels, through the real HTTP API on a throwaway database.
// Run from the repository root: node --test backend/test/autonomy.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startBackend } from './server.mjs';

const RULE = 'PREFIX-B-V2';

test('a new case with an already-approved pattern is fixed with no person', async () => {
  const { api, stop } = await startBackend();
  const inject = async type => (await api('/simulation/inject', { type })).body.case;
  try {
    // Before approval: a new prefix case waits for a person and is medium risk.
    const before = await inject('PREFIX_MISMATCH');
    assert.equal(before.status, 'New');
    assert.equal(before.risk.level, 'Medium');

    assert.equal((await api(`/validation/rules/propose`, { actor: 'DEMO-ANALYST', evidence: 'test' })).status, 200);
    assert.equal((await api(`/validation/rules/${RULE}/test`, {})).status, 200);
    assert.equal((await api(`/validation/rules/${RULE}/approve`, { approver: 'DEMO-APPROVER', reason: 'tests pass' })).status, 200);

    // After approval: the same pattern is resolved automatically and recorded.
    const after = await inject('PREFIX_MISMATCH');
    assert.equal(after.status, 'Resolved', 'known fix must close the case with no click');
    assert.equal(after.risk.level, 'Low');
    const detail = (await api(`/cases/${after.case_id}`)).body;
    const types = detail.audit_events.map(e => e.event_type);
    assert.ok(types.includes('KNOWN_FIX_APPLIED'));
    assert.ok(types.includes('VERIFICATION_PASSED'));
    assert.ok(detail.audit_events.every(e => !/^DEMO-/.test(e.actor)), 'no person acted on it');

    // The earlier case still needs its normal Apply step; it is not changed behind anyone's back.
    assert.equal((await api(`/cases/${before.case_id}`)).body.status, 'New');

    // An approved prefix fix never touches a case from an unapproved file version.
    const wrong = await inject('WRONG_VERSION');
    assert.equal(wrong.type, 'Unmatched transaction');
    assert.notEqual(wrong.status, 'Resolved');
  } finally {
    await stop();
  }
});

test('every case carries a risk level that matches who decides', async () => {
  const { api, stop } = await startBackend();
  try {
    const cases = (await api('/cases?limit=300')).body.cases;
    const levelOf = type => new Set(cases.filter(c => c.type === type).map(c => c.risk.level));
    assert.deepEqual([...levelOf('Prefix mismatch')], ['Medium']);
    assert.deepEqual([...levelOf('Delayed settlement')], ['Low']);
    assert.deepEqual([...levelOf('Amount mismatch')].sort(), ['High', 'Medium'], 'small gaps are Medium, material gaps High');
    assert.deepEqual([...levelOf('Ambiguous match')], ['High']);
    assert.ok(cases.every(c => c.risk && c.risk.reason));
  } finally {
    await stop();
  }
});
