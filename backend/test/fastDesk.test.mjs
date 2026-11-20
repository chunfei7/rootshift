import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {performance} from 'node:perf_hooks';
import {startIsolatedBackend, requestJson} from './orchestratorHarness.mjs';
import {sharedPrefixScope} from '../services/deskRules.js';
import {assertOrchestratorRun} from '../../validation/orchestratorContract.mjs';

test('a prefix proposal only comes from consistent scope and matching money fields', () => {
 const ledger = {reference:'XYZ', expected_settlement_system:'SETTLEMENT_B', amount_minor:10000,
  currency:'USD', account_id:'123', transaction_date:'2026-10-19', direction:'IN'};
 const settlement = {...ledger, reference:'OCBC-XYZ', source_system:'SETTLEMENT_B', format_version:2};
 const sample = {ledger, related_settlements:[settlement]};
 assert.equal(sharedPrefixScope([sample]).format_version,'2');
 assert.equal(sharedPrefixScope([sample]).prefix,'OCBC-');
 assert.equal(sharedPrefixScope([]),null);
 assert.equal(sharedPrefixScope([sample,{...sample,related_settlements:[{...settlement,format_version:1}]}]),null);
 assert.equal(sharedPrefixScope([{...sample,related_settlements:[{...settlement,amount_minor:15000}]}]),null);
 assert.equal(sharedPrefixScope([{...sample,related_settlements:[settlement,settlement]}]),null);
});

