import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {openDatabase} from '../src/persistence/database.js';
import {createOrganizerSetupDraftService} from '../src/application/organizer-setup-drafts.js';
import {createOrganizerSetupReadinessService} from '../src/application/organizer-setup-readiness.js';
import {createPilotSetupService} from '../src/application/pilot-setup.js';

import {createTournamentActivity} from '../src/application/tournament-activity.js';
import {mapRoundScoringInputs} from '../src/scoring/round-input-mapping.js';
import {createRoundCalculationService} from '../src/application/round-calculation.js';
import {createPublicTournamentProjectionService} from '../src/application/public-tournament-projection.js';
import {createTournamentPublicationWorker} from '../src/application/tournament-publication-worker.js';
import {createParticipantSnapshotSigningService} from '../src/application/participant-snapshot-signing.js';
import {createParticipantViewerUpdateExportService} from '../src/application/participant-viewer-update-export.js';

import {startLocalServer} from '../src/runtime/http-server.js';
import {tournamentTimeMs} from '../src/context/tournament-clock.js';
import {startParticipantViewer} from '../src/participant-viewer/server.js';
import {createFourNightSchedule} from '../src/domain/four-night-beta.js';

function configureReviewedScores(opened) {
  const prefs=opened.repositories.applicationPreferences;
  const saved=prefs.read();
  prefs.save({...saved,evidence:Object.fromEntries(Object.keys(saved.evidence).map(key=>[key,'optional']))},saved.revision);
}

// Start at the reviewed record boundary, without creating a source log or bypassing a required evidence rule.
function reviewedScore({opened,eventId,game,person,index,actor}) {
  const {db,repositories}=opened;
  const id='reviewed-'+game.round_number+'-'+index;
  repositories.submissions.createReceived({submissionId:id,eventId,participantId:person.participantId,
    idempotencyKey:'fixture-'+id,receivedAt:game.starts_at,eventMetadata:{}});
  db.prepare("UPDATE submissions SET status='completed' WHERE submission_id=?").run(id);
  db.prepare(`INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version)
    VALUES (?,?,'v1','complete',?,'synthetic-reviewed','v1')`).run(id,id,game.starts_at);
  for(const [field,value] of Object.entries({damage:31000+index*500,kills:2+index,xp:101+index,result:index?'loss':'win'}))
    db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,review_state) VALUES(?,?,?,'human_reviewed')").run(id,field,JSON.stringify(value));
  repositories.eventGames.assign({submissionId:id,gameId:game.game_id,actor,evidenceReference:'Reviewed synthetic measurements',assignedAt:game.starts_at});
  assert.equal(repositories.submissionEvidence.load({submissionId:id}).evidence.length,0);
  return id;
}

async function approveResults({opened,eventId,actor,now,manual=false}) {
  const service=createTournamentActivity({opened,now:()=>new Date(now()),connections:()=>({
    manualPublication:manual,readerEnabled:!manual,reader:'ready',discordEnabled:!manual,discord:'connected'})});
  const state=()=>service.execute({actor,eventId});
  const save=body=>service.execute({actor,eventId,body:{confirmed:true,...body}});
  assert.throws(()=>opened.repositories.events.transitionStatus({eventId,nextStatus:'closed',actor,reason:'Too early',occurredAt:now()}),/Publish the current/);
  for(const night of (await state()).nights) {
    assert.equal(night.canFinish,true,JSON.stringify(night));
    await save({action:'finish',night:night.night,revision:night.revision});
  }
  const {final}=await state();
  assert.equal(final.canPublish,true,JSON.stringify(final));
  await save({action:'publish',revision:final.revision});
  assert.equal((await state()).final.approved,true);
}

