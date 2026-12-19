import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { createParticipantScreenshotEvidenceService } from '../src/application/participant-screenshot-evidence.js';
import { syntheticPng } from './helpers/synthetic-images.js';

const now = '2026-11-12T12:00:00.000Z';
const eventEvidenceItems = [
  ['personal_score', 'optional'], ['team_score', 'required'], ['detailed_report', 'optional'],
  ['credits_xp', 'required'], ['replay', 'required'], ['python_log', 'required'],
].map(([id, status]) => ({ id, status }));

async function withScreenshotFixture(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-screenshot-review-'));
  const opened = openDatabase({ dataDir: path.join(root, 'data') });
  try {
    const db = opened.db;
    db.prepare("INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at) VALUES ('p1','12345678901234567','Synthetic Pilot',?,?)").run(now, now);
    db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('e1','SYN1','Synthetic Event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    db.prepare("INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES ('e1','p1','participant',?)").run(now);
    db.prepare("INSERT INTO submissions (submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES ('replay1','e1','p1','synthetic-replay-key','completed',?,'{}')").run(now);
    const configured = {
      configuration: { rulePackage: { evidenceCollectionPolicy: { scope: 'tournament_wide', items: eventEvidenceItems } } },
    };
    const evidenceOpened = {
      ...opened,
      repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => configured } },
    };
    const service = createParticipantScreenshotEvidenceService({ opened: evidenceOpened, now: () => new Date(now) });
    await run({ opened, service, root });
  } finally {
    opened.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('participant screenshot evidence is stored privately and requires administrator review with a reason', async () => {
  await withScreenshotFixture(async ({ opened, service }) => {
    const uploaded = await service.submit({
      eventCode: 'SYN1', participantId: 'p1', uploadId: 'upload-synthetic-0001',
      screenshotKind: 'credits_xp', filename: 'credits.png', bytes: syntheticPng(640, 480),
      declaredMediaType: 'image/png', privacyAcknowledged: true, relatedSubmissionId: 'replay1',
    });
    assert.equal(uploaded.imageRecognitionPerformed, false);
    assert.equal(uploaded.evidenceStatus, 'required');
    const record = opened.repositories.submissionEvidence.findScreenshotUpload({ uploadId: uploaded.uploadId });
    assert.equal(record.relatedSubmissionId, 'replay1');
    assert.equal(record.reviewState, 'pending_review');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM ocr_runs').get().n, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM provider_requests').get().n, 0);
    assert.equal(service.listReviewQueue({ actor: { role: 'administrator', identity: 'admin' } }).length, 1);
    assert.throws(() => service.listReviewQueue({ actor: { role: 'participant', identity: '12345678901234567' } }), /administrator/i);
    await assert.rejects(service.review({ uploadId: uploaded.uploadId, actor: { role: 'participant' }, decision: 'accepted', reason: 'not allowed' }), /administrator/i);
    await assert.rejects(service.review({ uploadId: uploaded.uploadId, actor: { role: 'administrator', identity: 'admin' }, decision: 'accepted', reason: ' ' }), /invalid/i);
    const reviewed = await service.review({ uploadId: uploaded.uploadId, actor: { role: 'administrator', identity: 'admin' }, decision: 'accepted', reason: 'Matches the participant result screen.' });
    assert.equal(reviewed.review_state, 'accepted');
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='review-screenshot-evidence'").get().n, 1);
  });
});

