import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {matchEvent} from './helpers/reader-match-event.js';
import {createReaderMatchReports,verifiedMatchFields} from '../src/application/reader-match-reports.js';
import {createParticipantReadOnlyGateway} from '../src/application/participant-read-only-gateway.js';
import {startParticipantReadOnlyGatewayServer} from '../src/runtime/participant-read-only-gateway-server.js';
import {createPublicTournamentProjectionService} from '../src/application/public-tournament-projection.js';
import {matchRequest,reportMetrics} from '../src/participant-viewer/match-request.js';
import {SINGLE_METRIC_PRIMARY_IDS} from '../src/scoring/metric-catalog.js';
import {createTournamentActivity} from '../src/application/tournament-activity.js';
import {createRoundCalculationService} from '../src/application/round-calculation.js';
import {readTeamOutcome} from '../src/persistence/team-outcomes.js';
import {createParticipantDiscordOperationsService} from '../src/application/participant-tournament-chat.js';
import {mapRoundScoringInputs} from '../src/scoring/round-input-mapping.js';
import {createParticipantScreenshotEvidenceService} from '../src/application/participant-screenshot-evidence.js';
import {syntheticPng} from './helpers/synthetic-images.js';
import {participantEvidenceRequests} from '../src/application/replay-disputes.js';
import {requestedEvidenceAvailable} from '../src/participant-viewer/match-request.js';

test('the Reader and organizer share a closed measurement schema for the 19 selectable metrics',()=>{
  assert.deepEqual([...reportMetrics].sort(),[...SINGLE_METRIC_PRIMARY_IDS].sort());
  const body={eventCode:'SYNTHETIC',gameId:'match_1',retryKey:randomUUID(),revision:'a'.repeat(64),confirmed:true,
    arenaId:'123',outcome:'draw',values:[{id:'damage',value:0,source:'participant_correction',original:10}]};
  assert.deepEqual(matchRequest(body),body);
  for(const extra of [{confirmed:false},{outcome:'other'},{arenaId:123},{arenaId:'0123'},{arenaId:null},
    {machine:'exclude'},{gameId:'a/b'},{player:'exclude'},{values:[...body.values,...body.values]},
    {values:[{id:'raw_xp',value:10,source:'participant'}]},{values:[{...body.values[0],line:'exclude'}]},
    {values:[{id:'ship_xp',value:7,source:'local_measurement'}]},{values:[{id:'kills',value:1.5,source:'participant'}]},
    {values:[{id:'damage',value:-1,source:'participant'}]},{values:[{id:'damage',value:'15',source:'participant'}]}])
    assert.equal(matchRequest({...body,...extra}),null);
});

test('equal timestamps select the later open tournament even when its ID sorts first',async t=>{
  const {opened}=await matchEvent(t);
  const insert=opened.db.prepare(`INSERT INTO organizer_setup_drafts
    (setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at)
    SELECT ?,registry_version,answers_json,'in_progress',1,created_by,updated_by,created_at,updated_at
    FROM organizer_setup_drafts ORDER BY rowid LIMIT 1`);
  insert.run('zz-first');
  insert.run('aa-second');
  assert.equal(opened.repositories.organizerSetupDrafts.getLatestOpenDraft().draftId,'aa-second');
});