async function scoreAndDeliver({opened,eventId,game,actor,now,projection,publish}) {
  const repositories=opened.repositories;
  const clock=()=>new Date(now());
  const scores=createRoundCalculationService({opened,now:clock});
  const participants=repositories.events.getEventDetails({eventId}).participants.filter(p=>['participant','captain'].includes(p.eventRole));
  const calculate=()=>scores.calculate({eventId,roundNumber:game.round_number,actor});
  assert.ok(participants.length>=2);
  assert.equal((await calculate()).stored,false);
  for(const [index,person] of participants.entries())reviewedScore({opened,eventId,game,person,index,actor});
  repositories.eventGames.transition({gameId:game.game_id,nextStatus:'closed',actor,reason:'Synthetic game complete',occurredAt:now()});
  const result=await calculate();
  assert.equal(result.stored,true,JSON.stringify(result));
  await approveResults({opened,eventId,actor,now});
  const publishedVersion=await publish();
  const store=new Map();
  const signer=createParticipantSnapshotSigningService({store:{async get(key){return store.get(key);},async set(key,value){store.set(key,value);}}});
  const exporter=createParticipantViewerUpdateExportService({eventsRepository:repositories.events,projection,signer,auditRepository:repositories.adminAudit,clock});
  const update=await exporter.exportUpdate({actor,eventId});
  const published=projection.buildSnapshot({eventCode:update.eventCode,sourceVersion:publishedVersion,publishedAt:now()});
  assert.deepEqual(update.envelope.snapshot.standings,published.standings);
  const {publicKeyPem,keyId}=await signer.getPublicKey();
  const viewer=await startParticipantViewer({eventCode:update.eventCode,snapshotPublicKeyPem:publicKeyPem,snapshotKeyId:keyId});
  try {
    const launch=new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const response=await fetch(viewer.origin+'/api/import-signed-update',{method:'POST',headers:{origin:viewer.origin,
      'content-type':'application/json','x-dwbot-viewer-launch-token':launch},body:JSON.stringify({envelope:update.envelope})});
    assert.equal(response.status,200);
    const imported=await response.json();
    assert.deepEqual(imported.snapshot,update.envelope.snapshot);
    assert.equal(imported.snapshot.standings.length,participants.length);
    assert.ok(imported.snapshot.standings.every(item=>item.scoreTotalMicrounits>0));
  } finally {await viewer.close();}
}

