import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('integrated rule lifecycle, shared snapshot, persistence and cache invalidation',()=>{
 const directory=mkdtempSync(join(tmpdir(),'rootshift-regression-'));
 try{
  const child=spawnSync(process.execPath,[fileURLToPath(new URL('./runtime-check.mjs',import.meta.url))],{env:{...process.env,ROOTSHIFT_DB_PATH:join(directory,'test.db')},encoding:'utf8',timeout:120000});
  assert.equal(child.status,0,child.stdout+'\n'+child.stderr);
 }finally{rmSync(directory,{recursive:true,force:true});}
});