test('two overlapping tournaments share a roster identity but isolate assignments, sessions, receipts and retries',async t=>{
  const first=await matchEvent(t);
  const other=await first.overlap();
  const {opened,actor,clock,participants}=first;
  const {participantId}=participants[0];
  const gateway=createParticipantReadOnlyGateway({eventsRepository:opened.repositories.events,
    projection:createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection,clock}),
    auditRepository:opened.repositories.adminAudit,readerReports:createReaderMatchReports(opened,clock),
    acceptReplaySubmission:()=>assert.fail('Unexpected raw evidence'),getRouteStatus:()=>({state:'ready',routeState:'ready'})});
  const server=await startParticipantReadOnlyGatewayServer({gateway});
  t.after(()=>server.close());
  async function connect({eventCode,eventId}){
    const invite=await gateway.issueInvite({actor,eventId,participantId});
    const session=await gateway.exchangeViewerCode({eventCode,code:invite.code,browser:true});
    const authorization='Bearer '+session.token;
    const call=async(body={eventCode},expected=200)=>{
      const response=await fetch(server.baseUrl+'/v1/match-reports',{method:'POST',
        headers:{authorization,'content-type':'application/json'},body:JSON.stringify(body)});
      assert.equal(response.status,expected);
      return response.json();
    };
    return {call,revoke:()=>gateway.revokeViewerSession({authorization})};
  }
  const a=await connect(first),b=await connect(other),backup=await connect(first);
  const [scopeA,scopeB]=await Promise.all([a.call(),b.call()]);
  assert.notEqual(scopeA.scope,scopeB.scope);
  assert.equal(scopeA.scope,(await backup.call()).scope);
  assert.deepEqual(scopeA.matches.map(m=>m.gameId),[first.gameId]);
  assert.deepEqual(scopeB.matches.map(m=>m.gameId),[other.gameId]);
  const body=await first.report(0);
  await b.call(body,403);
  const wrong=await b.call({...body,eventCode:other.eventCode});
  assert.equal(wrong.error,'assignment_changed');
  const receipt=await a.call(body);
  assert.equal(receipt.status,'received');
  const {retryKey}=body;
  assert.deepEqual(await backup.call({gameId:first.gameId,eventCode:first.eventCode,retryKey}),receipt);
  assert.equal((await b.call({gameId:other.gameId,eventCode:other.eventCode,retryKey})).status,'not_received');
  const replacement={...body,eventCode:other.eventCode,gameId:other.gameId,revision:scopeB.matches[0].revision,
    values:[{id:'damage',value:300,source:'participant'}]};
  const second=await b.call(replacement);
  assert.equal(second.status,'received');
  assert.notEqual(receipt.submissionId,second.submissionId);
  assert.equal((await a.call()).matches[0].receipt.reportId,receipt.reportId);
  assert.equal((await b.call()).matches[0].receipt.reportId,second.reportId);
  await a.revoke();
  await a.call(body,401);
  assert.equal((await backup.call(body)).reportId,receipt.reportId);
  assert.equal((await b.call(replacement)).reportId,second.reportId);
  assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM reader_match_reports').get().n,2);
});

test('only assigned reviewed match values can be prefilled and claiming organizer verification is insufficient',async t=>{
  const {opened,send,report,participants,gameId,eventId}=await matchEvent(t,{requiredMetrics:['kills','base_xp']});
  const body=await report(0);
  const forged=structuredClone(body);
  forged.values[0].source='organizer_verified';
  assert.equal((await send(0,forged)).error,'check_measurements');
  const {submissionId}=await send(0,body);
  const scope={gameId,eventId,submissionId,participantId:participants[0].participantId};
  const {db}=opened;
  const read=(override={})=>verifiedMatchFields(db,{...scope,...override});
  assert.deepEqual(read(),{});
  const fields=db.prepare('SELECT field_name FROM reconciled_fields JOIN reconciled_records USING(record_id) WHERE submission_id=?').all(submissionId);
  const reviewed={result:'loss',damage:1,kills:0,xp:450,player:'Not a match field'};
  const record={recordId:randomUUID(),submissionId,recordSchemaVersion:'v1',status:'complete',
    selectedAt:new Date(Date.parse(db.prepare('SELECT selected_at FROM reconciled_records WHERE submission_id=?').get(submissionId).selected_at)+1000).toISOString(),
    reconciliationMethod:'review',reconciliationVersion:'1'};
  const add=()=>opened.repositories.reconciliations.createRecord({record,requiredFields:['result','damage','xp','kills'],
    fields:fields.map(({field_name:fieldName})=>({fieldName,selectedCandidateId:null,
      selectedValue:reviewed[fieldName]??null,reviewState:Object.hasOwn(reviewed,fieldName)?'human_reviewed':'absent'}))});
  add();
  assert.deepEqual(read(),{outcome:'loss',damage:1,kills:0,base_xp:450});
  assert.deepEqual(read({participantId:participants[1].participantId}),{});
  assert.deepEqual(read({gameId:'other-game'}),{});
  assert.deepEqual(read({eventId:'other-event'}),{});
  record.recordId=randomUUID();
  add();
  assert.deepEqual(read(),{});
});

