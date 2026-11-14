import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {requestJson, startIsolatedBackend} from './orchestratorHarness.mjs';

const post = body => ({method:'POST',body});

test('Mei Ling gets a saved advisory reply through Express, FastAPI and real MCP', {
  skip:process.env.ROOTSHIFT_DESK_MCP_E2E!=='1' && 'Set ROOTSHIFT_DESK_MCP_E2E=1 with the AI requirements installed',
  timeout:30000,
}, async t => {
  const port=await new Promise((resolve,reject)=>{
    const socket=createServer();
    socket.once('error',reject);
    socket.listen(0,'127.0.0.1',()=>{
      const {port}=socket.address();
      socket.close(error=>error?reject(error):resolve(port));
    });
  });
  const aiUrl='http://127.0.0.1:'+port;
  const child=spawn(process.env.ROOTSHIFT_PYTHON || 'python',
    ['-m','uvicorn','person3_ai.api_service:app','--host','127.0.0.1','--port',String(port)],
    {cwd:fileURLToPath(new URL('../../',import.meta.url)),stdio:['ignore','pipe','pipe']});
  let logs='';
  child.stdout.on('data',part=>{logs=(logs+part).slice(-8000);});
  child.stderr.on('data',part=>{logs=(logs+part).slice(-8000);});
  child.on('error',error=>{logs+=String(error);});
  t.after(async()=>{
    if(child.exitCode!==null || child.signalCode!==null || !child.pid)return;
    const exit=new Promise(resolve=>child.once('exit',resolve));
    child.kill();
    await Promise.race([exit,delay(2000,undefined,{ref:false})]);
    if(child.exitCode===null && child.signalCode===null)child.kill('SIGKILL');
  });
  const until=async predicate=>{
    for(let i=0;i<80;i++){
      const result=await predicate();
      if(result)return result;
      await delay(100);
    }
    assert.fail('Timed out. AI service logs: '+logs);
  };
  await until(async()=>{
    try{return (await requestJson(aiUrl+'/health')).status===200;}
    catch{return false;}
  });
  const {base,stop}=await startIsolatedBackend({aiServiceUrl:aiUrl});
  t.after(stop);
  const api=(route,options)=>requestJson(base+'/api'+route,options);
  const mixed='/cases/CASE-0001';
  assert.equal((await api(mixed+'/investigate/start',post({desk_intent:'unknown'}))).status,400);
  const state=await api('/cases');
  const prefix=state.body.cases.find(item=>item.type==='Prefix mismatch');
  assert.ok(prefix);

  async function ask(path, agents, answer) {
    const before=(await api(path)).body;
    const start=await api(path+'/investigate/start?use_qwen=false',post({
      desk_intent:'prefix_fix',
      ledger:{amount_minor:0}, // Node must ignore client-supplied record evidence.
    }));
    assert.equal(start.status,202);
    assert.equal(start.body.job.desk_intent,'prefix_fix');
    const done=await until(async()=>{
      const {body}=await api(path+'/investigation');
      assert.notEqual(body.job?.status,'failed',body.job?.error);
      return body.job?.status==='done'&&body;
    });
    const report=done.investigation;
    assert.equal(done.job.job_id,start.body.job.job_id);
    assert.match(report.desk_conversation.answer,answer);
    assert.equal(report.desk_conversation.evidence_tool.status,'read');
    assert.deepEqual(report.orchestration.specialists,agents);
    assert.equal(report.orchestration.mode,'rule-based');
    assert.equal(report.execution_authorized,false);
    assert.deepEqual((await api(path+'/investigation')).body,done);
    const after=(await api(path)).body;
    for(const key of ['status','ledger','related_settlements','reviewer','controls']){
      assert.deepEqual(after[key],before[key]);
    }
  }

  await ask(mixed,['reference','amount'],/USD 50\.00 higher.*human review/);
  await ask('/cases/'+prefix.case_id,['reference'],/only difference found.*after approval/);
});