test('participant screenshot service refuses not-collected categories and missing private-intake acknowledgment', async () => {
  await withScreenshotFixture(async ({ service, opened }) => {
    await assert.rejects(service.submit({
      eventCode: 'SYN1', participantId: 'p1', uploadId: 'upload-synthetic-0002',
      screenshotKind: 'credits_xp', filename: 'credits.png', bytes: syntheticPng(64, 32),
      declaredMediaType: 'image/png', privacyAcknowledged: false, relatedSubmissionId: 'replay1',
    }), (error) => error.code === 'screenshot_notice_required');
    const originalPolicy = opened.repositories.eventConfigurations;
    const notCollected = eventEvidenceItems.map((item) => item.id === 'credits_xp' ? { ...item, status: 'not_collected' } : item);
    const serviceWithNotCollected = createParticipantScreenshotEvidenceService({ opened: {
      ...opened,
      repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: { evidenceCollectionPolicy: { scope: 'tournament_wide', items: notCollected } } } }) } },
    }, now: () => new Date(now) });
    await assert.rejects(serviceWithNotCollected.submit({
      eventCode: 'SYN1', participantId: 'p1', uploadId: 'upload-synthetic-0003',
      screenshotKind: 'credits_xp', filename: 'credits.png', bytes: syntheticPng(640, 480),
      declaredMediaType: 'image/png', privacyAcknowledged: true, relatedSubmissionId: 'replay1',
    }), (error) => error.code === 'screenshot_not_collected');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_screenshot_evidence').get().n, 0);
    assert.ok(originalPolicy);
  });
});

test('per-occurrence screenshot upload requires an active occurrence and a matching participant replay submission', async () => {
  await withScreenshotFixture(async ({ opened }) => {
    const occurrenceItems=eventEvidenceItems.map(item=>item.id==='credits_xp'?{...item,status:'required'}:item);
    const makeService=(linkedGameId='game1')=>createParticipantScreenshotEvidenceService({opened:{...opened,repositories:{...opened.repositories,
      eventConfigurations:{getLatest:()=>({configuration:{rulePackage:{evidenceCollectionPolicy:{scope:'per_occurrence_override',items:eventEvidenceItems}}}})},
      eventGames:{getOccurrenceEvidencePolicy:({gameId})=>gameId==='game1'?{gameId,eventId:'e1',gameStatus:'open',items:occurrenceItems}:null,
        getEvidenceOccurrenceLink:()=>({eventId:'e1',participantId:'p1',gameId:linkedGameId,evidenceKind:'replay_python_log'}),
        associateEvidenceSubmission:()=>({})},
    }},now:()=>new Date(now)});
    await assert.rejects(makeService().submit({eventCode:'SYN1',participantId:'p1',uploadId:'upload-occurrence-missing',screenshotKind:'credits_xp',
      filename:'credits.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',privacyAcknowledged:true,relatedSubmissionId:'replay1'}),error=>error.code==='occurrence_required');
    await assert.rejects(makeService('game2').submit({eventCode:'SYN1',participantId:'p1',uploadId:'upload-occurrence-mismatch',screenshotKind:'credits_xp',
      filename:'credits.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',privacyAcknowledged:true,gameId:'game1',relatedSubmissionId:'replay1'}),error=>error.code==='related_submission_occurrence_mismatch');
    const accepted=await makeService().submit({eventCode:'SYN1',participantId:'p1',uploadId:'upload-occurrence-valid',screenshotKind:'credits_xp',
      filename:'credits.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',privacyAcknowledged:true,gameId:'game1',relatedSubmissionId:'replay1'});
    assert.equal(accepted.gameId,'game1');
    assert.equal(accepted.evidenceStatus,'required');
  });
});


function screenshotCounts(db) {
  return ['submissions','image_artifacts','evidence_records','participant_screenshot_evidence','evidence_occurrence_links'].map(table =>
    db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n);
}

async function screenshotFiles(opened) {
  return (await fs.readdir(opened.artifactsPath,{recursive:true,withFileTypes:true})).filter(entry=>entry.isFile()).length;
}

function atomicInput(uploadId) {
  return {eventCode:'SYN1',participantId:'p1',uploadId,screenshotKind:'credits_xp',
    filename:'credits.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',
    privacyAcknowledged:true,relatedSubmissionId:'replay1'};
}

