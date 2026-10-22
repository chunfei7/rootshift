// End-to-end check of the reviewer flow through the real HTTP API, the way the frontend uses it:
// propose -> test -> approve the prefix rule, then a prefix case must resolve; after a demo
// reset, the approval must be gone. Runs the backend on a throwaway database and port.
// Run from the repository root: node --test backend/test/approvalFlow.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startBackend } from './server.mjs';

test('approval made through the API unlocks matching, and demo reset clears it', async () => {
  const { api, stop } = await startBackend();
  const firstPrefixCase = async () =>
    (await api('/cases?limit=200')).body.cases.find(c => c.type === 'Prefix mismatch' && c.status !== 'Resolved').case_id;
  try {
    // Before approval the prefix case is blocked.
    let id = await firstPrefixCase();
    let res = await api(`/cases/${id}/resolve`, { actor: 'analyst' });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /Approved prefix/);

    // Reviewer flow through the validation API.
    assert.equal((await api('/validation/rules/propose', { actor: 'ROOTSHIFT-AGENT' })).body.status, 'PROPOSED');
    assert.equal((await api('/validation/rules/PREFIX-B-V2/test', {})).body.rule.status, 'TESTED_PASS');
    assert.equal((await api('/validation/rules/PREFIX-B-V2/approve', { approver: 'analyst', reason: 'Tested and scoped' })).body.status, 'APPROVED');

    // The same approval must reach case matching.
    res = await api(`/cases/${id}/resolve`, { actor: 'analyst' });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    // Demo reset starts over with no approved prefix rule.
    assert.equal((await api('/demo/reset', {})).status, 200);
    id = await firstPrefixCase();
    res = await api(`/cases/${id}/resolve`, { actor: 'analyst' });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /Approved prefix/);
    assert.ok(!(await api('/validation/rules')).body.some(r => r.rule_id === 'PREFIX-B-V2' && r.status === 'APPROVED'));
  } finally {
    await stop();
  }
});
