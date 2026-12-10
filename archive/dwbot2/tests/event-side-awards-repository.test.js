import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';

async function fixture({publicAwards=false}={}){
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-side-awards-'));const opened=openDatabase({dataDir});const now='2026-11-13T12:00:00.000Z';
 opened.db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES('e1','SYN','Synthetic','pilot','UTC','draft','v1',?,?)").run(now,now);
 const artifacts={rulePackage:{compiledScoringProfile:{ready:true}},...(publicAwards?{participantViewManifest:{enabled:true,pageIds:['awards'],publicFieldIds:['public_award_details']}}:{})};const hash=createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
 opened.db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES('d1','v1','{}','in_progress',1,'admin','admin',?,?)").run(now,now);
 opened.db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('r1','d1',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(hash,now);
 opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('c1','d1',1,'v1','v1',?,'r1',?,'admin',?)").run(hash,'a'.repeat(64),now);
 const configuration=opened.repositories.eventConfigurations.activate({eventId:'e1',confirmationId:'c1',artifacts,actor:{identity:'admin',role:'administrator'},reason:'Synthetic setup',activatedAt:now});
 return {dataDir,opened,now,configuration,repo:opened.repositories.eventSideAwards};
}
const definition={awardScope:'event_night',tournamentPhase:'pilot',scoringNightKey:'2026-11-13',gameId:null,awardName:'Highest damage',eligibility:'Registered participant',achievementCondition:'Highest approved damage score for this night',awardType:'game_currency',amount:500,amountUnit:'doubloons',itemDescription:null,tieHandling:'Tie follows the event tie rule',fulfillmentOwner:'Event organizer',fulfillmentMethod:'Discord message',deliveryTiming:'After results lock',publicDisplayApproved:false,publicDescription:null};

test('side-award definitions and fulfillment are versioned, scoped, private by default and audited',async()=>{
 const f=await fixture();try{
  const actor={identity:'admin',role:'administrator'};const created=f.repo.saveDefinition({eventId:'e1',eventConfigurationId:f.configuration.event_configuration_id,definition,actor,reason:'Create synthetic award',createdAt:f.now});
  assert.equal(created.definition.definitionVersion,1);assert.equal(created.fulfillment.state,'pending');assert.equal(created.definition.publicDisplayApproved,false);
  const listed=f.repo.listForEvent({eventId:'e1'});assert.equal(listed.length,1);assert.equal(listed[0].definition.awardName,'Highest damage');
  const revised=f.repo.saveDefinition({eventId:'e1',eventConfigurationId:f.configuration.event_configuration_id,awardId:created.definition.awardId,expectedVersion:1,definition:{...definition,amount:750},actor,reason:'Update award value',createdAt:f.now});
  assert.equal(revised.definition.definitionVersion,2);assert.equal(f.repo.getLatestDefinition({eventId:'e1',awardId:created.definition.awardId}).amount,750);
  assert.throws(()=>f.repo.saveDefinition({eventId:'e1',eventConfigurationId:f.configuration.event_configuration_id,awardId:created.definition.awardId,expectedVersion:1,definition,actor,reason:'Stale',createdAt:f.now}),error=>error.code==='side_award_version_conflict');
  assert.throws(()=>f.opened.db.prepare('UPDATE event_side_award_definition_versions SET reason=?').run('tamper'),/immutable/);
  assert.equal(f.opened.db.prepare('SELECT count(*) AS n FROM admin_audit_events WHERE action LIKE \'side_award.definition.%\'').get().n,2);
 }finally{f.opened.close();await fs.rm(f.dataDir,{recursive:true,force:true});}
});

test('fulfillment is append-only, participant-scoped, and private recipient notes do not become public descriptions',async()=>{
 const f=await fixture();try{
  const now=f.now;f.opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES('p1','discord-p1','Pilot',?,?)").run(now,now);
  f.opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e1','p1','participant',?)").run(now);
  const actor={identity:'admin',role:'administrator'};const created=f.repo.saveDefinition({eventId:'e1',eventConfigurationId:f.configuration.event_configuration_id,definition,actor,reason:'Create award',createdAt:now});
  const awarded=f.repo.recordFulfillment({eventId:'e1',awardId:created.definition.awardId,definitionVersion:1,expectedVersion:1,state:'awarded',recipientParticipantId:'p1',privateNote:'Paid privately',publicStatusApproved:false,actor,reason:'Award confirmed',createdAt:now});
  assert.equal(awarded.state,'awarded');assert.equal(awarded.recipientParticipantId,'p1');assert.equal(awarded.privateNote,'Paid privately');assert.equal(awarded.publicStatusApproved,false);
  assert.throws(()=>f.repo.recordFulfillment({eventId:'e1',awardId:created.definition.awardId,definitionVersion:1,expectedVersion:1,state:'void',actor,reason:'Stale',createdAt:now}),error=>error.code==='side_award_fulfillment_conflict');
  assert.throws(()=>f.opened.db.prepare('UPDATE event_side_award_fulfillment_versions SET private_fulfillment_note=?').run('tamper'),/immutable/);
 }finally{f.opened.close();await fs.rm(f.dataDir,{recursive:true,force:true});}
});

test('side-award validation rejects bad scopes, missing public copy and invalid fulfillment identities',async()=>{
 const f=await fixture();try{
  const actor={identity:'admin',role:'administrator'};
  assert.throws(()=>f.repo.saveDefinition({eventId:'e1',eventConfigurationId:f.configuration.event_configuration_id,definition:{...definition,awardScope:'game_match_round',gameId:null},actor,reason:'Bad scope',createdAt:f.now}),error=>error.code==='side_award_scope_association_invalid');
  assert.throws(()=>f.repo.saveDefinition({eventId:'e1',eventConfigurationId:f.configuration.event_configuration_id,definition:{...definition,publicDisplayApproved:true},actor,reason:'Public text missing',createdAt:f.now}),error=>error.code==='invalid_side_award_definition');
  assert.throws(()=>f.repo.saveDefinition({eventId:'e1',eventConfigurationId:'other',definition,actor,reason:'Wrong config',createdAt:f.now}),/current configuration/);
 }finally{f.opened.close();await fs.rm(f.dataDir,{recursive:true,force:true});}
});

test('public-award projection uses only approved copy and status and refreshes enabled publication versions',async()=>{
 const f=await fixture({publicAwards:true});try{
  const now=f.now;const actor={identity:'admin',role:'administrator'};
  f.opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES('p1','discord-p1','Pilot',?,?)").run(now,now);
  f.opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e1','p1','participant',?)").run(now);
  f.opened.repositories.publicationOutbox.configureFeedTarget({eventId:'e1',endpoint:'https://feed.example',now});
  f.opened.repositories.publicationOutbox.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId:'333333333333333333',now});
  const initialFeedVersion=f.opened.db.prepare('SELECT source_version FROM participant_feed_targets WHERE event_id=?').get('e1').source_version;
  const initialDiscordVersion=f.opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('pub1').source_version;
  const definition={...definitionBase(),publicDisplayApproved:true,publicDescription:'Organizer-approved award description.'};
  const created=f.repo.saveDefinition({eventId:'e1',eventConfigurationId:f.configuration.event_configuration_id,definition,actor,reason:'Create public synthetic award',createdAt:now});
  const feedVersion=f.opened.db.prepare('SELECT source_version FROM participant_feed_targets WHERE event_id=?').get('e1').source_version;
  const discordVersion=f.opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('pub1').source_version;
  assert.equal(feedVersion,initialFeedVersion+1);assert.equal(discordVersion,initialDiscordVersion+1);
  f.repo.recordFulfillment({eventId:'e1',awardId:created.definition.awardId,definitionVersion:1,expectedVersion:1,state:'awarded',recipientParticipantId:'p1',privateNote:'private fulfillment note',publicStatusApproved:true,actor,reason:'Awarded privately',createdAt:now});
  const rows=f.opened.repositories.publicTournamentProjection.getPublicProjectionRows({eventId:'e1'});
  assert.deepEqual(rows.publicAwards,[{awardName:'Highest damage',publicDescription:'Organizer-approved award description.',awardScope:'event_night',tournamentPhase:'pilot',scoringNightKey:'2026-11-13',publicStatus:'awarded'}]);
  const serialized=JSON.stringify(rows.publicAwards);assert.equal(serialized.includes('p1'),false);assert.equal(serialized.includes('private fulfillment note'),false);
  assert.equal(f.opened.db.prepare('SELECT source_version FROM participant_feed_targets WHERE event_id=?').get('e1').source_version,initialFeedVersion+2);
  assert.equal(f.opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('pub1').source_version,initialDiscordVersion+2);
 }finally{f.opened.close();await fs.rm(f.dataDir,{recursive:true,force:true});}
});

