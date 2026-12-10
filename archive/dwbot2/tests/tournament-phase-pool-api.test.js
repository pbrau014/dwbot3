import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';

for(const role of ['administrator','participant']) test('phase-pool route applies local role checks: '+role,async()=>{
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-phase-pool-api-'));
 const opened=openDatabase({dataDir});
 const app=await startLocalServer({dataDir,opened,resolveLocalActor:async()=>({identity:'synthetic',role})});
 try{
  const session=await fetch(app.origin+'/api/session',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},body:JSON.stringify({launchToken:app.launchToken})});
  const {sessionToken}=await session.json();
  const response=await fetch(app.origin+'/api/events/event1/scoring-pools/phases/final_grand_yolo',{headers:{origin:app.origin,'x-dwbot-session-token':sessionToken}});
  assert.equal(response.status,role==='administrator'?200:403);
  if(role==='administrator')assert.equal((await response.json()).blockers[0].code,'phase_pool_not_applicable');
 }finally{await app.close();opened.close();await fs.rm(dataDir,{recursive:true,force:true});}
});
