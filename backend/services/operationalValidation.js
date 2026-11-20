import db from '../database.js';
import {ValidationService, RuleError} from '../../validation/service.mjs';
import {BASELINE_RULE, decideLink} from '../../validation/matching.mjs';
import {createHash} from 'node:crypto';

db.exec('CREATE TABLE IF NOT EXISTS runtime_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
export const validationService=new ValidationService();
let syncSignature='';
const databaseSignature=()=>`${db.pragma('data_version',{simple:true})}:${db.prepare('SELECT total_changes() AS n').get().n}`;
const save=(key,value)=>db.prepare('INSERT INTO runtime_state VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,JSON.stringify(value));
const load=key=>{const row=db.prepare('SELECT value FROM runtime_state WHERE key=?').get(key);return row?JSON.parse(row.value):null;};
export const asLedger=r=>({...r,ledger_id:String(r.id),account_token:r.account_id,business_date:r.transaction_date});
export const asSettlement=r=>({...r,settlement_id:String(r.id),account_token:r.account_id,business_date:r.transaction_date,format_version:String(r.format_version)});
export function currentClock(){return db.prepare('SELECT "current_time" AS time FROM simulation_state WHERE id=1').get()?.time||'09:00';}
// Before the 9:00 run (the 07:30 forecast) approvals are stamped with the early time.
function preRunTime(){try{return db.prepare("SELECT phase FROM morning_state WHERE id=1").get()?.phase==='before_run'?'07:30':null;}catch{return null;}}
function iso(time){return validationService.data.rules.snapshot_at.slice(0,11)+time.slice(0,5)+':00+08:00';}
export function syncValidation(){
 const v=validationService;
 if(syncSignature===databaseSignature())return v;
 const persisted=load('registry');
 v.registry.versions=persisted?.versions||[];v.registry.events=persisted?.events||[];
 v.registry.save=()=>save('registry',{versions:v.registry.versions,events:v.registry.events});
 v.registry.registerBaseline(BASELINE_RULE);
 v.clock=iso(preRunTime()||currentClock());
 const originalLedgers=[...v.data.ledger].sort((a,b)=>a.ledger_id.localeCompare(b.ledger_id,undefined,{numeric:true}));
 const originalSettlements=[...v.data.settlements].sort((a,b)=>a.settlement_id.localeCompare(b.settlement_id,undefined,{numeric:true}));
 originalSettlements.push(...v.data.arrivals.map(a=>a.record).sort((a,b)=>a.settlement_id.localeCompare(b.settlement_id,undefined,{numeric:true})));
 v.ledger=db.prepare('SELECT * FROM ledger_transactions ORDER BY id').all().map(r=>({...asLedger(r),ledger_id:originalLedgers[r.id-1]?.ledger_id||'DB-L-'+r.id}));
 const all=db.prepare('SELECT * FROM settlement_transactions ORDER BY id').all().map(r=>({...asSettlement(r),settlement_id:originalSettlements[r.id-1]?.settlement_id||'DB-S-'+r.id}));
 v.settlements=all.filter(r=>r.available_at<=currentClock());
 v.pendingArrivals=all.filter(r=>r.available_at>currentClock()).map(r=>({record:r,available_at:iso(r.available_at)}));
 v.logs=db.prepare('SELECT * FROM processing_logs').all().map(r=>({reference:r.ledger_reference,event_type:r.status,message:r.message,deadline_at:r.deadline?.includes('T')?r.deadline:iso(r.deadline||'10:00')}));
 v.injections=load('injections')||[];
 v.injector.used=new Set(v.ledger.map(l=>l.reference));v.injector.count=v.injections.length;
 syncSignature=databaseSignature();
 return v;
}
export function activeRule(){return syncValidation().activeRule();}
// Share read-only inputs across a workspace snapshot, never across execution writes.
export function executionContext(){
 const v=syncValidation(),rule=v.activeRule();
 const ledgers=db.prepare('SELECT * FROM ledger_transactions').all().map(asLedger);
 const settlements=db.prepare('SELECT * FROM settlement_transactions WHERE available_at<=?').all(currentClock()).map(asSettlement);
 return {ledgers,settlements,links:executionLinks(),rule,controls:v.controls};
}
export function executionLinks(){
 return Object.fromEntries(db.prepare('SELECT * FROM reconciliation_links').all().map(r=>[String(r.ledger_id),String(r.settlement_id)]));
}
export function executionDecision(ledger,context=executionContext()){
 const {ledgers,settlements,links,rule,controls}=context;
 return {...decideLink(asLedger(ledger),ledgers,settlements,links,rule,controls),rule_id:rule.id,rule_version:rule.version||1};
}
function snapshotHash(){return createHash('sha256').update(JSON.stringify(validationService.snapshot())).digest('hex');}
const test=validationService.testRule.bind(validationService);
validationService.testRule=id=>{syncValidation();const result=test(id);result.rule.test_snapshot=snapshotHash();result.rule.saved_report={challenges:result.challenges,replay:result.replay};validationService.registry.save();return result;};
const approve=validationService.approve.bind(validationService);
validationService.approve=(id,body)=>{syncValidation();if(validationService.registry.find(id).test_snapshot!==snapshotHash())throw new RuleError('Data changed since testing. Run tests again before approval.');return approve(id,body);};
const propose=validationService.propose.bind(validationService);
validationService.propose=(rule,actor,evidence)=>{
 rule=rule||validationService.data.rules.candidate_rule;
 if(rule.id!==validationService.data.rules.candidate_rule.id||rule.reference_transform!=='REMOVE_ONE_LEADING_LITERAL_PREFIX'||typeof rule.prefix!=='string'||!rule.prefix.length)throw new RuleError('Use the supported prefix rule ID and a non-empty literal prefix.');
 return propose(rule,actor,evidence);
};
export function resetRuntime(){db.prepare('DELETE FROM runtime_state').run();ValidationService.prototype.reset.call(validationService);syncValidation();}
export function injectOperational(type){
 syncValidation();const v=validationService,inj=v.injector.inject(type,v.clock);
 const transaction=db.transaction(()=>{
  for(const r of inj.ledger)db.prepare('INSERT INTO ledger_transactions(reference,amount_minor,currency,account_id,transaction_date,direction,expected_settlement_system) VALUES (?,?,?,?,?,?,?)').run(r.reference,r.amount_minor,r.currency,r.account_token,r.business_date,r.direction,r.expected_settlement_system);
  for(const r of [...inj.settlements,...inj.arrivals.map(a=>({...a.record,received_at:a.available_at}))]){
   const time=new Date(Date.parse(r.received_at)+8*3600000).toISOString().slice(11,16);
   db.prepare('INSERT INTO settlement_transactions(reference,amount_minor,currency,account_id,transaction_date,direction,source_system,available_at,format_version) VALUES (?,?,?,?,?,?,?,?,?)').run(r.reference,r.amount_minor,r.currency,r.account_token,r.business_date,r.direction,r.source_system,time,String(r.format_version));
  }
  for(const r of inj.logs)db.prepare('INSERT INTO processing_logs(ledger_reference,status,message,event_time,deadline) VALUES (?,?,?,?,?)').run(r.reference,r.event_type,r.message,r.timestamp,new Date(Date.parse(r.deadline_at)+8*3600000).toISOString().slice(11,16));
  save('injections',[...v.injections,{injection_id:inj.injection_id,type}]);
 });transaction();syncValidation();return inj;
}

export function savedValidationReport(ruleId){
 const versions=syncValidation().registry.versions;
 const entry=versions.filter(v=>v.rule.id===ruleId).at(-1);
 return entry?.saved_report ? {version:entry.version,result:entry.saved_report} : null;
}
