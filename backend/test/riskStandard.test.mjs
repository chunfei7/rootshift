// The written risk standard: amount gaps under AMOUNT_MATERIAL_PCT are Medium, larger ones High,
// and one in SPOT_CHECK_EVERY automatic fixes is flagged for a person to check afterwards.
// Run from the repository root: node --test backend/test/riskStandard.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startBackend } from './server.mjs';

const RULE = 'PREFIX-B-V2';
const gapOf = reason => Number(/(\d+\.\d)%/.exec(reason)?.[1]);

test('riskOf: the 5% boundary, and everything else keeps its level', async () => {
  process.env.ROOTSHIFT_DB_PATH = join(mkdtempSync(join(tmpdir(), 'rootshift-risk-')), 'unit.db');
  const { riskOf, AMOUNT_MATERIAL_PCT, SPOT_CHECK_EVERY } = await import('../services/reconciliationService.js');
  assert.equal(AMOUNT_MATERIAL_PCT, 5);
  assert.equal(SPOT_CHECK_EVERY, 10);

  const amount = gap => riskOf({ type: 'Amount mismatch', amount_gap_pct: gap });
  assert.equal(amount(0.5).level, 'Medium');
  assert.equal(amount(4.99).level, 'Medium');
  assert.equal(amount(5).level, 'High', 'the threshold itself is material');
  assert.equal(amount(7.07).level, 'High');
  assert.equal(amount(undefined).level, 'High', 'an unknown gap is never treated as small');
  assert.equal(amount(null).level, 'High');

  assert.equal(riskOf({ type: 'Ambiguous match' }).level, 'High');
  assert.equal(riskOf({ type: 'Unmatched transaction' }).level, 'High');
  assert.equal(riskOf({ type: 'Delayed settlement', status: 'Pending' }).level, 'Low');
  assert.equal(riskOf({ type: 'Delayed settlement', status: 'Escalated' }).level, 'High');
});

test('amount gaps: small ones are Medium, material ones High, and the reason says why', async () => {
  const { api, stop } = await startBackend();
  try {
    const amounts = (await api('/cases?limit=300')).body.cases.filter(c => c.type === 'Amount mismatch');
    assert.equal(amounts.length, 15);

    const medium = amounts.filter(c => c.risk.level === 'Medium');
    const high = amounts.filter(c => c.risk.level === 'High');
    assert.equal(medium.length + high.length, 15, 'only Medium or High');
    assert.equal(medium.length, 13);
    assert.equal(high.length, 2);

    for (const c of medium) assert.ok(gapOf(c.risk.reason) < 5, c.risk.reason);
    for (const c of high) assert.ok(gapOf(c.risk.reason) >= 5, c.risk.reason);

    const detail = (await api(`/cases/${medium[0].case_id}`)).body;
    assert.equal(detail.risk.level, 'Medium', 'the case page agrees with the list');
  } finally {
    await stop();
  }
});

test('spot-checks: 1 in 10 automatic fixes is flagged; a problem suspends the approved fix', async () => {
  const { api, stop } = await startBackend();
  try {
    assert.equal((await api('/validation/rules/propose', { actor: 'ROOTSHIFT-AGENT' })).body.status, 'PROPOSED');
    assert.equal((await api(`/validation/rules/${RULE}/test`, {})).body.rule.status, 'TESTED_PASS');
    assert.equal((await api(`/validation/rules/${RULE}/approve`, { approver: 'analyst', reason: 'Tested and scoped' })).body.status, 'APPROVED');

    // Nothing is flagged until a fix has actually been applied.
    let cases = (await api('/cases?limit=300')).body.cases;
    assert.equal(cases.filter(c => c.spot_check).length, 0);

    const prefix = cases.filter(c => c.type === 'Prefix mismatch');
    assert.equal(prefix.length, 40);
    for (const c of prefix) assert.equal((await api(`/cases/${c.case_id}/resolve`, { actor: 'ROOTSHIFT-AUTO' })).status, 200);

    cases = (await api('/cases?limit=300')).body.cases;
    const flagged = cases.filter(c => c.spot_check);
    assert.equal(flagged.length, 4, '1 in 10 of 40');
    assert.ok(flagged.every(c => c.spot_check.status === 'pending' && c.spot_check.every === 10));
    assert.deepEqual(flagged.map(c => c.case_id), prefix.filter((_, i) => (i + 1) % 10 === 0).map(c => c.case_id));
    const plain = cases.find(c => c.type === 'Prefix mismatch' && !c.spot_check);

    // Only a person records it, and only on a flagged case.
    const [first, second] = flagged;
    assert.equal((await api(`/cases/${first.case_id}/spot-check`, { result: 'confirmed' })).status, 400, 'an actor is required');
    assert.equal((await api(`/cases/${first.case_id}/spot-check`, { result: 'confirmed', actor: 'ROOTSHIFT-AUTO' })).status, 400, 'the system cannot check itself');
    assert.equal((await api(`/cases/${first.case_id}/spot-check`, { result: 'maybe', actor: 'analyst' })).status, 400);
    assert.equal((await api(`/cases/${plain.case_id}/spot-check`, { result: 'confirmed', actor: 'analyst' })).status, 409, 'not flagged');

    // Confirming records an audit entry and cannot be repeated.
    const ok = await api(`/cases/${first.case_id}/spot-check`, { result: 'confirmed', actor: 'analyst' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.case.spot_check.status, 'confirmed');
    assert.ok(ok.body.case.audit_events.some(e => e.event_type === 'SPOT_CHECK_CONFIRMED' && e.actor === 'analyst'));
    assert.equal((await api(`/cases/${first.case_id}/spot-check`, { result: 'confirmed', actor: 'analyst' })).status, 409);

    // A problem needs a reason, and it suspends the approved fix.
    assert.equal((await api(`/cases/${second.case_id}/spot-check`, { result: 'problem', actor: 'analyst' })).status, 400);
    const bad = await api(`/cases/${second.case_id}/spot-check`, { result: 'problem', actor: 'analyst', note: 'Amount looked different' });
    assert.equal(bad.status, 200, JSON.stringify(bad.body));
    assert.equal(bad.body.case.spot_check.status, 'problem');
    const types = bad.body.case.audit_events.map(e => e.event_type);
    assert.ok(types.includes('SPOT_CHECK_PROBLEM') && types.includes('APPROVED_FIX_SUSPENDED'));
    assert.ok((await api('/validation/rules')).body.some(r => r.rule_id === RULE && r.status === 'REVOKED'));
  } finally {
    await stop();
  }
});