test('Reader and Discord share one pending screenshot for the same replay in either order',async()=>{
  for(const discordFirst of [true,false])await withScreenshotFixture(async({opened,service})=>{
    const ids=['discord-123456789012345678','reader-synthetic-0001'];
    if(!discordFirst)ids.reverse();
    const original=await service.submit(atomicInput(ids[0]));
    const repeated=await service.submit(atomicInput(ids[1]));
    assert.equal(repeated.duplicate,true);
    assert.equal(repeated.uploadId,ids[1]);
    assert.equal(repeated.submissionId,original.submissionId);
    assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM participant_screenshot_evidence').get().n,1);
    await assert.rejects(service.submit({...atomicInput(ids[1]),bytes:syntheticPng(640,481)}),{code:'screenshot_idempotency_conflict'});
    await service.review({uploadId:ids[0],actor:{role:'administrator',identity:'admin'},decision:'accepted',reason:'Confirmed match'});
    assert.equal((await service.submit(atomicInput(ids[1]))).submissionId,original.submissionId);
    assert.equal((await service.submit(atomicInput('reader-synthetic-0002'))).duplicate,false);
  });
});

function occurrenceFixture(opened,{planned=false}={}) {
  const db=opened.db;
  const config=JSON.stringify({rulePackage:{evidenceCollectionPolicy:{schemaVersion:1,scope:'per_occurrence_override',status:'host_selected_policy_occurrence_enforced',items:eventEvidenceItems}}});
  const hash=createHash('sha256').update(config).digest('hex');
  db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('shot-draft','v1','{}','complete_for_host_review','synthetic-admin','synthetic-admin',?,?,?)").run(now,now,now);
  db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('shot-review','shot-draft',1,'v1','v1',?,'approved_for_prerequisites','synthetic-admin',?)").run(hash,now);
  db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('shot-confirmation','shot-draft',1,'v1','v1',?,'shot-review',?,'synthetic-admin',?)").run(hash,hash,now);
  db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES('shot-config','e1',1,'shot-confirmation',?,?,'synthetic-admin',?,'Synthetic configuration')").run(config,hash,now);
  const startsAt=planned?'2026-11-12T14:00:00.000Z':now;
  db.prepare("INSERT INTO event_games(game_id,event_id,event_configuration_id,round_number,game_number,score_kind,starts_at,ends_at,map_name,battle_mode,status,created_at,primary_metric) VALUES('game1','e1','shot-config',1,1,'damage',?,?,'Synthetic map','training',?,?,'damage')").run(startsAt,planned?'2026-11-12T15:00:00.000Z':'2026-11-12T13:00:00.000Z',planned?'planned':'open',now);
  db.prepare("INSERT INTO event_game_evidence_policies(game_id,statuses_json,policy_version,updated_by,updated_at,reason) VALUES('game1',?,1,'synthetic-admin',?,'Synthetic occurrence policy')").run(JSON.stringify(eventEvidenceItems),now);
  if(!planned)db.prepare("INSERT INTO evidence_occurrence_links(evidence_submission_id,event_id,participant_id,game_id,evidence_kind,evidence_category,association_method,associated_by,associated_at,reason) VALUES('replay1','e1','p1','game1','replay_python_log','replay_python_log','participant_selected','p1',?,'Synthetic prior replay link')").run(now);
}

