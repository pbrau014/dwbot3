import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';
for (const ready of [true, false]) test('configuration activation rejects a noncurrent setup confirmation, ready='+ready, async () => {
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-config-current-'));
 const opened=openDatabase({dataDir});
 const app=await startLocalServer({dataDir,opened,resolveLocalActor:async()=>({identity:'synthetic',role:'administrator'}),apiServices:{organizerSetupReadiness:{getStatus:async()=>({eventReady:ready,confirmation:{confirmationId:'current-confirmation'}}),isReady:async()=>ready}}});
 try {
  const session=await fetch(app.origin+'/api/session',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},body:JSON.stringify({launchToken:app.launchToken})});
  const {sessionToken}=await session.json();
  const response=await fetch(app.origin+'/api/events/synthetic/configuration',{method:'POST',headers:{origin:app.origin,'content-type':'application/json','x-dwbot-session-token':sessionToken},body:JSON.stringify({confirmationId:ready?'older-confirmation':'current-confirmation',artifacts:{rulePackage:{}},reason:'Synthetic stale setup'})});
  assert.equal(response.status,409);
  assert.deepEqual(await response.json(),{error:'event_configuration_confirmation_not_current'});
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM event_configuration_versions').get().n,0);
 }finally{await app.close();opened.close();await fs.rm(dataDir,{recursive:true,force:true});}
});
for (const role of ['administrator','participant']) test('event configuration HTTP authorization and unconfirmed activation: '+role, async () => {
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-config-api-'));
 const opened=openDatabase({dataDir});
 const app=await startLocalServer({dataDir,opened,resolveLocalActor:async()=>({identity:'synthetic',role})});
 try {
  const session=await fetch(app.origin+'/api/session',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},body:JSON.stringify({launchToken:app.launchToken})});
  const {sessionToken}=await session.json();
  const headers={origin:app.origin,'content-type':'application/json','x-dwbot-session-token':sessionToken};
  const endpoint=app.origin+'/api/events/synthetic/configuration';
  const read=await fetch(endpoint,{headers});
  assert.equal(read.status,role==='administrator'?404:403);
  const write=await fetch(endpoint,{method:'POST',headers,body:JSON.stringify({confirmationId:'missing',artifacts:{rulePackage:{}},reason:'Synthetic test'})});
  assert.equal(write.status,role==='administrator'?409:403);
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM event_configuration_versions').get().n,0);
 } finally {await app.close();opened.close();await fs.rm(dataDir,{recursive:true,force:true});}
});
