// Live exception injection through the real HTTP API, on a throwaway database.
// Each injected transaction must become a real case (or a safe match) and go through
// the same controls as every other case.
// Run from the repository root: node --test backend/test/injection.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startBackend } from './server.mjs';

test('live injection creates real cases that follow the normal controls', async () => {
  const { api, stop } = await startBackend();
  const inject = async type => {
    const res = await api('/simulation/inject', { type });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };
  try {
    const types = Object.keys((await api('/simulation/injection-types')).body);
    assert.equal(types.length, 8);
    assert.ok(types.includes('NOVEL_REFERENCE_SUFFIX'));

    const before = (await api('/cases?limit=300')).body.cases.length;

    const prefix = await inject('PREFIX_MISMATCH');
    assert.equal(prefix.case.type, 'Prefix mismatch');
    const blocked = await api(`/cases/${prefix.case.case_id}/resolve`, { actor: 'analyst' });
    assert.equal(blocked.status, 409, 'prefix case must wait for an approved rule');

    assert.equal((await inject('AMOUNT_MISMATCH')).case.type, 'Amount mismatch');
    assert.equal((await inject('AMBIGUOUS')).case.type, 'Ambiguous match');

    const delayed = await inject('DELAYED_SETTLEMENT');
    assert.equal(delayed.case.type, 'Delayed settlement');
    assert.equal(delayed.case.status, 'Pending');

    // Prefix from an unapproved export version: never matched, and never lost.
    const wrongVersion = await inject('WRONG_VERSION');
    assert.ok(wrongVersion.case, 'an unmatched transaction must still create a case');
    assert.equal(wrongVersion.case.type, 'Unmatched transaction');
    const wv = await api(`/cases/${wrongVersion.case.case_id}/resolve`, { actor: 'analyst' });
    assert.equal(wv.status, 409);

    // The unprefixed duplicate matches exactly under the baseline, so no case is needed.
    assert.equal((await inject('PREFIX_COLLISION')).case, null);

    assert.equal((await api('/simulation/inject', { type: 'NOPE' })).status, 400);

    const after = (await api('/cases?limit=300')).body.cases.length;
    assert.equal(after, before + 5);

    // The validation API sees the injected records (it reads the same database).
    const status = (await api('/validation/status')).body;
    assert.equal(status.ledger_records, 210);
  } finally {
    await stop();
  }
});

test('validation API simulation endpoints change the real database', async () => {
  const { api, stop } = await startBackend();
  try {
    const res = await api('/validation/simulation/inject', { type: 'DELAYED_SETTLEMENT' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const id = res.body.case.case_id;
    assert.equal(res.body.case.status, 'Pending');

    // Full timestamp, as the validation API uses.
    assert.equal((await api('/validation/simulation/advance', { to: '2026-10-19T09:15:00+08:00' })).status, 200);
    assert.equal((await api('/validation/status')).body.clock, '2026-10-19T09:15:00+08:00');

    // The injected settlement arrives at 09:15 and the recheck closes the case.
    const updated = (await api('/cases?limit=300')).body.cases.find(c => c.case_id === id);
    assert.equal(updated.status, 'Resolved');

    // The change survives a fresh read: it is in the database, not an in-memory copy.
    assert.equal((await api('/validation/status')).body.ledger_records, 205);
  } finally {
    await stop();
  }
});

test('a two-problem payment is never matched, before or after the prefix fix is approved', async () => {
  const { api, stop } = await startBackend();
  const inject = async () => (await api('/simulation/inject', { type: 'TWO_PROBLEMS' })).body;
  try {
    // The prefix and a different amount together: a person decides.
    const first = await inject();
    assert.equal(first.case.type, 'Unmatched transaction');
    assert.equal(first.case.proposed_action, 'ESCALATE_MIXED');

    // The prefix fix still passes its tests with this payment in the batch, and still must not match it.
    assert.equal((await api('/validation/rules/propose', { actor: 'ROOTSHIFT-AGENT' })).body.status, 'PROPOSED');
    assert.equal((await api('/validation/rules/PREFIX-B-V2/test', {})).body.rule.status, 'TESTED_PASS');
    assert.equal((await api('/validation/rules/PREFIX-B-V2/approve', { approver: 'manager', reason: 'Tested and scoped' })).body.status, 'APPROVED');
    assert.equal((await api(`/cases/${first.case.case_id}/resolve`, { actor: 'analyst' })).status, 409);

    // A new one arriving after approval is not swept up by the known fix either.
    const second = await inject();
    assert.equal(second.case.proposed_action, 'ESCALATE_MIXED');
    assert.notEqual(second.case.status, 'Resolved');
  } finally {
    await stop();
  }
});