test('screenshot late association failure rolls back actual migrated persistence and permits same-ID retry',async()=>{
  await withScreenshotFixture(async({opened})=>{
    occurrenceFixture(opened);
    const games=opened.repositories.eventGames;
    let injectFailure=true;
    const service=createParticipantScreenshotEvidenceService({opened:{...opened,repositories:{...opened.repositories,
      eventGames:{...games,associateEvidenceSubmission:input=>{
        const link=games.associateEvidenceSubmission(input);
        if(injectFailure)throw Error('Synthetic late association failure');
        return link;
      }},
    }},now:()=>new Date(now)});
    const input={...atomicInput('upload-atomic-0001'),gameId:'game1'};
    const before=screenshotCounts(opened.db),files=await screenshotFiles(opened);
    await assert.rejects(service.submit(input),/Synthetic late association failure/);
    assert.deepEqual(screenshotCounts(opened.db),before);
    assert.equal(await screenshotFiles(opened),files);
    assert.equal(opened.db.isTransaction,false);
    assert.equal(opened.repositories.submissionEvidence.findScreenshotUpload({uploadId:input.uploadId}),null);
    injectFailure=false;
    const receipt=await service.submit(input);
    assert.equal(receipt.duplicate,false);
    assert.equal(games.getEvidenceOccurrenceLink({submissionId:receipt.submissionId}).gameId,'game1');
    assert.equal((await service.submit(input)).duplicate,true);
    assert.deepEqual(screenshotCounts(opened.db),before.map(n=>n+1));
    assert.equal(await screenshotFiles(opened),files+1);
    assert.deepEqual(opened.db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});

test('failed screenshot status transition cannot commit evidence or issue a receipt',async()=>{
  await withScreenshotFixture(async({opened})=>{
    const submissions=opened.repositories.submissions;
    const service=createParticipantScreenshotEvidenceService({opened:{...opened,repositories:{...opened.repositories,
      eventConfigurations:{getLatest:()=>({configuration:{rulePackage:{evidenceCollectionPolicy:{scope:'tournament_wide',items:eventEvidenceItems}}}})},
      submissions:{...submissions,updateStatus:input=>input.nextStatus==='review_required'?false:submissions.updateStatus(input)},
    }},now:()=>new Date(now)});
    const before=screenshotCounts(opened.db),files=await screenshotFiles(opened);
    await assert.rejects(service.submit(atomicInput('upload-atomic-0002')),/status transition failed/);
    assert.deepEqual(screenshotCounts(opened.db),before);
    assert.equal(await screenshotFiles(opened),files);
    assert.equal(opened.db.isTransaction,false);
    assert.deepEqual(opened.db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});

test('historical failed screenshot metadata cannot be returned as a successful duplicate',async()=>{
  await withScreenshotFixture(async({opened,service})=>{
    const input=atomicInput('upload-atomic-0003');
    const receipt=await service.submit(input);
    const row=opened.db.prepare('SELECT storage_key FROM image_artifacts WHERE artifact_id=?').get(receipt.artifactId);
    opened.db.prepare("UPDATE submissions SET status='failed' WHERE submission_id=?").run(receipt.submissionId);
    await fs.rm(path.join(opened.artifactsPath,...row.storage_key.split('/')));
    const before=screenshotCounts(opened.db);
    await assert.rejects(service.submit(input),{code:'screenshot_upload_unconfirmed'});
    assert.deepEqual(screenshotCounts(opened.db),before);
    assert.equal(opened.db.prepare('SELECT status FROM submissions WHERE submission_id=?').get(receipt.submissionId).status,'failed');
    assert.equal(opened.db.isTransaction,false);
  });
});


test('confirmed occurrence policy is versioned before opening and frozen across actual migrated opening and closing',async()=>{
  await withScreenshotFixture(async({opened})=>{
    occurrenceFixture(opened,{planned:true});
    const db=opened.db,games=opened.repositories.eventGames,actor={role:'administrator',identity:'synthetic-admin'};
    const changed=eventEvidenceItems.map(item=>item.id==='credits_xp'?{...item,status:'optional'}:item);
    const save=items=>games.setOccurrenceEvidencePolicy({gameId:'game1',items,actor,reason:'Synthetic policy amendment',updatedAt:now});
    const auditCount=()=>db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='event.game.evidence_policy'").get().n;
    const state=()=>JSON.stringify([db.prepare('SELECT * FROM event_game_evidence_policies').all(),db.prepare('SELECT * FROM game_opening_snapshots').all(),auditCount()]);
    assert.equal(save(changed).policyVersion,2);
    const before=state();assert.equal(save([...changed].reverse()).reused,true);assert.equal(state(),before);assert.equal(auditCount(),1);
    for(const status of ['open','closed']){
      games.transition({gameId:'game1',nextStatus:status,actor,reason:'Synthetic transition',occurredAt:now});
      const frozen=state();assert.equal(save(changed).policyVersion,2);assert.equal(save(changed).reused,true);assert.equal(state(),frozen);
      assert.throws(()=>save(eventEvidenceItems),/frozen or unverified/);assert.equal(state(),frozen);assert.equal(db.isTransaction,false);
    }
    const snapshot=JSON.parse(db.prepare("SELECT snapshot_json FROM game_opening_snapshots WHERE game_id='game1'").get().snapshot_json);
    assert.deepEqual(snapshot.occurrencePolicy,{version:2,items:changed});
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});


test('shared frozen admission resolver reads actual migrated opening and rejects later policy drift',async()=>{
  const {readFrozenAdmissionPolicy}=await import('../src/persistence/frozen-admission-policy.js');
  await withScreenshotFixture(async({opened})=>{
    occurrenceFixture(opened,{planned:true});
    const db=opened.db,games=opened.repositories.eventGames,actor={role:'administrator',identity:'synthetic-admin'};
    const read=()=>readFrozenAdmissionPolicy({db,eventId:'e1',gameId:'game1'});
    assert.throws(read,/Unverified/);
    const changed=eventEvidenceItems.map(item=>item.id==='credits_xp'?{...item,status:'optional'}:item);
    assert.equal(games.setOccurrenceEvidencePolicy({gameId:'game1',items:changed,actor,reason:'Synthetic policy amendment',updatedAt:now}).policyVersion,2);
    games.transition({gameId:'game1',nextStatus:'open',actor,reason:'Synthetic transition',occurredAt:now});
    const receipt=read();
    assert.equal(receipt.scope,'per_occurrence_override');
    assert.equal(receipt.configurationId,'shot-config');
    assert.equal(receipt.confirmationId,'shot-confirmation');
    assert.equal(receipt.occurrenceVersion,2);
    assert.deepEqual(receipt.items,changed);
    assert.equal(receipt.openingSnapshotSha256,db.prepare("SELECT snapshot_sha256 FROM game_opening_snapshots WHERE game_id='game1'").get().snapshot_sha256);
    games.transition({gameId:'game1',nextStatus:'closed',actor,reason:'Synthetic transition',occurredAt:now});
    assert.deepEqual(read(),receipt);
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec("UPDATE event_game_evidence_policies SET policy_version=3 WHERE game_id='game1'");
      assert.throws(read,/Unverified/);
      assert.equal(db.isTransaction,true);
    }finally{db.exec('ROLLBACK');}
    assert.deepEqual(read(),receipt);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});

import { createParticipantReadOnlyGateway } from '../src/application/participant-read-only-gateway.js';
import { startParticipantReadOnlyGatewayServer } from '../src/runtime/participant-read-only-gateway-server.js';

test('tunnel accepts only confirmed required screenshots and deduplicates retries', async () => {
  await withScreenshotFixture(async ({opened,service}) => {
    const gateway = createParticipantReadOnlyGateway({
      eventsRepository:opened.repositories.events, auditRepository:{append(){}},
      projection:{buildPreview:()=>({view:{evidenceRequirements:{scope:'tournament_wide',items:eventEvidenceItems}}})},
      getRouteStatus:()=>({state:'ready',routeState:'ready'}),acceptScreenshot:input=>service.submit(input)
    });
    const invite = await gateway.issueInvite({actor:{role:'administrator',identity:'owner'},eventId:'e1',participantId:'p1'});
    const session = await gateway.exchangeViewerCode({eventCode:invite.eventCode,code:invite.code});
    const server = await startParticipantReadOnlyGatewayServer({gateway});
    try {
      const image = syntheticPng(640,480);
      const send = (kind,ack='true',body=image) => fetch(server.baseUrl+'/v1/events/SYN1/screenshot-evidence',{
        method:'POST',body,headers:{authorization:'Bearer '+session.token,'content-type':'image/png',
          'x-dwbot-private-evidence-ack':ack,'x-dwbot-screenshot-kind':kind,'x-dwbot-idempotency-key':'upload-synthetic-0099'}
      });
      assert.equal((await send('personal_score')).status,403);
      assert.equal((await send('credits_xp','false')).status,403);
      assert.ok((await send('credits_xp','true',Buffer.from('invalid'))).status >= 400);
      for (let i=0;i<2;i++) {
        const response = await send('credits_xp');
        assert.equal(response.status,202);
        assert.equal((await response.json()).sha256,createHash('sha256').update(image).digest('hex'));
      }
    } finally { await server.close(); }
  });
});
