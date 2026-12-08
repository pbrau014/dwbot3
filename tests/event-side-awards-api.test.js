import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';

const now='2026-11-13T12:00:00.000Z';
const award={awardScope:'event_night',tournamentPhase:'pilot',scoringNightKey:'2026-11-13',gameId:null,awardName:'Night award',eligibility:'Registered players',achievementCondition:'Highest damage',awardType:'game_currency',amount:500,amountUnit:'doubloons',itemDescription:null,tieHandling:'Shared on tie',fulfillmentOwner:'Organizer',fulfillmentMethod:'Discord direct message',deliveryTiming:'After results lock',publicDisplayApproved:false,publicDescription:null};

async function fixture(role){
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-side-awards-api-'));const opened=openDatabase({dataDir});
 opened.db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES('event1','SYN','Synthetic','pilot','UTC','draft','v1',?,?)").run(now,now);
 const artifacts={rulePackage:{compiledScoringProfile:{ready:true}}};const hash=createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
 opened.db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES('draft1','v1','{}','in_progress',1,'organizer','organizer',?,?)").run(now,now);
 opened.db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('review1','draft1',1,'v1','v1',?,'approved_for_prerequisites','organizer',?)").run(hash,now);
 opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('confirm1','draft1',1,'v1','v1',?,'review1',?,'organizer',?)").run(hash,'a'.repeat(64),now);
 opened.repositories.eventConfigurations.activate({eventId:'event1',confirmationId:'confirm1',artifacts,actor:{identity:'organizer',role:'administrator'},reason:'Synthetic API fixture',activatedAt:now});
 const app=await startLocalServer({dataDir,opened,resolveLocalActor:async()=>({identity:'synthetic-'+role,role})});
 const sessionResponse=await fetch(app.origin+'/api/session',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},body:JSON.stringify({launchToken:app.launchToken})});
 const {sessionToken}=await sessionResponse.json();
 return {dataDir,opened,app,headers:{origin:app.origin,'x-dwbot-session-token':sessionToken,'content-type':'application/json'}};
}

for(const role of ['administrator','participant']) test('side-award endpoint enforces the configured local role: '+role,async()=>{
 const f=await fixture(role);
 try{
  const read=await fetch(f.app.origin+'/api/events/event1/side-awards',{headers:f.headers});
  assert.equal(read.status,role==='administrator'?200:403);
  if(role==='administrator')assert.deepEqual((await read.json()).awards,[]);
  const save=await fetch(f.app.origin+'/api/events/event1/side-awards',{method:'POST',headers:f.headers,body:JSON.stringify({awardId:null,expectedVersion:0,definition:award,reason:'Synthetic API save'})});
  assert.equal(save.status,role==='administrator'?201:403);
  if(role==='administrator'){
   const created=await save.json();assert.equal(created.definition.awardName,'Night award');assert.equal(created.fulfillment.state,'pending');
   const after=await fetch(f.app.origin+'/api/events/event1/side-awards',{headers:f.headers});assert.equal((await after.json()).awards.length,1);
  }else assert.equal(f.opened.db.prepare('SELECT count(*) AS n FROM event_side_awards').get().n,0);
 }finally{await f.app.close();f.opened.close();await fs.rm(f.dataDir,{recursive:true,force:true});}
});