for (const edited of [false,true]) test('single-page Pilot reaches archive with '+(edited?'edited':'default')+' settings',async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'synthetic-single-page-'));
  const opened=openDatabase({dataDir:dir});
  const actor={identity:'synthetic-admin',role:'administrator'};
  configureReviewedScores(opened);
  let instant='2026-11-23T16:30:00.000Z';
  const now=()=>instant;
  const setup=createOrganizerSetupDraftService({repository:opened.repositories.organizerSetupDrafts,writeQueue:opened.writeQueue,authorize:()=>true,now});
  let ready=false, allowed=false;
  const readiness=createOrganizerSetupReadinessService({setupDraftService:setup,repository:opened.repositories.organizerSetupReadiness,authorize:()=>true,now,
    prerequisitesProvider:()=>({checks:[{id:'discord-workspace',label:'Synthetic Discord',required:true,status:ready?'ready':'pending'}]})});
  let applicationReady=true;
  const pilot=createPilotSetupService({opened,setup,readiness,applicationReadiness:{getStatus:async()=>({ready:applicationReady})},now,checkAccess:async()=>({ready:allowed,guildId:'11111111111111111'}),
    provisionWorkspace:async()=>({channels:{'tournament-information':{channelId:'22222222222222222'}}})});
  try {
    let state=await pilot.get(actor);
    assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM events').get().n,0);
    const draft=state.draft;
    draft.name='Synthetic Single-Page Pilot';
    draft.teamSize=1; draft.roster=draft.roster.filter(p=>p.slot.endsWith('1')).map(p=>({...p,sample:false}));
    draft.discord.server='11111111111111111';
    draft.discord.owner='33333333333333333';
    if(edited) Object.assign(draft,{map:'Fault Line',duration:15,gameOffset:10,training:false,reader:false,metric:'kills'});
    state=await pilot.save(actor,{revision:state.revision,draft});
    assert.deepEqual(state.issues.map(i=>i.field),[]);
    assert.ok(state.artifacts);
    const launch={revision:state.revision,reviewKey:state.reviewKey};
    await assert.rejects(pilot.start(actor,{...launch,reviewKey:'invalid'}),/pilot_revision_changed/);
    await assert.rejects(pilot.start(actor,launch),/pilot_discord_access/);
    allowed=true;
    applicationReady=false;
    await assert.rejects(pilot.start(actor,launch),/pilot_activation_pending/);
    applicationReady=true;
    await assert.rejects(pilot.start(actor,launch),/pilot_activation_pending/);
    ready=true;
    state=await pilot.start(actor,{...launch,retry:true});
    assert.equal(state.event.status,'active');
    assert.equal(state.event.game.status,'open');
    assert.equal(state.event.game.map,draft.map);
    assert.equal(state.event.game.metric,draft.metric);
    assert.equal(Date.parse(state.event.game.endsAt)-Date.parse(state.event.game.startsAt),draft.duration*60000);
    const eventId=opened.db.prepare('SELECT event_id FROM pilot_setup').get().event_id;
    const game=opened.repositories.eventGames.list({eventId})[0];
    await pilot.start(actor,{...launch,retry:true});
    assert.equal(opened.repositories.eventGames.list({eventId}).length,1);
    instant=game.ends_at;
    const projectionService=createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection,clock:()=>new Date(now())});
    let publicationTime=instant;
    const worker=createTournamentPublicationWorker({opened,projectionService,clock:()=>new Date(publicationTime),
      discordClient:{async publishMessage(){return {messageId:'44444444444444444'};}}});
    async function publish() {
      // Outbox writes use the database clock while the event uses a simulated clock.
      const queued=opened.db.prepare("SELECT MAX(next_attempt_at) AS due FROM discord_publication_outbox WHERE event_id=? AND state='queued'").get(eventId);
      publicationTime=[instant,queued.due].filter(Boolean).sort().at(-1);
      await worker.publishPending();
      const receipt=opened.db.prepare('SELECT status,source_version,published_version FROM discord_publications WHERE event_id=?').get(eventId);
      assert.equal(receipt.status,'published');
      assert.equal(receipt.published_version,receipt.source_version);
      return receipt.published_version;
    }
    await scoreAndDeliver({opened,eventId,game,actor,now,projection:projectionService,publish});
    assert.equal((await pilot.get(actor)).event.game.status,'closed');
    await publish();
    instant=publicationTime;
    const closed=opened.repositories.events.transitionStatus({eventId,nextStatus:'closed',actor,reason:'Synthetic closeout',occurredAt:instant}).event;
    instant=closed.appealDeadlineAt;
    await publish();
    assert.equal(opened.repositories.events.transitionStatus({eventId,nextStatus:'archived',actor,reason:'Synthetic archive',occurredAt:instant}).event.status,'archived');
    assert.equal((await pilot.get(actor)).event.game.status,'closed');
  } finally { opened.close(); await fs.rm(dir,{recursive:true,force:true}); }
});

