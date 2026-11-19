import assert from 'node:assert/strict';
import {createApi,adaptCase,loadDeskWorkspace,loadWorkspace} from './api.mjs';
const raw={case_id:'CASE-1',type:'Amount mismatch',status:'New',ledger:{id:1,reference:'X',amount_minor:100,currency:'SGD',account_id:'A',transaction_date:'2026-10-19'},related_settlements:[{id:2,account_id:'A',transaction_date:'2026-10-19',format_version:2}],audit_events:[{actor:'SYSTEM',event_time:'09:00',details:'Detected'}]};
const c=adaptCase(raw);assert.equal(c.l.account_token,'A');assert.equal(c.settlements[0].format_version,'2');assert.equal(c.events[0].actor,'SYSTEM');
const calls=[];
const api=createApi('http://test/api',async(url,options)=>{calls.push({url,options});return {ok:true,json:async()=>({saved:true})};});
await api('/cases/CASE-1/review',{decision:'KEEP_OPEN',reason:'Investigate'});
assert.equal(calls[0].options.method,'POST');assert.equal(JSON.parse(calls[0].options.body).decision,'KEEP_OPEN');
const bad=createApi('',async()=>({ok:false,status:409,json:async()=>({error:'Match blocked'})}));await assert.rejects(()=>bad('/resolve',{}),/Match blocked/);
const offline=createApi('',async()=>{throw new TypeError('fetch failed')});await assert.rejects(()=>offline('/cases'),/Cannot reach the backend/);
const state=await loadWorkspace(async path=>path==='/cases'?{cases:[{case_id:'CASE-1'}]}:path==='/metrics'?{simulation_time:'09:00'}:raw);
assert.equal(state.cases[0].id,'CASE-1');assert.equal(state.metrics.simulation_time,'09:00');
console.log('PASS: API mapping, review payload, server rejection, offline error and workspace loading.');

const deskCalls=[];
const deskApi=async(path,body)=>{
 deskCalls.push([path,body]);
 return {cases:[raw],metrics:{simulation_time:'09:00'},run:{summary:{matched:119}},ruleEntries:[],ruleEvents:[],testReport:null};
};
assert.equal((await loadDeskWorkspace(deskApi,true)).run.summary.matched,119);
assert.equal((await loadDeskWorkspace(deskApi)).cases[0].id,'CASE-1');
assert.deepEqual(deskCalls,[['/orchestrator/prepare',{}],['/orchestrator/workspace',undefined]]);
