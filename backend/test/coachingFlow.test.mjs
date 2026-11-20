import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startIsolatedBackend, requestJson} from './orchestratorHarness.mjs';

test('one synthetic payment auto-matches after approval and clock checkpoints need no AI', async t=>{
 const {base,stop}=await startIsolatedBackend({aiServiceUrl:'http://127.0.0.1:1'});
 t.after(stop);
 const get=path=>requestJson(base+'/api'+path);
 const post=async(path,body={})=>{
  const r=await requestJson(base+'/api'+path,{method:'POST',body});
  assert.equal(r.status,200,JSON.stringify(r.body));return r.body;
 };
 await post('/demo/reset');
 const initial=(await get('/metrics')).body;
 assert.equal(initial.total_ledger_transactions,204);
 assert.equal(initial.exact_matches_reconciled,119);
 await post('/validation/rules/propose',{actor:'DEMO-AGENT',evidence:'synthetic prefix pattern'});
 const rule='/validation/rules/PREFIX-B-V2';
 await post(rule+'/test');
 await post(rule+'/approve',{approver:'DEMO-APPROVER',reason:'scoped, tested'});
 for(const c of (await get('/cases')).body.cases.filter(c=>c.type==='Prefix mismatch'))
  await post('/cases/'+c.case_id+'/resolve',{actor:'DEMO-ANALYST'});
 for(const [clock,waiting] of [['09:15',4],['10:00',0]]){
  const snapshot=await post('/simulation/advance',{to:clock});
  assert.equal(snapshot.current_time,clock);
  const metrics=(await get('/metrics')).body;
  assert.equal(metrics.exact_matches_reconciled+metrics.automatically_resolved_exceptions,175);
  assert.equal((await get('/cases')).body.cases.filter(c=>c.status==='Pending').length,waiting);
  assert.equal((await get('/orchestrator/progress')).body.status,'idle');
 }
 const beforeArrival=(await get('/cases')).body.cases;
 const injected=await post('/simulation/inject',{type:'PREFIX_MISMATCH'});
 assert.equal(injected.case.status,'Resolved');
 const all=(await get('/cases')).body.cases;
 assert.equal(all.length,beforeArrival.length+1);
 assert.deepEqual(all.filter(c=>c.case_id!==injected.case.case_id),beforeArrival);
 assert.equal((await get('/metrics')).body.total_ledger_transactions,205);
 const detail=(await get('/cases/'+injected.case.case_id)).body;
 assert.ok(detail.audit_events.some(e=>e.event_type==='KNOWN_FIX_APPLIED'));
 assert.ok(detail.audit_events.some(e=>e.event_type==='VERIFICATION_PASSED'));
 const blocked=await post('/simulation/inject',{type:'WRONG_VERSION'});
 assert.notEqual(blocked.case.status,'Resolved');
});