test('four-night Pilot preserves selected workbook inputs from settings through signed standings', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'synthetic-four-night-'));
  const opened=openDatabase({dataDir:dir});
  const actor={identity:'synthetic-four-night-admin',role:'administrator'};
  configureReviewedScores(opened);
  let instant='2026-11-23T16:30:00.000Z';
  const now=()=>instant;
  const setup=createOrganizerSetupDraftService({repository:opened.repositories.organizerSetupDrafts,writeQueue:opened.writeQueue,authorize:()=>true,now});
  let ready=false;
  const readiness=createOrganizerSetupReadinessService({setupDraftService:setup,repository:opened.repositories.organizerSetupReadiness,authorize:()=>true,now,
    prerequisitesProvider:()=>({checks:[{id:'discord-workspace',label:'Synthetic Discord',required:true,status:ready?'ready':'pending'}]})});
  const pilot=createPilotSetupService({opened,setup,readiness,now,applicationReadiness:{getStatus:async()=>({ready:true})},checkAccess:async()=>({ready:true,guildId:'11111111111111111'}),
    provisionWorkspace:async()=>({channels:{'tournament-information':{channelId:'22222222222222222'}}})});
  try {
    let state=await pilot.get(actor);
    const draft=state.draft;
    draft.format='four_night_beta';
    draft.name='Synthetic Four-Night Pilot';
    draft.teamSize=2;
    draft.roster=draft.roster.filter(p=>/[12]$/.test(p.slot)).map(p=>({...p,sample:p.slot.endsWith('2')}));
    draft.discord.server='11111111111111111';
    draft.discord.owner='33333333333333333';
    draft.reader=true;
    draft.nights=createFourNightSchedule(draft).map((night,index)=>({...night,date:`2026-11-${String(24+index).padStart(2,'0')}`,time:'19:00',pool:100,
      room:'Synthetic Training Room',roomInstructions:'Synthetic setup for isolated test only.'}));
    draft.nights[0].formulaInputs={damage:'base_xp'};
    draft.nights[1].formulaInputs={kills:'base_xp'};
    draft.nights[1].map='New Dawn';
    draft.nights[1].mode='Domination';
    draft.nights[3].formulaInputs={damage:'base_xp',kills:'damage'};
    draft.nights[3].requiredMetrics=['kills'];
    state=await pilot.save(actor,{revision:state.revision,draft});
    assert.deepEqual(state.issues.map(issue=>issue.field),[]);
    ready=true;
    state=await pilot.start(actor,{revision:state.revision,reviewKey:state.reviewKey});
    const eventId=opened.db.prepare('SELECT event_id FROM pilot_setup').get().event_id;
    const games=opened.repositories.eventGames.list({eventId});
    assert.equal(state.event.status,'active');
    assert.deepEqual(games.map(game=>game.score_kind),['damage','kills','race','grand']);
    assert.deepEqual(games.map(game=>game.primary_metric),['base_xp','base_xp',null,null]);
    assert.equal(games[1].map_name,'New Dawn');
    assert.equal(games[1].battle_mode,'Domination');
    assert.equal(games[0].map_name,draft.map);
    assert.throws(()=>opened.db.prepare("UPDATE event_games SET primary_metric='fires' WHERE game_id=?").run(games[1].game_id),/primary metric|immutable/);
    assert.deepEqual(games.map(game=>game.status),['open','planned','planned','planned']);
    const participants=opened.repositories.events.getEventDetails({eventId}).participants
      .filter(person=>['participant','captain'].includes(person.eventRole) && person.rosterAssignment!=='Sample slot');
    assert.equal(participants.length,2);
    const scoringRoster=opened.repositories.eventGames.getRoundEvidence({eventId,roundNumber:1}).participants;
    assert.deepEqual(scoringRoster.map(person=>person.participant_id).sort(),participants.map(person=>person.participantId).sort(),
      'four-night sample roster placeholders must not become score-eligible participants');
    const roundScoring=createRoundCalculationService({opened,now:()=>new Date(instant)});
    for(let roundNumber=1;roundNumber<=4;roundNumber++) {
      const game=opened.repositories.eventGames.list({eventId}).find(item=>item.round_number===roundNumber);
      if(roundNumber>1) {
        instant=game.starts_at;
        opened.repositories.eventGames.transition({gameId:game.game_id,nextStatus:'open',actor,reason:'Synthetic next night after prior reviewed score',occurredAt:instant});
      }
      const scoreKind=['damage','kills','race','grand'][roundNumber-1];
      for(const [index,person] of participants.entries()) {
        const submissionId=reviewedScore({opened,eventId,game,person,index,actor});
        assert.equal(opened.db.prepare('SELECT status FROM submissions WHERE submission_id=?').get(submissionId).status,'completed');
        if(scoreKind==='race'||scoreKind==='grand') {
          const metricCode=scoreKind==='race'?'race_elapsed_seconds':'grand_elapsed_seconds';
          opened.repositories.eventGames.recordTimingInput({gameId:game.game_id,participantId:person.participantId,metricCode,
            value:100+roundNumber*10+index,reason:`Synthetic night ${roundNumber} verified timing input`,sourceReference:`synthetic:${submissionId}`,
            idempotencyKey:`synthetic-time-${roundNumber}-${index}`,actor,recordedAt:instant});
        }
      }
      instant=game.ends_at;
      opened.repositories.eventGames.transition({gameId:game.game_id,nextStatus:'closed',actor,reason:'Synthetic evidence reviewed; night complete',occurredAt:instant});
      const nextGame=roundNumber<4?opened.repositories.eventGames.list({eventId}).find(item=>item.round_number===roundNumber+1):null;
      if(nextGame) assert.throws(()=>opened.repositories.eventGames.transition({gameId:nextGame.game_id,nextStatus:'open',actor,
        reason:'Synthetic sequential gate before score',occurredAt:instant}),/Finish and score preceding Pilot nights first/);
      const mapped=mapRoundScoringInputs({evidence:opened.repositories.eventGames.getRoundEvidence({eventId,roundNumber}),
        classWeights:{Destroyer:1,Cruiser:1,Battleship:1}});
      assert.equal(mapped.ready,true,JSON.stringify(mapped.blockers));
      if(roundNumber!==3){
        assert.deepEqual(mapped.players.map(p=>roundNumber===4?p.games[0].damage:p.games[0].metric).sort(),[101,102]);
        if(roundNumber===4)assert.deepEqual(mapped.players.map(p=>p.games[0].kills).sort(),[31000,31500]);
      }
      const calculation=await roundScoring.calculate({eventId,roundNumber,actor});
      assert.equal(calculation.stored,true,`night ${roundNumber} ${scoreKind} should calculate: ${JSON.stringify(calculation.blockers||[])}`);
      assert.equal(calculation.results.length,2,`night ${roundNumber} should score both participants`);
    }
    const finalGames=opened.repositories.eventGames.list({eventId});
    assert.ok(finalGames.every(game=>game.status==='closed'));
    const projection=createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection,clock:()=>new Date(instant)});
    opened.repositories.publicationOutbox.configureDiscordPublication({
      publicationId:'pub_four_night_signed_standings',eventId,channelId:'44444444444444444',enabled:true,now:instant,
    });
    await approveResults({opened,eventId,actor,now});
    const queued=opened.db.prepare("SELECT MAX(next_attempt_at) AS due FROM discord_publication_outbox WHERE event_id=? AND state='queued'").get(eventId);
    const publicationTime=[instant,queued.due].filter(Boolean).sort().at(-1);
    const publication=createTournamentPublicationWorker({opened,projectionService:projection,clock:()=>new Date(publicationTime),
      discordClient:{async publishMessage(){return {messageId:'44444444444444444'};}}});
    await publication.publishPending();
    const receipt=opened.db.prepare('SELECT published_version FROM discord_publications WHERE event_id=?').get(eventId);
    const snapshot=projection.buildSnapshot({eventCode:opened.repositories.events.getEventDetails({eventId}).event.eventCode,sourceVersion:receipt.published_version,publishedAt:instant});
    assert.equal(snapshot.standings.length,2);
    assert.ok(snapshot.standings.every(item=>item.scoreTotalMicrounits>0));
    const signerStore=new Map();
    const signer=createParticipantSnapshotSigningService({store:{async get(key){return signerStore.get(key);},async set(key,value){signerStore.set(key,value);}}});
    const exporter=createParticipantViewerUpdateExportService({eventsRepository:opened.repositories.events,projection,signer,
      auditRepository:opened.repositories.adminAudit,clock:()=>new Date(instant)});
    const update=await exporter.exportUpdate({actor,eventId});
    const {publicKeyPem,keyId}=await signer.getPublicKey();
    const viewer=await startParticipantViewer({eventCode:update.eventCode,snapshotPublicKeyPem:publicKeyPem,snapshotKeyId:keyId});
    try {
      const launch=new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
      const response=await fetch(viewer.origin+'/api/import-signed-update',{method:'POST',headers:{origin:viewer.origin,
        'content-type':'application/json','x-dwbot-viewer-launch-token':launch},body:JSON.stringify({envelope:update.envelope})});
      assert.equal(response.status,200);
      const imported=await response.json();
      assert.deepEqual(imported.snapshot.standings,update.envelope.snapshot.standings);
      assert.equal(imported.snapshot.standings.length,2);
    } finally {await viewer.close();}
  } finally {opened.close();await fs.rm(dir,{recursive:true,force:true});}
});

