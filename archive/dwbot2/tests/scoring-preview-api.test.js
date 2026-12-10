import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';
for (const role of ['administrator', 'participant']) test('scoring preview HTTP access and non-persistence: ' + role, async () => {
 const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-score-preview-api-'));
 const opened = openDatabase({ dataDir });
 const app = await startLocalServer({ dataDir, opened, resolveLocalActor: async () => ({ identity: 'synthetic', role }) });
 try {
  const session = await fetch(app.origin + '/api/session', { method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' }, body: JSON.stringify({ launchToken: app.launchToken }) });
  const { sessionToken } = await session.json();
  const headers = { origin: app.origin, 'content-type': 'application/json', 'x-dwbot-session-token': sessionToken };
  const body = { kind: 'race', players: [{ id: 'synthetic', games: Array.from({ length: 7 }, () => ({ classWeight: 2, tier: 5, metric: 10 })) }], settings: { multiplier: 1, pool: 100, tierPower: 1 } };
  const response = await fetch(app.origin + '/api/scoring/preview', { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal(response.status, role === 'administrator' ? 200 : 403);
  if (role === 'administrator') {
   const value = await response.json();
   assert.equal(value.preview, true); assert.equal(value.authoritative, false);
   assert.ok(Math.abs(value.calculation.results[0].score - 400) < 1e-9);
   const invalid = await fetch(app.origin + '/api/scoring/preview', { method: 'POST', headers, body: JSON.stringify({ ...body, extra: true }) });
   assert.equal(invalid.status, 400);
   const missing = await fetch(app.origin + '/api/scoring/preview', { method: 'POST', headers, body: JSON.stringify({ ...body, players: [] }) });
   assert.equal(missing.status, 400);
  }
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM score_results').get().n, 0);
 } finally { await app.close(); opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
});

for (const role of ['administrator','participant']) test('round coefficient route remains owner-admin-only: '+role,async()=>{
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-coefficient-api-'));const opened=openDatabase({dataDir});const app=await startLocalServer({dataDir,opened,resolveLocalActor:async()=>({identity:'synthetic',role})});
 try{
  const session=await fetch(app.origin+'/api/session',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},body:JSON.stringify({launchToken:app.launchToken})});const {sessionToken}=await session.json();
  const response=await fetch(app.origin+'/api/events/e1/rounds/1/scoring-coefficients',{headers:{origin:app.origin,'x-dwbot-session-token':sessionToken}});
  assert.equal(response.status,role==='administrator'?200:403);
  if(role==='administrator'){const value=await response.json();assert.equal(value.ready,false);assert.ok(value.blockers.length>0);}
  else assert.deepEqual(await response.json(),{error:'local_actor_not_authorized'});
 }finally{await app.close();opened.close();await fs.rm(dataDir,{recursive:true,force:true});}
});