test('a confirmed zero in the Reader satisfies the matching Discord status request for that participant only',async t=>{
  const {opened,send,report,participants,clock}=await matchEvent(t,{metric:'spotting_damage'});
  const {submissionId}=await send(0,await report(0,{values:[{id:'spotting_damage',value:0,source:'participant'}]}));
  const service=createParticipantDiscordOperationsService({opened,guildId:'11111111111111111',clock,
    discordClient:{async publishMessage(){throw Error('The status check must stay local');}}});
  const status=i=>service.dispatch({requestId:'act_'+randomUUID().replaceAll('-',''),eventCode:participants[i].eventCode,
    participantId:participants[i].participantId,operationId:'get-my-submission-status',schemaVersion:1,
    idempotencyKey:'reader-match-status-check-0001',payload:{submissionId},createdAt:Date.now(),expiresAt:Date.now()+120000,attempt:1});
  const own=await status(0);
  assert.equal(own.status,'completed',JSON.stringify(own.result));
  assert.ok(own.result.allowedManualMetrics.includes('spotting_damage'));
  assert.equal(own.result.requiredManualMetrics.includes('spotting_damage'),false);
  assert.equal((await status(1)).result.reasonCode,'not_authorized');
});

test('confirmed fields are bound to the frozen roster, assignment and session even on retry',async t=>{
  const {opened,eventId,eventCode,gameId,game,participants,send,report,close,setTime}=await matchEvent(t,{requiredMetrics:['kills']});
  setTime(new Date(Date.parse(game.starts_at)-1).toISOString());
  const first=await send(0),other=await send(1);
  assert.equal(first.matches[0].state,'scheduled');
  assert.notEqual(first.scope,other.scope);
  assert.ok(!JSON.stringify(first).includes(participants[1].participantId));
  setTime(game.ends_at);
  const body=await report(0);
  assert.equal(body.values.length,2);
  assert.equal((await send(1,body)).error,'assignment_changed');
  assert.equal((await send(0,{...body,values:body.values.slice(0,1)})).error,'check_measurements');
  await assert.rejects(send(0,body,()=>false),{status:403});
  assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM submissions').get().n,0);
  const check={eventCode,gameId,retryKey:body.retryKey};
  assert.equal((await send(0,check)).status,'not_received');
  const [receipt,retry]=await Promise.all([send(0,body),send(0,body)]);
  assert.equal(receipt.status,'received',JSON.stringify(receipt));assert.deepEqual(retry,receipt);
  assert.equal((await send(0,{...body,outcome:'loss'})).error,'different_report');
  assert.equal((await send(0,{...body,retryKey:randomUUID(),outcome:'loss'})).error,'already_reported');
  assert.deepEqual(await send(0,{...body,retryKey:randomUUID()}),receipt);
  assert.equal((await send(1,check)).status,'not_received');
  assert.equal((await send(1,await report(1,{arenaId:'999'}))).error,'battle_mismatch');
  assert.equal((await send(1,await report(1))).status,'received');
  close();
  assert.deepEqual(await send(0,check),receipt);
  assert.deepEqual(await send(0,body),receipt);
  const result=readTeamOutcome(opened.db,eventId,gameId);
  assert.equal(result.pending,false);assert.equal(result.claims.length,2);
  assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM submission_game_assignments').get().n,2);
});