async function exerciseConfirmation(saved, fetch, onWait = () => {}) {
  const script = await fs.readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const start = script.indexOf("byId('confirm-offline-delivery')?.addEventListener");
  const end = script.indexOf("byId('download-reader-history')?.addEventListener", start);
  assert.ok(start >= 0 && end > start);
  let click;
  const field = {value:saved.eventId, addEventListener:(_,fn)=>{click=fn;}};
  const context = {
    offlineDownload:saved, signedViewerUpdateBusy:false, byId:()=>field, sessionToken:'synthetic',
    window:{confirm:()=>true}, fetch, AbortSignal, updateSignedViewerUpdateControls(){},
    statusText:(_,text)=>{context.message=text;}, setTimeout:resolve=>{onWait(field);resolve();},
  };
  runInNewContext(script.slice(start,end),context);
  await click();
  assert.equal(context.signedViewerUpdateBusy,false);
  return context;
}

test('offline confirmation bounds retries and stops on rejection or event change',async()=>{
  const saved={eventId:'sample',hash:'a'.repeat(64),fileName:'sample.json'};
  for(const status of [403,409,503]){
    let calls=0;
    const result=await exerciseConfirmation(saved,async()=>{calls++;return new Response(null,{status});});
    assert.equal(calls,status===503?2:1);
    assert.equal(result.offlineDownload,status===409?null:saved);
    assert.match(result.message,status===409?/no longer current/:new RegExp(String(status)));
  }
  let calls=0;
  await exerciseConfirmation(saved,async()=>{calls++;throw new TypeError('offline');},field=>{field.value='other';});
  assert.equal(calls,1);
});

