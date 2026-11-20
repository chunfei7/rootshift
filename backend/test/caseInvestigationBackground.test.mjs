import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {requestJson, startIsolatedBackend} from './orchestratorHarness.mjs';

const id = 'CASE-0001';
const path = '/api/cases/' + id;
const POST = {method:'POST', body:{}};

test('case background jobs outlive the synchronous timeout, resume, and save only current evidence', {timeout:30000}, async t => {
  const calls = [];
  const ai = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({
      request, url:req.url,
      finish(status=200, body) {
        res.writeHead(status, {'Content-Type':'application/json'});
        res.end(JSON.stringify(body ?? {
          case_id: request.case_id,
          ai_report: {ai_enabled:true},
          orchestration: {mode:'qwen-agent', specialists:['reference','amount']},
          requires_human_review: true,
          execution_authorized: true, // backend must never save authority from AI
          proposed_action: 'ESCALATE_ANALYST',
        }));
      },
    });
  });
  await new Promise(resolve => ai.listen(0, '127.0.0.1', resolve));
  t.after(() => { ai.closeAllConnections(); return new Promise(resolve => ai.close(resolve)); });

  const {base, stop} = await startIsolatedBackend({
    aiServiceUrl: 'http://127.0.0.1:' + ai.address().port,
    env: {AI_TIMEOUT_MS:'100', AI_CASE_JOB_TIMEOUT_MS:'2000'},
  });
  t.after(stop);
  const api = (route, options) => requestJson(base+route, options);
  const start = (query='') => api(path+'/investigate/start'+query, POST);
  const read = async () => (await api(path+'/investigation')).body;
  const countAudit = async () => (await api(path+'/audit')).body.audit_events.filter(e=>e.event_type==='AI_INVESTIGATION').length;
  const waitFor = async predicate => {
    for (let n=0; n<100; n++) {
      const found = await predicate();
      if (found) return found;
      await delay(30);
    }
    assert.fail('Timed out waiting for the test condition');
  };

  assert.deepEqual(await read(), {investigation:null, job:null});
  assert.equal((await api('/api/cases/unknown/investigate/start', POST)).status,404);
  const first = await start();
  assert.equal(first.status,202);
  assert.equal(first.body.job.status,'running');
  assert.deepEqual(await start(),first);
  assert.equal((await start('?use_qwen=false')).status,409);
  await waitFor(()=>calls.length===1);
  await delay(200); // twice the synchronous limit
  assert.deepEqual(await read(),{investigation:null, job:first.body.job});
  assert.equal(calls[0].url,'/investigate?use_qwen=true');
  assert.equal(calls[0].request.ledger.reference,'TRX38304646');
  assert.equal(calls[0].request.related_settlements[0].amount_minor-calls[0].request.ledger.amount_minor,5000);
  calls[0].finish();
  const done = await waitFor(async()=>{ const state=await read(); return state.job?.status==='done'&&state; });
  assert.equal(done.job.job_id,first.body.job.job_id);
  assert.equal(done.investigation.execution_authorized,false);
  assert.deepEqual(done.investigation.orchestration.specialists,['reference','amount']);
  assert.equal(done.investigation.proposed_action,'ESCALATE_ANALYST');
  assert.equal((await api(path)).body.status,'New');
  assert.equal(await countAudit(),1);
  assert.deepEqual(await read(),done);
  assert.equal(await countAudit(),1);

  await start();
  await waitFor(()=>calls.length===2);
  calls[1].finish(503,{detail:'Simulated service outage'});
  const failed = await waitFor(async()=>{ const state=await read(); return state.job?.status==='failed'&&state; });
  assert.match(failed.job.error,/Simulated service outage/);
  assert.deepEqual(failed.investigation,done.investigation);
  assert.equal(await countAudit(),1);

  await start();
  await waitFor(()=>calls.length===3);
  const timedOut = await waitFor(async()=>{ const state=await read(); return state.job?.status==='failed'&&state; });
  assert.match(timedOut.job.error,/took too long/i);
  assert.deepEqual(timedOut.investigation,done.investigation);
  assert.equal(await countAudit(),1);

  await start();
  await waitFor(()=>calls.length===4);
  assert.equal((await api('/api/simulation/advance',{method:'POST',body:{to:'09:15'}})).status,200);
  calls[3].finish();
  const unchanged = await waitFor(async()=>{ const state=await read(); return state.job?.status==='done'&&state; });
  assert.equal(unchanged.investigation.case_id,'CASE-0001');
  assert.equal(await countAudit(),2);

  await start();
  await waitFor(()=>calls.length===5);
  await api('/api/demo/reset',POST);
  calls[4].finish(); // late completion from the previous demo must never persist
  assert.deepEqual(await read(),{investigation:null, job:null});
  assert.equal(await countAudit(),0);

  const retry = await start();
  await waitFor(()=>calls.length===6);
  calls[5].finish(200,{case_id:'another-case',ai_report:{ai_enabled:true}});
  const invalid = await waitFor(async()=>{ const state=await read(); return state.job?.status==='failed'&&state; });
  assert.equal(invalid.job.job_id,retry.body.job.job_id);
  assert.match(invalid.job.error,/invalid case report/i);
  assert.equal(invalid.investigation,null);
  assert.equal(await countAudit(),0);

  const cases = (await api('/api/cases')).body.cases;
  const late = cases.find(c=>c.type==='Delayed settlement').case_id;
  const latePath = '/api/cases/' + late;
  await api(latePath+'/investigate/start', POST);
  await waitFor(()=>calls.length===7);
  calls[6].finish();
  const readLate = async () => (await api(latePath+'/investigation')).body;
  await waitFor(async()=> (await readLate()).job?.status==='done');
  assert.ok((await readLate()).investigation);
  assert.equal((await api('/api/simulation/advance',{method:'POST',body:{to:'09:15'}})).status,200);
  assert.deepEqual(await readLate(),{investigation:null,job:null});

});
