// Mutating test: only run against a disposable seeded backend, never your working DB.
import assert from 'node:assert/strict';
import {createApi,loadWorkspace} from './api.mjs';
if(process.env.ROOTSHIFT_DISPOSABLE_TEST!=='YES')throw new Error('Requires ROOTSHIFT_DISPOSABLE_TEST=YES and a disposable backend on port 3107.');
const base=process.env.ROOTSHIFT_TEST_API||'http://localhost:3107/api';
const api=createApi(base);
let state=await loadWorkspace(api);
assert.equal(state.cases.length,85);assert.equal(state.metrics.exact_matches_reconciled,119);
const prefix=state.cases.find(c=>c.type==='Prefix mismatch');
const amount=state.cases.find(c=>c.type==='Amount mismatch');
await assert.rejects(()=>api(`/cases/${prefix.id}/resolve`,{}),/Approved prefix/);
await api('/validation/rules/propose',{actor:'PROPOSER'});
const report=await api('/validation/rules/PREFIX-B-V2/test',{});
assert.equal(report.rule.status,'TESTED_PASS');
await api('/validation/rules/PREFIX-B-V2/approve',{approver:'REVIEWER',reason:'All scoped rule controls passed.'});
await api(`/cases/${prefix.id}/resolve`,{rule_approved:true,actor:'REVIEWER'});
await api(`/cases/${amount.id}/review`,{decision:'KEEP_OPEN',reason:'Check source amount',actor:'REVIEWER'});
assert.equal((await api(`/cases/${amount.id}`)).status,'New');
await api(`/cases/${amount.id}/review`,{decision:'ESCALATE',reason:'Amount discrepancy requires review',actor:'REVIEWER'});
await assert.rejects(()=>api(`/cases/${amount.id}/resolve`,{}),/human review/);
// Fresh reads simulate a new page load; state comes from the server, not JS memory.
state=await loadWorkspace(createApi(base));
const saved=state.cases.find(c=>c.id===prefix.id);
assert.equal(saved.status,'Resolved');
assert(saved.events.some(e=>e.type==='VERIFICATION_PASSED'));
assert.equal(state.cases.find(c=>c.id===amount.id).status,'Escalated');
const events=saved.events.length;
await api(`/cases/${prefix.id}/resolve`,{rule_approved:true});
assert.equal((await api(`/cases/${prefix.id}`)).audit_events.length,events);
await api('/simulation/advance',{to:'09:15'});
state=await loadWorkspace(api);
const late=state.cases.filter(c=>c.type==='Delayed settlement');
assert.equal(late.filter(c=>c.status==='Resolved').length,16);
assert.equal(late.filter(c=>c.status==='Pending').length,4);
assert.ok(late.filter(c=>c.status==='Resolved').every(c=>
 c.events.some(e=>e.actor==='ROOTSHIFT_RECHECK'&&e.type==='AUTOMATIC_RESOLUTION')&&
 c.events.some(e=>e.type==='VERIFICATION_PASSED')));
await api('/simulation/advance',{to:'10:00'});
state=await loadWorkspace(api);
assert.equal(state.cases.filter(c=>c.type==='Delayed settlement'&&c.status==='Escalated').length,4);
const mixed=state.cases.find(c=>c.l.reference==='TRX38304646');
assert.equal(mixed.status,'New');
assert.equal(mixed.raw.controls.automatic_resolution_allowed,false);
assert.equal(mixed.settlements[0].amount_minor-mixed.l.amount_minor,5000);
console.log('PASS: real API loading, approval gating, validation, resolution, review, fresh-load persistence, idempotency and delayed settlement.');