test('offline final standings require confirmed full distribution before close and archive',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'synthetic-single-page-'));
  let opened=openDatabase({dataDir:dir});
  const actor={identity:'synthetic-admin',role:'administrator'};
  configureReviewedScores(opened);
  let instant='2026-11-23T16:30:00.000Z';
  const now=()=>instant;
  const setup=createOrganizerSetupDraftService({repository:opened.repositories.organizerSetupDrafts,writeQueue:opened.writeQueue,authorize:()=>true,now});
  const readiness=createOrganizerSetupReadinessService({setupDraftService:setup,repository:opened.repositories.organizerSetupReadiness,authorize:()=>true,now,
    prerequisitesProvider:()=>({checks:[{id:'discord-workspace',label:'Synthetic Discord',required:true,status:'not_applicable'}]})});
  const pilot=createPilotSetupService({opened,setup,readiness,discordEnabled:false,applicationReadiness:{getStatus:async()=>({ready:true})},now,checkAccess:async()=>assert.fail('Discord offline'),
    provisionWorkspace:async()=>assert.fail('Discord offline')});
  try {
    let state=await pilot.get(actor);
    assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM events').get().n,0);
    const draft=state.draft;
    draft.name='Synthetic Single-Page Pilot';
    draft.teamSize=1; draft.roster=draft.roster.filter(p=>p.slot.endsWith('1')).map(p=>({...p,sample:false}));
    state=await pilot.save(actor,{revision:state.revision,draft});
    assert.deepEqual(state.issues.map(i=>i.field),[]);
    assert.ok(state.artifacts);
    const launch={revision:state.revision,reviewKey:state.reviewKey};
    await assert.rejects(pilot.start(actor,{...launch,reviewKey:'invalid'}),/pilot_revision_changed/);
    await fs.writeFile(path.join(dir,'communication-mode.json'),JSON.stringify({version:1,mode:'offline',revision:1}));
    await pilot.start(actor,launch);
    const eventId=opened.db.prepare('SELECT event_id FROM pilot_setup').get().event_id;
    const game=opened.repositories.eventGames.list({eventId})[0];instant=game.ends_at;
    const repositories=opened.repositories;
    const clock=()=>new Date(now());
    const scores=createRoundCalculationService({opened,now:clock});
    const participants=repositories.events.getEventDetails({eventId}).participants.filter(p=>['participant','captain'].includes(p.eventRole));
    const calculate=()=>scores.calculate({eventId,roundNumber:game.round_number,actor});
    assert.ok(participants.length>=2);
    assert.equal((await calculate()).stored,false);
    for(const [index,person] of participants.entries())reviewedScore({opened,eventId,game,person,index,actor});
    repositories.eventGames.transition({gameId:game.game_id,nextStatus:'closed',actor,reason:'Synthetic game complete',occurredAt:now()});
    const result=await calculate();
    assert.equal(result.stored,true,JSON.stringify(result));
    t.mock.timers.enable({apis:['Date'],now:Date.parse(instant)});
    const origin = performance.now() - tournamentTimeMs();
    t.mock.method(performance,'now',()=>origin + Date.now() + 10);
    await approveResults({opened,eventId,actor,now,manual:true});

    const store=new Map();
    const signer=createParticipantSnapshotSigningService({store:{async get(key){return store.get(key);},async set(key,value){store.set(key,value);}}});
    const app=await startLocalServer({opened,dataDir:dir,port:0,env:{},participantSnapshotSigner:signer,resolveLocalActor:async()=>actor});

    try {
      const headers={origin:app.origin,'content-type':'application/json'};
      const post=(url,body)=>fetch(app.origin+'/api/'+url,{method:'POST',headers,body:JSON.stringify(body)});
      const session=await post('session',{launchToken:app.launchToken});
      headers['x-dwbot-session-token']=(await session.json()).sessionToken;
      const route='events/'+eventId+'/participant-viewer-update';
      const first=await (await post(route,{})).json();
      assert.equal(first.confirmOfflineDelivery,true);
      const transition=nextStatus=>post('events/'+eventId+'/status',{nextStatus,reason:'Offline lifecycle'});
      const confirm=confirmDelivery=>post(route,{confirmDelivery});
      assert.equal((await confirm('0'.repeat(64))).status,409);
      assert.equal((await (await transition('closed')).json()).error,'participant_hub_not_current');
      let receipt, calls=0;
      const recovered=await exerciseConfirmation({eventId,hash:first.sha256,fileName:first.fileName},async(url,options)=>{
        assert.equal(url,'/api/'+route);
        assert.deepEqual(JSON.parse(options.body),{confirmDelivery:first.sha256});
        const response=await confirm(first.sha256);
        if(++calls===1){
          receipt=await response.json();
          throw new TypeError('response lost after commit');
        }
        return response;
      });
      assert.equal(calls,2);
      assert.equal(recovered.offlineDownload,null);
      assert.match(recovered.message,/distribution recorded/);
      assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='participant.viewer_update.delivered' AND target_id=?").get(eventId).n,1);
      assert.ok(receipt.deliveredAt);
      assert.deepEqual(await (await confirm(first.sha256)).json(),receipt);
      const closed=await (await transition('closed')).json();
      assert.equal(closed.event?.status,'closed',JSON.stringify(closed));
      assert.equal((await confirm(first.sha256)).status,409);
      assert.equal((await (await transition('archived')).json()).error,'appeal_window_open');
      instant=closed.event.appealDeadlineAt;
      t.mock.timers.setTime(Date.parse(instant));
      assert.equal((await (await transition('archived')).json()).error,'participant_hub_not_current');
      const second=await (await post(route,{})).json();
      assert.equal((await confirm(second.sha256)).status,200);
      assert.equal((await (await transition('archived')).json()).event.status,'archived');
    } finally { await app.close(); }
    assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM discord_publications').get().n,0);
    repositories.publicationOutbox.configureDiscordPublication({
      publicationId:'offline-test',eventId,channelId:'333333333333333333',now:instant
    });
    const deliveries=[];
    let reads=0;
    const restart=async verify=>{
      opened.close();
      opened=openDatabase({dataDir:dir});
      const app=await startLocalServer({opened,dataDir:dir,port:0,env:{},participantSnapshotSigner:signer,
        resolveLocalActor:async()=>actor,
        publicationCredentialStore:{async get(key){
          if(key!=='discord-bot-token')return null;
          reads++;
          return 'synthetic-test-only-'.repeat(3);
        }},
        discordWebSocketImpl:class {constructor(){throw Error('Unexpected gateway');}},
        fetchImpl:async(url,options)=>{
          const author={id:'666666666666666666',bot:true};
          if(options.method==='GET' && new URL(url).pathname.endsWith('/users/@me'))return Response.json(author);
          deliveries.push([options.method,new URL(url).pathname]);
          return Response.json({...JSON.parse(options.body),id:'44444444444444444',author,channel_id:'555555555555555555'});
        }});
      try{
        const headers={origin:app.origin,'content-type':'application/json'};
        const session=await fetch(app.origin+'/api/session',{method:'POST',headers,body:JSON.stringify({launchToken:app.launchToken})});
        headers['x-dwbot-session-token']=(await session.json()).sessionToken;
        await verify(body=>fetch(app.origin+'/api/setup/communication-mode',{headers,...(body?{method:'POST',body:JSON.stringify(body)}:{})}));
      }finally{await app.close();}
    };
    let digest;
    await restart(async request=>{
      const next=await (await request({mode:'discord',revision:1})).json();
      assert.equal(next.activeMode,'offline');
      assert.equal(next.review.targets.length,1);
      assert.equal(next.review.events[0].scores,participants.length);
      assert.equal(next.review.events.find(e=>e.code===next.review.targets[0].eventCode)?.status,'archived');
      digest=next.review.digest;
      assert.equal((await request({approveDigest:digest})).status,200);
    });
    opened.db.prepare('UPDATE discord_publications SET channel_id=? WHERE event_id=?').run('555555555555555555',eventId);
    await restart(async request=>{
      assert.equal(reads,0);
      assert.deepEqual(deliveries,[]);
      const held=await (await request()).json();
      assert.equal(held.activeMode,'offline');
      assert.equal(held.review.approved,false);
      assert.equal((await request({approveDigest:digest})).status,409);
      assert.equal((await request({approveDigest:held.review.digest})).status,200);
      assert.equal(reads,0);
    });
    for(let i=0;i<2;i++)await restart(async request=>{
      assert.equal((await (await request()).json()).activeMode,'discord');
      assert.equal(deliveries.length,1,JSON.stringify(deliveries));
      assert.equal(deliveries[0][0],'POST');
      assert.ok(deliveries[0][1].endsWith('/channels/555555555555555555/messages'));
    });
    const publication=opened.db.prepare('SELECT status,source_version,published_version FROM discord_publications WHERE event_id=?').get(eventId);
    assert.equal(publication.status,'published');
    assert.equal(publication.source_version,publication.published_version);
  } finally { opened.close(); await fs.rm(dir,{recursive:true,force:true}); }
});