test('desk, fix, approvals, bulk links and checkpoints work without any model requests',async t=>{
 let calls=0;
 const fakeAI=createServer((_req,res)=>{calls++;res.writeHead(503).end();});
 await new Promise(resolve=>fakeAI.listen(0,'127.0.0.1',resolve));
 t.after(()=>{fakeAI.closeAllConnections();fakeAI.close();});
 const {base,stop}=await startIsolatedBackend({aiServiceUrl:'http://127.0.0.1:'+fakeAI.address().port});
 t.after(stop);
 const timings=[];
 async function api(path,body,expected=200){
  const started=performance.now();
  const response=await requestJson(base+'/api'+path,body===undefined?{}:{method:'POST',body});
  assert.equal(response.status,expected,JSON.stringify(response.body));
  timings.push([path,Math.round(performance.now()-started)]);
  return response.body;
 }
 const snapshot=()=>api('/orchestrator/workspace');
 const prepare=()=>api('/orchestrator/prepare',{});
 const rule='/validation/rules/PREFIX-B-V2';
 const config={approver:'DEMO-APPROVER',reason:'I reviewed the evidence and passed tests'};
 assert.equal((await snapshot()).run,null);
 const morning=await prepare();
 assert.deepEqual(morning.run.summary,{total:204,matched:119,known_fix:0,waiting:20,needs_person:65});
 assert.equal(morning.run.mode,'rule-based');
 assert.equal(morning.run.ai.qwen_investigated,0);
 assert.equal(morning.ruleEntries.find(e=>e.rule_id==='PREFIX-B-V2').status,'TESTED_PASS');
 assert.equal(morning.testReport.result.challenges.passed,15);
 assert.equal(morning.testReport.result.replay.newly_matched,40);
 assert.equal(morning.testReport.result.replay.candidate.wrong_matches,0);
 assert.deepEqual(await prepare(),morning,'preparation does not duplicate proposals or audit entries');
 const list=await api('/cases');
 for (const c of morning.cases) {
  assert.deepEqual(list.cases.find(row=>row.case_id===c.case_id).risk,c.risk);
 }
 const mixed=morning.run.cases.find(c=>c.case_id==='CASE-0001');
 assert.deepEqual(mixed.specialists,['reference','amount']);
 assertOrchestratorRun(morning.run,{expectedTotal:204,expectedCaseCount:85,mixedLedgerId:[mixed.ledger_id,'L0201','L0202','L0203','L0204']});
 assert.match(mixed.decision_draft.reason,/USD 50\.00/);
 assert.match(mixed.decision_draft.draft_query,/confirm the amount and reference/);
 assert.equal(mixed.risk.level,'high');
 const mixedDetail=morning.cases.find(c=>c.case_id===mixed.case_id);
 const handoffs=mixedDetail.audit_events.filter(e=>e.event_type==='AGENT_HANDOFF');
 assert.equal(handoffs.length,mixed.handoffs.length);
 assert.ok(handoffs.every(e=>e.actor==='SYSTEM'),'rules-only audit must not be attributed to AI');
 assert.ok(morning.cases.filter(c=>c.type==='Amount mismatch').every(c=>c.risk.level==='High'),'every amount mismatch goes to a person');
 const prefix=morning.cases.filter(c=>c.type==='Prefix mismatch').map(c=>c.case_id);
 const group='/cases/batch/resolve-prefix';
 const attempted=await api(group,{case_ids:[prefix[0],'CASE-0001']});
 assert.equal(attempted.saved.length,0,'test pass alone never authorizes linking');
 assert.equal(attempted.failures.length,2);
 await api(rule+'/approve',{...config,approver:'ROOTSHIFT-RULES'},400);
 await api(rule+'/approve',config);
 const applied=await api(group,{case_ids:[...prefix,'CASE-0001']});
 assert.equal(applied.saved.length,40);
 assert.deepEqual(applied.failures,[{id:'CASE-0001',error:'Not a prefix mismatch case.'}]);
 const linked=await snapshot();
 assert.equal(linked.run.summary.known_fix,40);
 assert.equal(linked.run.summary.matched+linked.run.summary.known_fix,159);
 const flagged=linked.cases.filter(c=>c.spot_check);
 assert.deepEqual(flagged.map(c=>c.case_id),prefix.filter((_,i)=>(i+1)%10===0));
 assert.ok(flagged.every(c=>c.spot_check.status==='pending'));
 for(const c of flagged) {
  assert.deepEqual(linked.run.cases.find(row=>row.case_id===c.case_id).spot_check,c.spot_check);
 }
 const events=linked.cases.filter(c=>prefix.includes(c.case_id)).flatMap(c=>c.audit_events);
 const batchIds=new Set(events.filter(e=>e.event_type==='AUTOMATIC_RESOLUTION').map(e=>e.details.match(/Batch (APPLY-[a-f0-9]+)\./)?.[1]));
 assert.equal(batchIds.size,1);
 assert.ok([...batchIds][0]);
 assert.equal(events.filter(e=>e.event_type==='VERIFICATION_PASSED').length,40);

 const amount=linked.run.cases.find(c=>c.type==='Amount mismatch');
 const saved=await api('/cases/batch/review',{reviews:[{id:mixed.case_id,decision:'ESCALATE',reason:mixed.decision_draft.reason},
  {id:amount.case_id,decision:'KEEP_OPEN',reason:'Analyst will investigate'},{id:prefix[0],decision:'ESCALATE',reason:'Invalid change'}]});
 assert.deepEqual(saved.saved,[mixed.case_id,amount.case_id]);
 assert.equal(saved.failures.length,1);
 const review=(await snapshot()).cases.find(c=>c.case_id===mixed.case_id);
 assert.equal(review.status,'Escalated');
 assert.ok(review.audit_events.some(e=>e.event_type==='HUMAN_REVIEW'&&e.actor==='DEMO-ANALYST'));
 for(const [to,waiting] of [['09:15',4],['10:00',0]]){
  await api('/simulation/advance',{to});
  const live=await snapshot();
  assert.equal(live.run.summary.matched+live.run.summary.known_fix,175);
  assert.equal(live.run.summary.waiting,waiting);
 }
 const arrival=await api('/simulation/inject',{type:'PREFIX_MISMATCH'});
 assert.equal(arrival.case.status,'Resolved');
 assert.equal((await snapshot()).run.summary.total,205);
 const confirmed=flagged[0].case_id, problem=flagged[1].case_id;
 await api('/cases/'+confirmed+'/spot-check',{actor:'DEMO-ANALYST',result:'confirmed'});
 await api('/cases/'+problem+'/spot-check',{actor:'DEMO-ANALYST',result:'problem',note:'Demo spot-check'});
 const afterSpotCheck=await snapshot();
 assert.equal(afterSpotCheck.cases.find(c=>c.case_id===confirmed).spot_check.status,'confirmed');
 assert.equal(afterSpotCheck.cases.find(c=>c.case_id===problem).spot_check.status,'problem');
 assert.equal(afterSpotCheck.run.summary.known_fix,41,'suspending the rule does not undo past links');
 assert.equal(afterSpotCheck.ruleEntries.find(e=>e.rule_id==='PREFIX-B-V2').status,'REVOKED');
 const paused=await api('/simulation/inject',{type:'PREFIX_MISMATCH'});
 assert.notEqual(paused.case.status,'Resolved','spot-check suspension blocks future auto-matches');
 assert.equal(calls,0);
 await api('/demo/reset',{});
 const reset=await prepare();
 assert.equal(reset.run.summary.total,204);
 assert.equal(reset.ruleEntries.find(e=>e.rule_id==='PREFIX-B-V2').status,'TESTED_PASS');
 t.diagnostic(timings.map(([p,ms])=>`${p} ${ms} ms`).join(' | '));
});
