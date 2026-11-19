import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {startIsolatedBackend,requestJson} from './orchestratorHarness.mjs';
test('frontend flow with automatic delayed matches and comparison story',async()=>{
 const {base,stop}=await startIsolatedBackend();
 const baseUrl=base+'/api';
 try{
  const story=await requestJson(baseUrl+'/validation/rules/challenge-story');
  assert.equal(story.status,200);assert.equal(story.body.steps[0].verdict,'REJECTED');assert.equal(story.body.steps[1].verdict,'PASS');
  const child=spawn(process.execPath,[fileURLToPath(new URL('../../frontend/backend-integration.test.mjs',import.meta.url))],{env:{...process.env,ROOTSHIFT_DISPOSABLE_TEST:'YES',ROOTSHIFT_TEST_API:baseUrl},stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
  const code=await new Promise(resolve=>child.on('exit',resolve));assert.equal(code,0,output);
 }finally{await stop();}
});
