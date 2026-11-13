if(!process.env.ROOTSHIFT_DB_PATH)throw new Error('Run through integration.test.mjs; a disposable database is required.');
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import db from '../database.js';
import {seedDemoData} from '../seed.js';
import {validationService as v,syncValidation,executionDecision,injectOperational} from '../services/operationalValidation.js';
import {getCases,getCaseById,resolveCase,advanceSimulation,runReconciliation} from '../services/reconciliationService.js';
import {investigateCase,getSavedInvestigation,investigateRootCause,getSavedRootCause} from '../services/aiInvestigationService.js';
seedDemoData();syncValidation();
const id='PREFIX-B-V2';
const prefix=getCases().find(c=>c.type==='Prefix mismatch').case_id;
assert.throws(()=>resolveCase(prefix,{rule_approved:true}),/Approved prefix/);
v.propose(null,'PROPOSER','test evidence');assert.equal(v.testRule(id).rule.status,'TESTED_PASS');
v.approve(id,{approver:'REVIEWER',reason:'Tests passed'});
assert.equal(getCaseById(prefix).controls.automatic_resolution_allowed,true);
const child=spawnSync(process.execPath,['--input-type=module','-e',"import {activeRule} from './backend/services/operationalValidation.js'; if(activeRule().id!=='PREFIX-B-V2')process.exit(1)"],{cwd:new URL('../../',import.meta.url),encoding:'utf8'});
assert.equal(child.status,0,child.stderr);
assert.equal(resolveCase(prefix,{}).status,'Resolved');
v.revoke(id,{reviewer:'REVIEWER',reason:'Test revoke'});
const next=getCases().find(c=>c.type==='Prefix mismatch'&&c.status!=='Resolved').case_id;
assert.throws(()=>resolveCase(next,{rule_approved:true}),/Approved prefix/);
assert.equal(getCaseById(next).controls.automatic_resolution_allowed,false);
// A test result cannot authorise a new snapshot.
v.propose(null,'PROPOSER');v.testRule(id);advanceSimulation('09:15');syncValidation();
assert.throws(()=>v.approve(id,{approver:'REVIEWER',reason:'old result'}),/Data changed/);
const replay=v.testRule(id);assert.equal(replay.replay.candidate.matched,175);
assert.equal(v.settlements.length,201);v.approve(id,{approver:'REVIEWER',reason:'Retested current snapshot'});
// Self-healing: at 09:15 the recheck links, verifies and closes every delayed case whose settlement arrived.
const arrivals=getCases().filter(c=>c.type==='Delayed settlement');
assert.equal(arrivals.filter(c=>c.status==='Resolved').length,16);
assert.equal(arrivals.filter(c=>c.status==='Pending').length,4);
assert.equal(arrivals.filter(c=>c.status==='Ready for review').length,0);
const healed=getCaseById(arrivals.find(c=>c.status==='Resolved').case_id);
assert.equal(healed.resolution,'DELAYED_SETTLEMENT_LINKED');
assert.deepEqual(healed.audit_events.map(e=>e.event_type),['CASE_CREATED','RECHECK_STARTED','AUTOMATIC_RESOLUTION','VERIFICATION_PASSED']);
assert.equal(healed.audit_events.find(e=>e.event_type==='AUTOMATIC_RESOLUTION').actor,'ROOTSHIFT_RECHECK');
// Real injections become operational cases and enter the same validation snapshot.
const injected=injectOperational('AMOUNT_MISMATCH');runReconciliation();syncValidation();
assert.equal(v.ledger.length,201);assert(getCases().some(c=>c.ledger_reference===injected.ledger[0].reference));
// Deterministic fake AI transport proves cache invalidation without sending data or spending API credits.
globalThis.fetch=async(_url, options)=>({ok:true,json:async()=>({case_id:JSON.parse(options.body).case_id,root_cause:'TEST',explanation:'test',proposed_action:'RECHECK_LATER',ai_report:{ai_enabled:false}})});
const delayed=getCases().find(c=>c.type==='Delayed settlement'&&getCaseById(c.case_id).related_settlements.length===0).case_id;
await investigateCase(delayed,{useQwen:false});assert(getSavedInvestigation(delayed));
await investigateRootCause({useQwen:false});assert(getSavedRootCause());
advanceSimulation('10:00');assert.equal(getSavedInvestigation(delayed),null);assert.equal(getSavedRootCause(),null);
// Runtime uses the approved rule's actual fields, not the old hard-coded transform.
const ledger=getCaseById(next).ledger;
const stored=v.registry.versions.find(r=>r.status==='APPROVED'&&r.rule.id===id);
stored.rule.prefix='UNRELATED-';v.registry.save();
assert.equal(executionDecision(ledger).action,'BLOCK');
// Both-direction uniqueness uses the same validation matching implementation.
stored.rule.prefix='OCBC-';v.registry.save();
const settlement=db.prepare('SELECT * FROM settlement_transactions WHERE reference=?').get('OCBC-'+ledger.reference);
db.prepare('INSERT INTO settlement_transactions(reference,amount_minor,currency,account_id,transaction_date,direction,source_system,available_at,format_version) VALUES (?,?,?,?,?,?,?,?,?)').run(settlement.reference,settlement.amount_minor,settlement.currency,settlement.account_id,settlement.transaction_date,settlement.direction,settlement.source_system,settlement.available_at,settlement.format_version);
assert.equal(executionDecision(ledger).action,'BLOCK');
console.log('PASS: forged approval rejected, persistence across processes, revocation, shared snapshot, stale-test rejection, injections, dynamic rules, collisions and AI cache invalidation.');
