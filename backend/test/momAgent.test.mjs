import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import Database from 'better-sqlite3';
import { startIsolatedBackend, requestJson } from './orchestratorHarness.mjs';
import { novelReference, sameNovelScope } from '../services/novelReference.js';
import { assertOrchestratorRun } from '../../validation/orchestratorContract.mjs';
import { renderMomPanel } from '../../frontend/mom-panel.mjs';
import { caseBrief } from '../../frontend/case-brief.mjs';

const fixture = 'NOVEL_REFERENCE_SUFFIX';
const branch = '/orchestrator/mom/';
const workspace = '/orchestrator/workspace';

function apiFor(base) {
  return async (path, body, status = 200) => {
    const result = await requestJson(base + '/api' + path, body === undefined ? {} : {method:'POST', body});
    assert.equal(result.status, status, JSON.stringify(result.body));
    return result.body;
  };
}

test('the Generalist relies on real evidence and separates suffix, source and version', () => {
  const fields = {amount_minor:4000, currency:'SGD', account_id:'Test', transaction_date:'2026-10-19', direction:'OUTBOUND'};
  const ledger = {...fields, reference:'TEST-1', expected_settlement_system:'SETTLEMENT_B'};
  const row = {...fields, id:1, reference:'TEST-1~FIRST', source_system:'SETTLEMENT_B', format_version:'3'};
  const detected = novelReference(ledger, [row]);
  assert.equal(detected.scope.suffix, '~FIRST');
  for (const other of [{...row, reference:'TEST-1~SECOND'}, {...row, format_version:'4'}]) {
    assert.equal(sameNovelScope(detected.scope, novelReference(ledger, [other]).scope), false);
  }
  const otherSource = 'SETTLEMENT_A';
  assert.equal(sameNovelScope(detected.scope, novelReference({...ledger,expected_settlement_system:otherSource},
    [{...row,source_system:otherSource}]).scope), false);
  for (const changed of [
    {reference:'OCBC-TEST-1',format_version:'2'}, {reference:'TEST-10~FIRST'}, {reference:'TEST-1~first'},
    {reference:'TEST-1~FIRST~SECOND'}, {amount_minor:4001}, {source_system:'SETTLEMENT_A'}, {format_version:'arbitrary'},
    {currency:'USD'}, {account_id:'Other'}, {transaction_date:'2026-10-20'}, {direction:'INBOUND'}
  ]) assert.equal(novelReference(ledger, [{...row,...changed}]), null, JSON.stringify(changed));
  assert.equal(novelReference(ledger, []), null);
  assert.equal(novelReference(ledger, [row,{...row,id:2,reference:'TEST-1~SECOND'}]), null);
  assert.equal(novelReference(ledger, [row,{...row,id:2,reference:'TEST-1'}]), null);
  assert.equal(novelReference(ledger, [row], new Set(['1'])), null);
  assert.equal(novelReference(ledger, [row], new Set(), new Set([row.reference])), null);
  assert.equal(renderMomPanel(), '');
  assert.equal(renderMomPanel(null), '');
});