for (const corrected of [false,true]) test('opposing captains have one dispute with an atomic '+(corrected?'typed':'submitted')+' decision',async t=>{
  const {opened,eventId,gameId,game,clock,actor,send,report,close}=await matchEvent(t,{metric:'spotting_damage'});
  const activity=createTournamentActivity({opened,now:clock});
  const state=body=>activity.execute({eventId,actor,body});
  const scores=createRoundCalculationService({opened,now:clock});
  const calculate=()=>scores.calculate({eventId,roundNumber:game.round_number,actor});
  const one=await report(0,{values:[{id:'spotting_damage',value:0,source:'participant'}]});
  assert.equal((await send(0,one)).status,'received');
  assert.equal((await send(1,await report(1,{outcome:'win'}))).status,'action_needed');
  close();
  assert.equal((await calculate()).stored,false);
  const issues=(await state()).items.filter(i=>i.code==='reader_match_conflict');
  assert.equal(issues.length,1);
  const issue=issues[0];
  const decision={action:'resolve_outcome',gameId,confirmed:true,revision:issue.revision,
    ...(corrected?{outcome:'draw',reason:'Both captains confirmed a draw.'}:{reportId:issue.claims[0].reportId})};
  await assert.rejects(state({...decision,revision:'f'.repeat(64)}),{code:'match_outcome_changed'});
  const results=await Promise.allSettled([state(decision),state(decision)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='fulfilled').value.recalculated,true);
  const history=(await state()).outcomeDecisions;
  assert.equal(history.length,1);assert.equal(history[0].team,issue.first);
  assert.equal((await state()).items.some(i=>i.control==='outcome'),false);
  assert.equal((await send(0,one)).status,'received');
  const evidence=opened.repositories.eventGames.getRoundEvidence({eventId,roundNumber:game.round_number});
  const mapped=mapRoundScoringInputs({evidence,classWeights:{Destroyer:1,Cruiser:1,Battleship:1}});
  assert.ok(mapped.ready,JSON.stringify(mapped.blockers));
  const actual=await calculate();
  assert.equal(actual.stored,true,JSON.stringify(actual.blockers));
  assert.equal(opened.db.prepare("SELECT COUNT(*) n FROM admin_audit_events WHERE action='reader.match.outcome'").get().n,1);
  const saved=readTeamOutcome(opened.db,eventId,gameId);
  assert.equal(saved.reviewed,true);assert.equal(saved.outcome,corrected?'draw':issue.claims[0].normalized);
});

test('a required replay or organizer measurement review cannot be waived by the Reader',async t=>{
  const {send,opened}=await matchEvent(t,{evidence:{replay:'required',python_log:'required'}});
  const state=await send(0);
  assert.equal(state.matches[0].state,'waiting_for_replay');
  assert.equal(state.matches[0].logMetric,'damage');
  assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM reader_match_reports').get().n,0);
});

for(const perGameEvidence of [false,true]) test('manual score requires independent screenshot receipt and review, scoped='+perGameEvidence,async t=>{
  const {opened,send,report,participants,eventId,eventCode,gameId,actor,clock}=await matchEvent(t,
    {evidence:{team_score:'required'},perGameEvidence});
  const body=await report(0);
  const receipt=await send(0,body);
  assert.equal(receipt.needsScreenshot,true);
  assert.equal(receipt.status,'action_needed');
  const participantId=participants[0].participantId;
  const messages=()=>({requests:participantEvidenceRequests(opened,eventId,participantId)});
  const [proof]=messages().requests;
  assert.equal(proof.gameId,perGameEvidence?gameId:null);
  assert.equal(proof.kind,'team_score');
  assert.equal(requestedEvidenceAvailable(proof,messages()),true);
  assert.equal(requestedEvidenceAvailable({...proof,submissionId:'other'},messages()),false);
  const service=createParticipantScreenshotEvidenceService({opened,now:clock});
  const file={eventCode,participantId,uploadId:randomUUID(),screenshotKind:proof.kind,gameId:proof.gameId,
    privacyAcknowledged:true,filename:'synthetic.png',declaredMediaType:'image/png',
    bytes:syntheticPng(640,480),relatedSubmissionId:receipt.submissionId};
  await assert.rejects(service.submit({...file,participantId:participants[1].participantId}),{code:'related_submission_not_authorized'});
  await assert.rejects(service.submit({...file,gameId:'different'}));
  const submitted=await service.submit(file);
  assert.equal(submitted.imageRecognitionPerformed,false);
  assert.equal(requestedEvidenceAvailable(proof,messages()),false);
  assert.equal((await send(0,body)).status,'action_needed');
  await service.review({uploadId:file.uploadId,actor,decision:'accepted',reason:'Checked the game and team.'});
  assert.equal((await send(0,body)).status,'received');
  const evidence=opened.repositories.eventGames.getRoundEvidence({eventId,roundNumber:1});
  assert.equal(evidence.assignments[0].evidenceBlockers.some(item=>item.category==='team_score'),false);
});
