import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {openDatabase} from '../src/persistence/database.js';
import {createOrganizerSetupDraftService} from '../src/application/organizer-setup-drafts.js';
import {createOrganizerSetupReadinessService} from '../src/application/organizer-setup-readiness.js';
import {createPilotSetupService} from '../src/application/pilot-setup.js';

import {createReplaySubmissionService} from '../src/application/replay-submissions.js';
import {createPythonLogCandidateParser} from '../src/replay/python-log-candidate-parser.js';
import {createLogResultReviewService} from '../src/application/log-result-review.js';
import {createCorrectionService} from '../src/application/corrections.js';
import {createPythonLogCandidateReconciliationService} from '../src/application/python-log-candidate-reconciliation.js';
import {createRoundCalculationService} from '../src/application/round-calculation.js';
import {createPublicTournamentProjectionService} from '../src/application/public-tournament-projection.js';
import {createTournamentPublicationWorker} from '../src/application/tournament-publication-worker.js';
import {createParticipantSnapshotSigningService} from '../src/application/participant-snapshot-signing.js';
import {createParticipantViewerUpdateExportService} from '../src/application/participant-viewer-update-export.js';
import {startParticipantViewer} from '../src/participant-viewer/server.js';
import {fileURLToPath} from 'node:url';
import {createFourNightSchedule} from '../src/domain/four-night-beta.js';

function retainSyntheticReplay(opened,submissionId,createdAt) {
  opened.db.prepare("INSERT INTO replay_artifacts(replay_artifact_id,submission_id,storage_key,sha256,media_type,byte_length,original_filename,created_at) VALUES(?,?,?,?,'application/x-world-of-warships-replay',100,?,?)")
    .run(`synthetic-replay-${submissionId}`,submissionId,`replays/${submissionId}/synthetic.wowsreplay`,'c'.repeat(64),'synthetic.wowsreplay',createdAt);
}

async function scoreAndDeliver({opened,eventId,game,actor,now,projection,publish}) {
  const repositories=opened.repositories;
  const clock=()=>new Date(now());
  const log=await fs.readFile(new URL('./fixtures/synthetic-route-r78/python.log',import.meta.url));
  const pythonExecutable=fileURLToPath(new URL('../packaging/windows/dist/application-stage-final-candidate/python/python.exe',import.meta.url));
  const intake=createReplaySubmissionService({opened,battleLogParser:createPythonLogCandidateParser({pythonExecutable}),now:clock});
  const corrections=createCorrectionService({opened,reconciliationMethod:'record-specific',authorizeLocalAdministrator:async()=>true,now});
  const review=createPythonLogCandidateReconciliationService({opened,authorizeLocalAdministrator:async()=>true,now:clock});
  const scores=createRoundCalculationService({opened,now:clock});
  const participants=repositories.events.getEventDetails({eventId}).participants.filter(p=>['participant','captain'].includes(p.eventRole));
  const calculate=()=>scores.calculate({eventId,roundNumber:game.round_number,actor});
  assert.equal(participants.length,2);
  for(const [index,player] of participants.entries()) {
    const received=await intake.submitScoreCollection({eventId,participantId:player.participantId,idempotencyKey:'synthetic-continuous-'+index,
      intakeSource:'discord',battleLog:{filename:'python.log',bytes:index===0 ? log : Buffer.from(log.toString().replaceAll('987654321','987654322'))}});
    assert.equal(received.logCorrelationStatus,'matched');
    assert.equal(received.status,'review_required');
    const submissionId=received.submissionId;
    retainSyntheticReplay(opened,submissionId,now());
    const recordId=opened.db.prepare('SELECT record_id FROM reconciled_records WHERE submission_id=?').get(submissionId).record_id;

    assert.equal((await calculate()).stored,false);
    for(const [fieldName,correctedValue] of Object.entries({result:index===0?'win':'loss',player:player.displayName,map:game.map_name,mode:game.battle_mode,battleStart:game.starts_at})) {
      await corrections.applyCorrection({recordId,fieldName,correctedValue,reason:'Synthetic match context',actor});
    }
    const candidate=repositories.pythonLogCandidates.listForSubmission({submissionId}).find(c=>c.fieldCode==='damage');
    assert.equal((await review.reconcile({actor,candidateId:candidate.candidateId,recordId,fieldName:'damage',
      reason:'Checked against synthetic fixture',sourceComparisonReviewed:true})).selectedValue,31000);
    await createLogResultReviewService({opened,authorizeLocalAdministrator:async()=>true,now:clock}).approve({recordId,actor,reason:'Synthetic log reviewed'});
    repositories.eventGames.assign({submissionId,gameId:game.game_id,actor,evidenceReference:'Synthetic fixture',assignedAt:now()});
  }
  repositories.eventGames.transition({gameId:game.game_id,nextStatus:'closed',actor,reason:'Synthetic game complete',occurredAt:now()});
  const result=await calculate();
  assert.equal(result.stored,true,JSON.stringify(result));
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
    assert.equal(imported.snapshot.standings.length,2);
    assert.ok(imported.snapshot.standings.every(item=>item.scoreTotalMicrounits>0));
  } finally {await viewer.close();}
}