test('private award changes do not create a public freshness timestamp or refresh enabled destinations',async()=>{
 const f=await fixture();try{
  const actor={identity:'admin',role:'administrator'};const now=f.now;
  f.opened.repositories.publicationOutbox.configureFeedTarget({eventId:'e1',endpoint:'https://feed.example',now});
  f.opened.repositories.publicationOutbox.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId:'333333333333333333',now});
  const beforeFeed=f.opened.db.prepare('SELECT source_version FROM participant_feed_targets WHERE event_id=?').get('e1').source_version;
  const beforeDiscord=f.opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('pub1').source_version;
  const beforeRows=f.opened.repositories.publicTournamentProjection.getPublicProjectionRows({eventId:'e1'});
  f.repo.saveDefinition({eventId:'e1',eventConfigurationId:f.configuration.event_configuration_id,definition,actor,reason:'Private synthetic award',createdAt:now});
  const rows=f.opened.repositories.publicTournamentProjection.getPublicProjectionRows({eventId:'e1'});
  assert.deepEqual(rows.publicAwards,[]);
  assert.equal(rows.dataAsOf,beforeRows.dataAsOf);
  assert.equal(f.opened.db.prepare('SELECT source_version FROM participant_feed_targets WHERE event_id=?').get('e1').source_version,beforeFeed);
  assert.equal(f.opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('pub1').source_version,beforeDiscord);
 }finally{f.opened.close();await fs.rm(f.dataDir,{recursive:true,force:true});}
});

function definitionBase(){return {awardScope:'event_night',tournamentPhase:'pilot',scoringNightKey:'2026-11-13',gameId:null,awardName:'Highest damage',eligibility:'Registered participant',achievementCondition:'Highest approved damage score for this night',awardType:'game_currency',amount:500,amountUnit:'doubloons',itemDescription:null,tieHandling:'Tie follows the event tie rule',fulfillmentOwner:'Event organizer',fulfillmentMethod:'Discord message',deliveryTiming:'After results lock',publicDisplayApproved:false,publicDescription:null};}
