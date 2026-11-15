import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readCaseInvestigation} from './case-investigation.mjs';

const report = {case_id:'CASE-0001',ai_report:{ai_enabled:true}};
const running = {job_id:'qa',status:'running'};
const done = {...running,status:'done'};
const failed = {...running,status:'failed',error:'Simulated service outage'};
const idle = {investigation:null,job:null};
const wait = async()=>{};

function setup(...responses){
  const calls=[];
  const api=async(path,body)=>{
    calls.push([path,body===undefined?'GET':'POST']);
    assert.ok(responses.length,'Unexpected request: '+path);
    return responses.shift();
  };
  return {api,calls};
}

test('explicit request starts a job and polls until the saved report is ready', async()=>{
  const {api,calls}=setup(idle,{job:running},{...idle,job:running},{investigation:report,job:done});
  const states=[];
  const result=await readCaseInvestigation(api,'CASE-0001',{force:true,wait,onStatus:s=>states.push(s.job?.status)});
  assert.equal(result.investigation,report);
  assert.deepEqual(states,[undefined,'running','running','done']);
  assert.deepEqual(calls,[
    ['/cases/CASE-0001/investigation','GET'],
    ['/cases/CASE-0001/investigate/start','POST'],
    ['/cases/CASE-0001/investigation','GET'],
    ['/cases/CASE-0001/investigation','GET'],
  ]);
});

test('reopening a case rejoins the active job without a second POST', async()=>{
  const {api,calls}=setup({...idle,job:running},{investigation:report,job:done});
  assert.equal((await readCaseInvestigation(api,'CASE-0001',{wait})).investigation,report);
  assert.ok(calls.every(([,method])=>method==='GET'));
});

test('opening a case uses the saved report without asking Qwen, unless it was explicitly requested', async()=>{
  const state={investigation:report,job:null};
  const {api,calls}=setup(state);
  assert.equal(await readCaseInvestigation(api,'CASE-0001',{auto:true,wait}),state);
  assert.equal(calls.length,1);
});

test('terminal failure keeps the last report and does not silently retry', async()=>{
  const state={investigation:report,job:failed};
  const {api,calls}=setup(state);
  assert.equal(await readCaseInvestigation(api,'CASE-0001',{auto:true,wait}),state);
  assert.equal(calls.length,1);
});

test('clock reset or backend restart shows an interrupted job instead of a false success', async()=>{
  const {api}=setup({...idle,job:running},idle);
  await assert.rejects(readCaseInvestigation(api,'CASE-0001',{wait}),/interrupted or replaced/);
});

test('invalidated client stops polling without touching the server job', async()=>{
  let current=true;
  const {api,calls}=setup({...idle,job:running});
  const result=await readCaseInvestigation(api,'CASE-0001',{isCurrent:()=>current,wait:async()=>{current=false;}});
  assert.equal(result,undefined);
  assert.equal(calls.length,1);
});

test('desk question submits only a fixed intent and returns a saved conversation', async()=>{
  const requests=[];
  const deskRunning={...running,desk_intent:'prefix_fix'};
  const investigation={...report,desk_conversation:{intent:'prefix_fix',answer:'Human review required.'}};
  const responses=[idle,{job:deskRunning},{job:{...deskRunning,status:'done'},investigation}];
  const result=await readCaseInvestigation(async(path,body)=>{
    requests.push({path,body});
    return responses.shift();
  },'CASE-0001',{force:true,deskIntent:'prefix_fix',wait});
  assert.deepEqual(requests[1],{path:'/cases/CASE-0001/investigate/start',body:{desk_intent:'prefix_fix'}});
  assert.deepEqual(result.investigation,investigation);
});

test('a normal running investigation is not mistaken for a desk answer', async()=>{
  const {api,calls}=setup({...idle,job:running});
  await assert.rejects(readCaseInvestigation(api,'CASE-0001',{force:true,deskIntent:'prefix_fix',wait}),/Another investigation/);
  assert.equal(calls.length,1);
});
