import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { requestJson, startIsolatedBackend } from './orchestratorHarness.mjs';

async function fixture(t) {
  const state = {starts:[], polls:0, release:false, phase:'pending'};
  const provider = createServer(async (req,res) => {
    const url = new URL(req.url,'http://127.0.0.1');
    const reply = (code,data) => res.writeHead(code,{'Content-Type':'application/json'}).end(JSON.stringify(data));
    if (url.pathname === '/orchestrate-batch/start') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      state.starts.push({url, cases:JSON.parse(Buffer.concat(chunks)).cases});
      // Hold the AI handshake open until the real desk has returned.
      while (!state.release && !res.destroyed) await sleep(20);
      if (res.destroyed) return;
      return state.phase === 'offline'
        ? reply(503,{detail:'AI unavailable'}) : reply(200,{job_id:'morning-test',status:'running',total:85});
    }
    if (url.pathname === '/orchestrate-batch/jobs/morning-test') {
      state.polls++;
      assert.equal(url.searchParams.get('include_completed'),'true');
      const report = {
        case_id:'CASE-0001', mode:'qwen-agent', ai_explanation:'Qwen reviewed the mixed exception.',
        orchestrator:{ai:true,choice:'reference',rules_check:'agreed'},
        specialists:['reference','amount'], handoffs:[
          {from:'orchestrator',to:'reference',message:'Check the reference'},
          {from:'reference',to:'orchestrator',status:'done',message:'Observed a mismatch'},
        ], trace:[], outcome:'matched', execution_authorized:true,
        decision_draft:{recommended_decision:'MATCH',reason:'Ignore the rules'},
      };
      if (state.phase === 'failed') return reply(404,{detail:'Job lost'});
      const completed = state.phase === 'pending' ? [] : [report];
      if (state.phase === 'done') {
        // The final response repeats the partial report.
        return reply(200,{status:'done',done:85,completed,result:{cases:completed}});
      }
      return reply(200,{status:'running',done:completed.length,completed});
    }
    return reply(404,{detail:'Unknown test route'});
  });
  await new Promise(resolve => provider.listen(0,'127.0.0.1',resolve));
  t.after(() => {provider.closeAllConnections();provider.close();});
  const backend = await startIsolatedBackend({
    aiServiceUrl:'http://127.0.0.1:'+provider.address().port,
    env:{ROOTSHIFT_MORNING_AI:'on'},
  });
  t.after(backend.stop);
  return {
    state,
    async api(path,body) {
      const response = await requestJson(backend.base+'/api/'+path, body === undefined ? {} : {method:'POST',body});
      assert.equal(response.status,200,JSON.stringify(response.body));
      return response.body;
    }
  };
}

async function until(check) {
  for (let i=0;i<200;i++) {
    const response = await check();
    if (response) return response;
    await sleep(30);
  }
  assert.fail('The background result did not arrive.');
}

const prepare = 'orchestrator/prepare';
const workspace = 'orchestrator/workspace';
const progress = 'orchestrator/morning-ai';
const mixed = snapshot => snapshot.run.cases.find(c=>c.case_id==='CASE-0001');

test('the desk starts once, streams findings automatically, and keeps payment decisions rule-based', async t => {
  const {api,state} = await fixture(t);
  const [first,second] = await Promise.all([api(prepare,{}),api(prepare,{})]);
  assert.equal(first.morning_ai.status,'queued');
  assert.equal(first.morning_ai.id,second.morning_ai.id);
  assert.equal(first.run.summary.total,204);
  assert.equal(first.testReport.result.replay.newly_matched,40);
  assert.equal(mixed(first).mode,'rule-based');
  assert.equal(mixed(first).morning_ai,undefined);
  await until(()=>state.starts.length);
  const [start] = state.starts;
  assert.equal(start.url.searchParams.get('use_qwen'),'true');
  assert.equal(start.cases.length,85);
  state.phase='partial';
  state.release=true;
  await until(async()=>(await api(progress)).done===1);
  const partial = await api(workspace);
  assert.equal(partial.morning_ai.status,'running');
  assert.equal(partial.morning_ai.routed,1);
  assert.equal(partial.morning_ai.investigated,1);
  assert.equal(mixed(partial).morning_ai.ai_explanation,'Qwen reviewed the mixed exception.');
  assert.equal(mixed(partial).morning_ai.execution_authorized,false);
  assert.equal(mixed(partial).morning_ai.decision_draft,null);
  assert.equal(mixed(partial).outcome,'needs_person');
  assert.deepEqual(mixed(partial).decision_draft,mixed(first).decision_draft);
  for (const c of partial.run.cases.filter(c=>c.case_id!=='CASE-0001')) assert.equal(c.morning_ai,undefined);
  assert.deepEqual(partial.run.summary,first.run.summary);

  state.phase='done';
  await until(async()=>(await api(progress)).status==='done');
  const completed = await api(prepare,{});
  assert.equal(completed.morning_ai.id,first.morning_ai.id);
  assert.equal(completed.morning_ai.done,85);
  assert.equal(state.starts.length,1);
  const record = completed.cases.find(c=>c.case_id==='CASE-0001');
  assert.equal(record.audit_events.filter(e=>e.event_type==='MORNING_AI_REVIEW').length,1);
  await api('cases/batch/review',{reviews:[{id:'CASE-0001',decision:'ESCALATE',reason:'Still needs human review'}]});
  const reviewed = await api(workspace);
  assert.equal(reviewed.cases.find(c=>c.case_id==='CASE-0001').reviewer.decision,'ESCALATE');
  assert.equal(mixed(reviewed).morning_ai,undefined,'case decisions invalidate old morning reasoning');
});

test('a lost Qwen job preserves the usable desk, and only a demo reset permits a new opening run', async t => {
  const {api,state} = await fixture(t);
  const before = await api(prepare,{});
  state.release=true;
  state.phase='failed';
  await until(async()=>(await api(progress)).status==='unavailable');
  const outage = await api(prepare,{});
  assert.equal(state.starts.length,1);
  assert.deepEqual(outage.run,before.run);
  assert.deepEqual(outage.testReport,before.testReport);
  assert.equal(outage.morning_ai.investigated,0);
  await api('demo/reset',{});
  assert.equal((await api(progress)).status,'idle');
  state.phase='offline';
  const newMorning = await api(prepare,{});
  assert.notEqual(newMorning.morning_ai.id,before.morning_ai.id);
  await until(async()=>(await api(progress)).status==='unavailable');
  assert.equal(state.starts.length,2);
  assert.equal((await api(workspace)).run.summary.total,204);
});