for (const edited of [false,true]) test('single-page Pilot reaches archive with '+(edited?'edited':'default')+' settings', { skip: edited ? false : 'Uses participant raw-log parsing, which is on hold; score-only intake is tested separately.' }, async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'synthetic-single-page-'));
  const opened=openDatabase({dataDir:dir});
  const actor={identity:'synthetic-admin',role:'administrator'};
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
    if (!edited) { draft.teamSize=1; draft.roster=draft.roster.filter(p=>p.slot.endsWith('1')); }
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
    if (!edited) await scoreAndDeliver({opened,eventId,game,actor,now,projection:projectionService,publish});
    else opened.repositories.eventGames.transition({gameId:game.game_id,nextStatus:'closed',actor,reason:'Synthetic game complete',occurredAt:instant});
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

test('four-night Pilot intakes and reviews each night logs before scoring and delivering signed standings', { skip: 'Uses participant raw-log parsing, which is on hold; score-only intake is tested separately.' }, async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'synthetic-four-night-'));
  const opened=openDatabase({dataDir:dir});
  const actor={identity:'synthetic-four-night-admin',role:'administrator'};
  let instant='2026-11-23T16:30:00.000Z';
  const now=()=>instant;
  const setup=createOrganizerSetupDraftService({repository:opened.repositories.organizerSetupDrafts,writeQueue:opened.writeQueue,authorize:()=>true,now});
  let ready=false;
  const readiness=createOrganizerSetupReadinessService({setupDraftService:setup,repository:opened.repositories.organizerSetupReadiness,authorize:()=>true,now,
    prerequisitesProvider:()=>({checks:[{id:'discord-workspace',label:'Synthetic Discord',required:true,status:ready?'ready':'pending'}]})});
  const pilot=createPilotSetupService({opened,setup,readiness,now,checkAccess:async()=>({ready:true,guildId:'11111111111111111'}),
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
    state=await pilot.save(actor,{revision:state.revision,draft});
    assert.deepEqual(state.issues.map(issue=>issue.field),[]);
    ready=true;
    state=await pilot.start(actor,{revision:state.revision,reviewKey:state.reviewKey});
    const eventId=opened.db.prepare('SELECT event_id FROM pilot_setup').get().event_id;
    const games=opened.repositories.eventGames.list({eventId});
    assert.equal(state.event.status,'active');
    assert.deepEqual(games.map(game=>game.score_kind),['damage','kills','race','grand']);
    assert.deepEqual(games.map(game=>game.status),['open','planned','planned','planned']);
    const participants=opened.repositories.events.getEventDetails({eventId}).participants
      .filter(person=>['participant','captain'].includes(person.eventRole) && person.rosterAssignment!=='Sample slot');
    assert.equal(participants.length,2);
    const scoringRoster=opened.repositories.eventGames.getRoundEvidence({eventId,roundNumber:1}).participants;
    assert.deepEqual(scoringRoster.map(person=>person.participant_id).sort(),participants.map(person=>person.participantId).sort(),
      'four-night sample roster placeholders must not become score-eligible participants');
    const parserExecutable=fileURLToPath(new URL('../packaging/windows/dist/application-stage-final-candidate/python/python.exe',import.meta.url));
    const intake=createReplaySubmissionService({opened,battleLogParser:createPythonLogCandidateParser({pythonExecutable:parserExecutable}),now:()=>new Date(instant)});
    const corrections=createCorrectionService({opened,reconciliationMethod:'record-specific',authorizeLocalAdministrator:async()=>true,now:()=>instant});
    const reconciliation=createPythonLogCandidateReconciliationService({opened,authorizeLocalAdministrator:async()=>true,now:()=>new Date(instant)});
    const logApproval=createLogResultReviewService({opened,authorizeLocalAdministrator:async()=>true,now:()=>new Date(instant)});
    const roundScoring=createRoundCalculationService({opened,now:()=>new Date(instant)});
    const fixture=await fs.readFile(new URL('./fixtures/synthetic-route-r78/python.log',import.meta.url),'utf8');
    for(let roundNumber=1;roundNumber<=4;roundNumber++) {
      const game=opened.repositories.eventGames.list({eventId}).find(item=>item.round_number===roundNumber);
      if(roundNumber>1) {
        instant=game.starts_at;
        opened.repositories.eventGames.transition({gameId:game.game_id,nextStatus:'open',actor,reason:'Synthetic next night after prior reviewed score',occurredAt:instant});
      }
      const scoreKind=['damage','kills','race','grand'][roundNumber-1];
      for(const [index,person] of participants.entries()) {
        const arena=String(910000000+roundNumber*10+index);
        const battleTime=game.starts_at.slice(0,19).replace('T',' ');
        const logText=fixture.replace('987654321',arena).replace('2026-11-17 20:15:00',battleTime)
          .replace("'damage': 31000",`'damage': ${31000+roundNumber*1000+index*500}`)
          .replace("'shipsKilled': 2",`'shipsKilled': ${roundNumber+index}`);
        const logPath=path.join(dir,`night-${roundNumber}-participant-${index+1}-python.log`);
        await fs.writeFile(logPath,logText,'utf8');
        const received=await intake.submitScoreCollection({eventId,gameId:game.game_id,participantId:person.participantId,
          idempotencyKey:`synthetic-4night-${roundNumber}-${index}`,intakeSource:'discord',
          battleLog:{filename:'python.log',bytes:await fs.readFile(logPath)}});
        assert.equal(received.status,'review_required',`night ${roundNumber} log intake for ${person.displayName}`);
        assert.equal(received.logCorrelationStatus,'matched',`night ${roundNumber} log parse for ${person.displayName}`);
        const submissionId=received.submissionId;
        retainSyntheticReplay(opened,submissionId,instant);
        opened.repositories.eventGames.associateEvidenceSubmission({submissionId,gameId:game.game_id,evidenceKind:'replay_python_log',
          evidenceCategory:'replay_python_log',actorIdentity:person.participantId,associationMethod:'participant_selected',
          reason:`Synthetic participant selected night ${roundNumber}.`,associatedAt:instant});
        const recordId=opened.db.prepare('SELECT record_id FROM reconciled_records WHERE submission_id=?').get(submissionId).record_id;
        for(const [fieldName,correctedValue] of Object.entries({result:index===0?'win':'loss',player:person.displayName,
          map:game.map_name,mode:game.battle_mode,battleStart:game.starts_at})) {
          await corrections.applyCorrection({recordId,fieldName,correctedValue,reason:`Synthetic night ${roundNumber} match context`,actor});
        }
        const candidates=opened.repositories.pythonLogCandidates.listForSubmission({submissionId});
        const mapped=new Map(candidates.map(candidate=>[candidate.fieldCode,candidate]));
        for(const fieldName of ['damage',...(scoreKind==='kills'||scoreKind==='grand'?['kills']:[])]) {
          const candidate=mapped.get(fieldName);
          assert.ok(candidate,`night ${roundNumber} should provide a mapped ${fieldName} candidate`);
          await reconciliation.reconcile({actor,candidateId:candidate.candidateId,recordId,fieldName,
            reason:`Reviewed synthetic night ${roundNumber} python.log`,sourceComparisonReviewed:true});
        }
        await logApproval.approve({recordId,actor,reason:`Approved synthetic night ${roundNumber} log after source review`});
        opened.repositories.eventGames.assign({submissionId,gameId:game.game_id,actor,evidenceReference:logPath,assignedAt:instant});
        const retained=opened.repositories.submissionEvidence.load({submissionId});
        assert.ok(retained.evidence?.some(item=>item.evidence_type==='participant_python_log'&&item.deletion_state==='present'),
          `night ${roundNumber} log evidence must remain stored`);
        assert.equal(opened.db.prepare('SELECT status FROM submissions WHERE submission_id=?').get(submissionId).status,'completed');
        if(scoreKind==='race'||scoreKind==='grand') {
          const metricCode=scoreKind==='race'?'race_elapsed_seconds':'grand_elapsed_seconds';
          opened.repositories.eventGames.recordTimingInput({gameId:game.game_id,participantId:person.participantId,metricCode,
            value:100+roundNumber*10+index,reason:`Synthetic night ${roundNumber} verified timing input`,sourceReference:`synthetic:${path.basename(logPath)}`,
            idempotencyKey:`synthetic-time-${roundNumber}-${index}`,actor,recordedAt:instant});
        }
      }
      instant=game.ends_at;
      opened.repositories.eventGames.transition({gameId:game.game_id,nextStatus:'closed',actor,reason:'Synthetic evidence reviewed; night complete',occurredAt:instant});
      const nextGame=roundNumber<4?opened.repositories.eventGames.list({eventId}).find(item=>item.round_number===roundNumber+1):null;
      if(nextGame) assert.throws(()=>opened.repositories.eventGames.transition({gameId:nextGame.game_id,nextStatus:'open',actor,
        reason:'Synthetic sequential gate before score',occurredAt:instant}),/Finish and score preceding Pilot nights first/);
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