test('five distinct cases draft and replay once, approval enables only future read-only routing', async t => {
  let modelCalls = 0;
  const stub = createServer((_req, res) => { modelCalls++; res.writeHead(503).end(); });
  await new Promise(resolve => stub.listen(0, '127.0.0.1', resolve));
  t.after(() => { stub.closeAllConnections(); stub.close(); });
  const {base,stop} = await startIsolatedBackend({aiServiceUrl:'http://127.0.0.1:'+stub.address().port});
  t.after(stop);
  const call = apiFor(base);
  const snapshot = () => call(workspace);
  const inject = (type = fixture) => call('/simulation/inject', {type});
  const approvalReason = 'Verified the five reproduced cases and the negative replay.';
  const morning = await call('/orchestrator/prepare', {});
  const mixed = morning.run.cases.find(c => c.case_id === 'CASE-0001');
  assert.deepEqual(morning.mom, {threshold:5,patterns:[]});
  assert.deepEqual(mixed.specialists, ['reference','amount']);
  const ids = [];
  for (let n = 1; n <= 5; n++) {
    const result = await inject();
    ids.push(result.case.case_id);
    assert.equal(result.case.type, 'Unmatched transaction');
    assert.notEqual(result.case.status, 'Resolved');
    const state = await snapshot();
    const [pattern] = state.mom.patterns;
    assert.equal(state.mom.patterns.length, 1);
    assert.equal(pattern.count, n);
    const mine = state.run.cases.find(c => c.case_id === result.case.case_id);
    assert.deepEqual(mine.specialists, ['generalist']);
    assert.equal(mine.outcome, 'needs_person');
    assert.equal(mine.execution_authorized, false);
    const detail = state.cases.find(c => c.case_id === result.case.case_id);
    assert.equal(detail.related_settlements[0].reference, result.ledger_reference+'~BATCH');
    assert.equal(detail.controls.automatic_resolution_allowed, false);
    assert.match(caseBrief({l:detail.ledger, type:detail.type, status:detail.status, raw:detail}).summary,/Generalist.*~BATCH/);
    if (n < 5) {
      assert.equal(pattern.status, 'OBSERVING');
      assert.equal(pattern.report, null);
      assert.equal(pattern.draft, null);
      assert.doesNotMatch(renderMomPanel(state.mom), /Approve specialist/);
    }
    if (n === 4) {
      await call(branch+pattern.id+'/approve', {reason:approvalReason}, 409);
      await call('/reconciliation/run', {});
      assert.deepEqual((await snapshot()).mom, state.mom, 'reruns never count a case twice');
    }
  }
  const state = await snapshot();
  assertOrchestratorRun(state.run, {expectedTotal:209,expectedCaseCount:90,mixedLedgerId:[mixed.ledger_id,'L0201','L0202','L0203','L0204']});
  const [draft] = state.mom.patterns;
  assert.equal(draft.status, 'TESTED_PASS');
  assert.equal(draft.report.observations_passed, 5);
  assert.equal(draft.report.other_ledgers_checked, 204);
  assert.deepEqual(draft.report.unexpected_routes, []);
  assert.equal(draft.report.checks.length, 9);
  assert.ok(draft.report.checks.every(c => c.passed));
  assert.match(renderMomPanel(state.mom), /Approve specialist/);
  const protectedEvidence = draft.case_ids.map(id => state.cases.find(c => c.case_id === id).audit_events);
  assert.equal(protectedEvidence.flat().filter(e => e.event_type === 'MOM_SPECIALIST_DRAFTED').length, 1);
  assert.equal(protectedEvidence.flat().filter(e => e.event_type === 'MOM_REPLAY_PASSED').length, 1);
  await call(branch+draft.id+'/approve', {reason:'   '}, 400);
  const approved = await call(branch+draft.id+'/approve', {reason:approvalReason});
  assert.equal(approved.status, 'APPROVED');
  assert.equal(approved.approval.approver, 'DEMO-APPROVER');
  assert.equal(approved.approval.reason, approvalReason);
  assert.equal((await call('/cases/'+ids[4])).novel_pattern.route, 'generalist', 'past cases keep their actual route');
  await call(branch+draft.id+'/approve', {reason:approvalReason}, 409);

  const sixth = await inject();
  const current = await snapshot();
  const trained = current.run.cases.find(c => c.case_id === sixth.case.case_id);
  assert.deepEqual(trained.specialists, ['learned_specialist']);
  assert.equal(trained.novel_pattern.specialist.id, approved.draft.id);
  assert.equal(trained.outcome, 'needs_person');
  assert.equal(trained.execution_authorized, false);
  const detail = await call('/cases/'+sixth.case.case_id);
  assert.ok(detail.audit_events.some(e => e.event_type === 'MOM_SPECIALIST_ROUTED' && e.details.includes(approved.draft.id)));
  assert.ok((await call('/cases/'+ids[4])).audit_events.some(e => e.event_type === 'MOM_SPECIALIST_APPROVED' && e.details.includes(approvalReason)));
  await call('/cases/'+sixth.case.case_id+'/resolve', {}, 409);
  assert.equal(current.run.summary.matched, morning.run.summary.matched);
  assert.deepEqual(current.mom.patterns[0].routed_case_ids, [sixth.case.case_id]);
  assert.match(renderMomPanel(current.mom), /1 later case routed/);
  assert.doesNotMatch(renderMomPanel(current.mom), /Approve specialist/);

  // Old patterns and normal specialist routes stay with their existing owners.
  await inject('WRONG_VERSION');
  assert.equal((await snapshot()).mom.patterns[0].count, 6);
  await call('/demo/reset', {});
  const reset = await call('/orchestrator/prepare', {});
  assert.equal(reset.run.summary.total, 204);
  assert.deepEqual(reset.mom.patterns, []);
  assert.equal(modelCalls, 0);
});

test('another file version forms its own group and approval rejects stale evidence', async t => {
  const {base,stop,dbPath} = await startIsolatedBackend();
  let db;
  t.after(async () => { db?.close(); await stop(); });
  const call = apiFor(base);
  for (let i=0; i<5; i++) await call('/simulation/inject', {type:fixture});
  const [pattern] = (await call(workspace)).mom.patterns;
  assert.equal(pattern.status, 'TESTED_PASS');
  db = new Database(dbPath);
  const distinctRef = 'TEST-NOVEL-V4';
  db.transaction(() => {
    db.prepare(`INSERT INTO ledger_transactions(reference,amount_minor,currency,account_id,transaction_date,direction,expected_settlement_system)
      VALUES (?,4000,'SGD','TEST-ACCT','2026-10-19','OUTBOUND','SETTLEMENT_B')`).run(distinctRef);
    db.prepare(`INSERT INTO settlement_transactions(reference,amount_minor,currency,account_id,transaction_date,direction,source_system,format_version,available_at)
      VALUES (?,4000,'SGD','TEST-ACCT','2026-10-19','OUTBOUND','SETTLEMENT_B','4','09:00')`).run(distinctRef+'~BATCH');
  })();
  await call('/reconciliation/run', {});
  const groups = (await call(workspace)).mom.patterns;
  assert.deepEqual(groups.map(g => [g.scope.format_version,g.count,g.status]),[
    ['4',1,'OBSERVING'], ['3',5,'TESTED_PASS']
  ]);
  assert.notEqual(groups[0].id, pattern.id);
  db.prepare('UPDATE settlement_transactions SET amount_minor = amount_minor + 1 WHERE id = (SELECT settlement_id FROM mom_observations WHERE case_id = ?)')
    .run(pattern.case_ids[0]);
  await call(branch+pattern.id+'/approve', {reason:'Try to approve stale output'}, 409);
  const failed = (await call(workspace)).mom.patterns.find(p => p.id === pattern.id);
  assert.equal(failed.status, 'TESTED_FAIL');
  assert.deepEqual(failed.report.missed_cases,[pattern.case_ids[0]]);
  assert.equal(failed.approval,null);
  assert.doesNotMatch(renderMomPanel({patterns:[failed]}), /Approve specialist/);
});
