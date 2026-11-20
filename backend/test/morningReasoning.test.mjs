import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { requestJson, startIsolatedBackend } from './orchestratorHarness.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
    // These tests cover a full live review: no saved findings are loaded.
    env:{ROOTSHIFT_MORNING_AI:'on',ROOTSHIFT_MORNING_LIVE:'all',ROOTSHIFT_MORNING_SAVED_FILE:join(tmpdir(),'rootshift-no-saved-review.json')},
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

// A provider that reviews every case it is sent, or loses the job when told to.
async function reviewer(t) {
  const state = {starts:[], lose:false};
  const server = createServer(async (req,res) => {
    const url = new URL(req.url,'http://127.0.0.1');
    const reply = (code,data) => res.writeHead(code,{'Content-Type':'application/json'}).end(JSON.stringify(data));
    if (url.pathname === '/orchestrate-batch/start') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      state.starts.push(JSON.parse(Buffer.concat(chunks)).cases);
      return reply(200,{job_id:'review',status:'running',total:state.starts.at(-1).length});
    }
    if (url.pathname === '/orchestrate-batch/jobs/review') {
      if (state.lose) return reply(404,{detail:'Job lost'});
      const completed = state.starts.at(-1).map(c => ({
        case_id:c.case_id, mode:'qwen-agent', ai_explanation:'Qwen looked at '+c.case_id+' in run '+state.starts.length+'.',
        orchestrator:{ai:true,choice:'amount',rules_check:'agreed'}, specialists:['amount'],
        handoffs:[{from:'orchestrator',to:'amount',message:'Check it'}], trace:[],
      }));
      return reply(200,{status:'done',done:completed.length,completed,result:{cases:completed}});
    }
    return reply(404,{detail:'Unknown test route'});
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => {server.closeAllConnections();server.close();});
  return {state, url:'http://127.0.0.1:'+server.address().port};
}

test('a saved review is shown at once, labelled, and only a small sample goes to Qwen live', async t => {
  const dir = mkdtempSync(join(tmpdir(),'rootshift-saved-review-'));
  t.after(() => rmSync(dir,{force:true,recursive:true}));
  const file = join(dir,'morning-saved.json');
  const ai = await reviewer(t);
  const start = async env => {
    const backend = await startIsolatedBackend({aiServiceUrl:ai.url,
      env:{ROOTSHIFT_MORNING_AI:'on',ROOTSHIFT_MORNING_SAVED_FILE:file,...env}});
    t.after(backend.stop);
    const api = async (path,body) => {
      const response = await requestJson(backend.base+'/api/'+path, body === undefined ? {} : {method:'POST',body});
      assert.equal(response.status,200,JSON.stringify(response.body));
      return response.body;
    };
    return {backend,api};
  };

  // 1. No saved file yet: every case goes to Qwen, and the finished review is saved.
  const first = await start({});
  await first.api(prepare,{});
  const full = await until(async()=>{const s=await first.api(progress);return s.status==='done'&&s;});
  assert.equal(ai.state.starts[0].length,85);
  assert.deepEqual([full.done,full.live_total,full.live_done,full.saved],[85,85,85,0]);
  execFileSync(process.execPath,[fileURLToPath(new URL('../saveMorningReview.mjs',import.meta.url))],
    {env:{...process.env,ROOTSHIFT_DB_PATH:first.backend.dbPath,ROOTSHIFT_MORNING_SAVED_FILE:file},stdio:'pipe'});
  assert.equal(Object.keys(JSON.parse(readFileSync(file,'utf8')).rows).length,85);
  await first.backend.stop();

  // 2. A fresh demo: 75 saved findings appear straight away and 10 cases go to Qwen live.
  const second = await start({});
  const opened = await second.api(prepare,{});
  assert.deepEqual([opened.morning_ai.total,opened.morning_ai.live_total,opened.morning_ai.saved],[85,10,75]);
  const done = await until(async()=>{const s=await second.api(progress);return s.status==='done'&&s;});
  assert.deepEqual([done.done,done.live_done,done.saved],[85,10,75]);
  const sample = ai.state.starts[1];
  assert.equal(sample.length,10);
  assert.ok(new Set(sample.map(c=>c.type)).size >= 3,'the live sample covers several kinds of problem');
  const desk = await second.api(workspace);
  const liveIds = new Set(sample.map(c=>c.case_id));
  const reviewed = desk.run.cases.filter(c=>c.morning_ai);
  assert.equal(reviewed.length,85);
  for (const c of reviewed) {
    assert.equal(Boolean(c.morning_ai.saved),!liveIds.has(c.case_id),c.case_id);
    assert.match(c.morning_ai.ai_explanation,liveIds.has(c.case_id)?/in run 2\./:/in run 1\./);
  }
  const savedCase = desk.cases.find(c=>!liveIds.has(c.case_id));
  const events = savedCase.audit_events.filter(e=>e.event_type==='MORNING_AI_REVIEW');
  assert.equal(events.length,1);
  assert.match(events[0].details,/^Saved Qwen advisory review shown/);
  // A decision still hides the finding, saved or not.
  await second.api('cases/batch/review',{reviews:[{id:savedCase.case_id,decision:'ESCALATE',reason:'Checked by a person'}]});
  assert.equal((await second.api(workspace)).run.cases.find(c=>c.case_id===savedCase.case_id).morning_ai,undefined);
  await second.backend.stop();

  // 3. Qwen goes away mid-run: the live sample falls back to its saved findings.
  ai.state.lose = true;
  const third = await start({ROOTSHIFT_MORNING_LIVE:'4'});
  await third.api(prepare,{});
  const fallback = await until(async()=>{const s=await third.api(progress);return s.status!=='queued'&&s.status!=='running'&&s;});
  assert.equal(ai.state.starts[2].length,4);
  assert.deepEqual([fallback.status,fallback.done,fallback.live_done,fallback.saved],['done',85,0,85]);
});
