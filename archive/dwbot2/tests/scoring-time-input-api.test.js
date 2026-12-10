import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';

for(const role of ['administrator','participant']) test('scoring time routes enforce local role and request boundary: '+role,async()=>{
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-score-time-api-'));
 const opened=openDatabase({dataDir});
 const app=await startLocalServer({dataDir,opened,resolveLocalActor:async()=>({identity:'synthetic',role})});
 try{
  const session=await fetch(app.origin+'/api/session',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},body:JSON.stringify({launchToken:app.launchToken})});
  const {sessionToken}=await session.json();
  const headers={origin:app.origin,'content-type':'application/json','x-dwbot-session-token':sessionToken};
  const response=await fetch(app.origin+'/api/games/game1/scoring-time',{method:'POST',headers,body:JSON.stringify({participantId:'p1',metricCode:'race_elapsed_seconds',value:90,reason:'synthetic',sourceReference:'synthetic:results-screen',idempotencyKey:'synth-time-request'})});
  assert.equal(response.status,role==='administrator'?409:403);
  if(role==='administrator'){
   const invalid=await fetch(app.origin+'/api/games/game1/scoring-time',{method:'POST',headers,body:JSON.stringify({participantId:'p1',metricCode:'race_elapsed_seconds',value:90,reason:'synthetic',unapproved:true})});
   assert.equal(invalid.status,400);
   const lookup=await fetch(app.origin+'/api/games/game1/scoring-inputs',{headers:{origin:app.origin,'x-dwbot-session-token':sessionToken}});
   assert.equal(lookup.status,409);
  }
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM scoring_auxiliary_inputs').get().n,0);
 }finally{await app.close();opened.close();await fs.rm(dataDir,{recursive:true,force:true});}
});
