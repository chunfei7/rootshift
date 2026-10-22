import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('reviewer overrides preserve evidence and hold automatic rechecks',()=>{
 const dir=mkdtempSync(join(tmpdir(),'rootshift-override-'));
 try {
 const result=spawnSync(process.execPath,['--input-type=module','-e',`
 import assert from 'node:assert/strict';
 import db from './backend/database.js';
 import {seedDemoData} from './backend/seed.js';
 import {getCases,reviewCase,advanceSimulation,getCaseById} from './backend/services/reconciliationService.js';
 seedDemoData();
 const cases=getCases().filter(c=>c.type==='Delayed settlement');
 const id=cases[0].case_id;
 const report={ai_report:{ai_enabled:true,recommended_next_step:'Wait for settlement and match after checks'}};
 const raw=JSON.stringify(report);
 const payload={decision:'KEEP_OPEN',reason:'Evidence requires further review',actor:'TEST-REVIEWER',override:true,expected_report:raw};
 assert.throws(()=>reviewCase(id,payload),/changed or is missing/);
 db.prepare('INSERT INTO ai_investigations(case_id,result_json,ai_enabled,created_at) VALUES (?,?,1,?)').run(id,raw,'test');
 assert.throws(()=>reviewCase(id,{...payload,reason:''}),/required/);
 assert.throws(()=>reviewCase(id,{...payload,expected_report:'{}'}),/changed or is missing/);
 reviewCase(id,payload);
 advanceSimulation('09:15');
 assert.notEqual(getCaseById(id).status,'Resolved');
 assert(getCases().some(c=>c.type==='Delayed settlement'&&c.status==='Resolved'));
 const events=db.prepare('SELECT * FROM audit_events WHERE case_id=?').all(id);
 assert(JSON.stringify(events).includes('Wait for settlement and match after checks'));
 assert(JSON.stringify(events).includes('AI_RECOMMENDATION_OVERRIDDEN'));
 // Clock advancement invalidates saved reports; a fresh saved report is needed.
 db.prepare('INSERT OR REPLACE INTO ai_investigations(case_id,result_json,ai_enabled,created_at) VALUES (?,?,1,?)').run(id,raw,'test2');
 reviewCase(id,{...payload,decision:'ESCALATE'});
 assert.equal(getCaseById(id).status,'Escalated');
 db.close();
 `],{cwd:new URL('../../',import.meta.url),env:{...process.env,ROOTSHIFT_DB_PATH:join(dir,'test.db')},encoding:'utf8'});
 assert.equal(result.status,0,result.stdout+result.stderr);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
