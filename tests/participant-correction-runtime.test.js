import test from 'node:test';
import {createReaderMessages} from '../src/application/reader-messages.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { createCorrectionService } from '../src/application/corrections.js';
import { createParticipantDiscordOperationsService } from '../src/application/participant-tournament-chat.js';

const now = '2026-11-09T12:00:00.000Z';
const payload = { submissionId: 'submission_1', fieldName: 'damage', correctedValue: 15000, reason: 'Verified against my scoreboard.' };
function request({ participantId = 'p1', requestId = 'act_0123456789abcdef0123456789abcdef' } = {}) {
  return {
    requestId, eventCode: 'SYN', participantId, operationId: 'correct-own-submission-field', schemaVersion: 1,
    idempotencyKey: 'participant-correction-request-0001', payload,
    createdAt: Date.now(), expiresAt: Date.now() + 120000, attempt: 1,
  };
}

async function withFixture(fn, { failFirstReceipt = false } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-participant-correction-'));
  const opened = openDatabase({ dataDir });
  try {
    const db = opened.db;
    db.prepare("INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at) VALUES ('p1', '22345678901234567', 'Pilot One', ?, ?)").run(now, now);
    db.prepare("INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at) VALUES ('p2', '22345678901234568', 'Pilot Two', ?, ?)").run(now, now);
    db.prepare("INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('rules', 'pending', 'pending', ?, 'draft')").run('a'.repeat(64));
    db.prepare("INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('event', 'SYN', 'Synthetic', 'pilot', 'UTC', 'active', 'pending', 'rules', ?, ?)").run(now, now);
    for (const participantId of ['p1', 'p2']) {
      db.prepare("INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('event', ?, 'participant', ?)").run(participantId, now);
    }
    db.prepare("INSERT INTO submissions (submission_id, event_id, participant_id, idempotency_key, status, received_at) VALUES ('submission_1', 'event', 'p1', 'synthetic-key', 'completed', ?)").run(now);
    db.prepare("INSERT INTO image_artifacts (artifact_id, submission_id, artifact_kind, storage_key, sha256, media_type, byte_length, retention_class, created_at, source_filename) VALUES ('original', 'submission_1', 'original_image', 'originals/synthetic.png', ?, 'image/png', 8, 'submission_original', ?, 'synthetic.png')").run('b'.repeat(64), now);
    db.prepare("INSERT INTO ocr_runs (run_id, submission_id, input_artifact_id, reader_name, sanitized_settings_json, status) VALUES ('run', 'submission_1', 'original', 'synthetic-reader', '{}', 'succeeded')").run();
    db.prepare("INSERT INTO reader_results (result_id, run_id, raw_text, structured_output_json, output_sha256, created_at) VALUES ('result', 'run', 'Damage: 12000', '{}', ?, ?)").run('c'.repeat(64), now);
    db.prepare("INSERT INTO field_candidates (candidate_id, result_id, field_name, raw_text_span, normalized_value_json, parser_version, created_at) VALUES ('candidate', 'result', 'damage', 'Damage: 12000', ?, 'synthetic-parser', ?)").run(JSON.stringify(12000), now);
    db.prepare("INSERT INTO reconciled_records (record_id, submission_id, record_schema_version, status, selected_at, reconciliation_method, reconciliation_version) VALUES ('record', 'submission_1', 'ten-field-v1', 'complete', ?, 'synthetic-selected-manual-review', 'v1')").run(now);
    db.prepare("INSERT INTO reconciled_fields (record_id, field_name, selected_value_json, selected_candidate_id, review_state) VALUES ('record', 'damage', ?, 'candidate', 'populated')").run(JSON.stringify(12000));

    const base = opened.repositories.participantActionReceipts;
    let failOnce = failFirstReceipt;
    const receipts = {
      findByActionId: (value) => base.findByActionId(value),
      findByIdempotencyKey: (value) => base.findByIdempotencyKey(value),
      record(value) {
        if (failOnce) { failOnce = false; throw new Error('synthetic receipt interruption'); }
        return base.record(value);
      },
    };
    const serviceOpened = { ...opened, repositories: { ...opened.repositories, participantActionReceipts: receipts } };
    const correctionService = createCorrectionService({ opened: serviceOpened, reconciliationMethod: 'record-specific', now: () => now });
    const discordCalls = [];
    const service = createParticipantDiscordOperationsService({
      opened: serviceOpened, correctionService, guildId: '22345678901234569', clock: () => new Date(now),
      discordClient: { async publishMessage(value) { discordCalls.push(value); return { messageId: '22345678901234570' }; } },
    });
    await fn({ opened: serviceOpened, service, discordCalls });
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

test('owner applies a typed correction only to the signed-in participant submission and keeps source evidence', async () => {
  await withFixture(async ({ opened, service, discordCalls }) => {
    const candidate = opened.db.prepare("SELECT * FROM field_candidates WHERE candidate_id = 'candidate'").get();
    const artifact = opened.db.prepare("SELECT * FROM image_artifacts WHERE artifact_id = 'original'").get();
    assert.deepEqual(await service.dispatch(request()), { status: 'completed', result: { correctionRecorded: true } });
    assert.equal(opened.db.prepare("SELECT selected_value_json FROM reconciled_fields WHERE record_id = 'record' AND field_name = 'damage'").get().selected_value_json, '15000');
    const correction = opened.db.prepare("SELECT * FROM human_corrections WHERE record_id = 'record'").get();
    assert.equal(correction.actor_identity, '22345678901234567');
    assert.equal(correction.actor_role, 'participant');
    assert.equal(correction.reason, payload.reason);
    assert.deepEqual(opened.db.prepare("SELECT * FROM field_candidates WHERE candidate_id = 'candidate'").get(), candidate);
    assert.deepEqual(opened.db.prepare("SELECT * FROM image_artifacts WHERE artifact_id = 'original'").get(), artifact);
    const receipt = opened.repositories.participantActionReceipts.findByActionId({ actionId: request().requestId });
    assert.equal(receipt.outcomeCode, 'corrected');
    assert.equal(receipt.discordMessageId, null);
    assert.deepEqual(discordCalls, []);
  });
});

test('correction retry remains idempotent when receipt recording is interrupted after the correction commit', async () => {
  await withFixture(async ({ opened, service }) => {
    await assert.rejects(service.dispatch(request()), /synthetic receipt interruption/);
    const retry = request({ requestId: 'act_fedcba9876543210fedcba9876543210' });
    assert.deepEqual(await service.dispatch(retry), { status: 'completed', result: { correctionRecorded: true } });
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM human_corrections').get().count, 1);
    assert.equal(opened.db.prepare("SELECT selected_value_json FROM reconciled_fields WHERE record_id = 'record' AND field_name = 'damage'").get().selected_value_json, '15000');
  }, { failFirstReceipt: true });
});

test('another participant cannot correct this participant’s submission', async () => {
  await withFixture(async ({ opened, service }) => {
    assert.deepEqual(await service.dispatch(request({ participantId: 'p2' })), { status: 'declined', result: { reasonCode: 'not_authorized' } });
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM human_corrections').get().count, 0);
    assert.equal(opened.db.prepare("SELECT selected_value_json FROM reconciled_fields WHERE record_id = 'record' AND field_name = 'damage'").get().selected_value_json, '12000');
  });
});

test('interrupted correction receipt survives a newer result without reapplying to either record', async () => {
  await withFixture(async ({opened,service,discordCalls}) => {
    await assert.rejects(service.dispatch(request()), /synthetic receipt interruption/);
    const db=opened.db;
    db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES('record-new','submission_1','ten-field-v1','complete','2026-11-09T13:00:00.000Z','synthetic-selected-manual-review','v1')").run();
    db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,review_state) VALUES('record-new','damage','20000','populated')").run();
    const snapshot=()=>({
      records:db.prepare('SELECT * FROM reconciled_records ORDER BY record_id').all(),
      fields:db.prepare('SELECT * FROM reconciled_fields ORDER BY record_id,field_name').all(),
      corrections:db.prepare('SELECT * FROM human_corrections ORDER BY correction_id').all(),
    });
    const before=snapshot();
    const retry=request({requestId:'act_fedcba9876543210fedcba9876543210'});
    assert.deepEqual(await service.dispatch(retry),{status:'completed',result:{correctionRecorded:true}});
    assert.deepEqual(snapshot(),before);
    assert.equal(opened.repositories.participantActionReceipts.findByActionId({actionId:retry.requestId}).outcomeCode,'corrected');
    assert.deepEqual(discordCalls,[]);
  },{failFirstReceipt:true});
});

import { createReaderMetricOperations } from '../src/application/participant-tournament-chat.js';
import { createParticipantReadOnlyGateway } from '../src/application/participant-read-only-gateway.js';

test('direct Reader corrections enforce numeric ownership and recover after a lost receipt without Discord',async()=>{
  await withFixture(async ({opened,discordCalls})=>{
    opened.db.prepare("UPDATE participants SET discord_user_id='pilot:event:slot1' WHERE participant_id='p1'").run();
    const correctionService=createCorrectionService({opened,reconciliationMethod:'record-specific',now:()=>now});
    const gateway=createParticipantReadOnlyGateway({
      eventsRepository:opened.repositories.events,readerMetrics:createReaderMetricOperations({opened,correctionService}),
      acceptReplaySubmission:()=>{},auditRepository:{append(){}},projection:{buildPreview:()=>({view:{}})},
      getRouteStatus:()=>({state:'ready',routeState:'ready'})
    });
    const login=async participantId=>{
      const invite=await gateway.issueInvite({actor:{role:'administrator',identity:'owner'},eventId:'event',participantId});
      return 'Bearer '+gateway.exchangeViewerCode({eventCode:'SYN',code:invite.code}).token;
    };
    const submit=(authorization,extra={})=>gateway.dispatch({method:'POST',pathname:'/v1/corrections',headers:{authorization},
      body:{eventCode:'SYN',submissionId:'submission_1',fieldName:'damage',correctedValue:15000,
        retryKey:'reader-correction-0001',confirmed:true,...extra}});
    const auth=await login('p1');
    for(const invalid of [{participantId:'p1'},{fieldName:'player'},{correctedValue:'15000'},{confirmed:false}])
      assert.equal((await submit(auth,invalid)).status,400);
    const lost=await submit(auth);
    assert.ok(lost.status>=400);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM human_corrections').get().n,1);
    assert.equal((await submit(await login('p2'))).status,403);
    assert.deepEqual((await submit(auth)).body,{correctionRecorded:true});
    assert.equal((await submit(auth,{correctedValue:2})).status,403);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM human_corrections').get().n,1);
    assert.equal(opened.db.prepare("SELECT selected_value_json FROM reconciled_fields WHERE field_name='damage'").get().selected_value_json,'15000');
    gateway.revokeViewerSession({authorization:auth});
    assert.equal((await submit(auth)).status,401);
    assert.equal(discordCalls.length,0);
  },{failFirstReceipt:true});
});

test('Reader scopes chat, private support, retries, replies and formal appeals without Discord',async()=>{
  await withFixture(async ({opened,discordCalls})=>{
    const service=createReaderMessages(opened);
    const gateway=createParticipantReadOnlyGateway({eventsRepository:opened.repositories.events,readerMessages:service,
      auditRepository:{append(){}},projection:{buildPreview:()=>({view:{}})},getRouteStatus:()=>({state:'ready',routeState:'ready'})});
    const actor={role:'administrator',identity:'owner'};
    async function client(participantId){
      const invite=await gateway.issueInvite({actor,eventId:'event',participantId});
      const session=gateway.exchangeViewerCode({eventCode:'SYN',code:invite.code,browser:true});
      assert.equal(session.messagesAvailable,true);
      return (body={})=>gateway.dispatch({method:'POST',pathname:'/v1/messages',headers:{authorization:'Bearer '+session.token},body:{eventCode:'SYN',...body}});
    }
    const a=await client('p1'),b=await client('p2');
    const draft={kind:'support',content:'Please check my round',retryKey:crypto.randomUUID()};
    assert.equal((await a({...draft,content:'[SysMessagesFactory] Got message: synthetic'})).status,400);
    assert.equal(service.inbox().length,0);
    const receipt=await a(draft);
    assert.equal(receipt.status,200);
    assert.deepEqual((await a(draft)).body,receipt.body);
    assert.equal((await a({...draft,participantId:'p2'})).status,400);
    assert.equal((await a({...draft,content:'changed'})).status,400);
    await service.reply(actor,{id:receipt.body.id,content:'Checked'});
    assert.equal((await a()).body.messages[0].reply,'Checked');
    assert.equal((await b()).body.messages.length,0);
    await a({...draft,kind:'chat',retryKey:crypto.randomUUID()});
    assert.equal((await b()).body.messages.length,1);
    for(let i=0;i<51;i++)await a({...draft,kind:'chat',content:'Chat '+i,retryKey:crypto.randomUUID()});
    const page=(await b()).body;
    assert.equal(page.messages.length,50);
    await a({...draft,kind:'chat',content:'New arrival',retryKey:crypto.randomUUID()});
    const older=(await b({before:page.before})).body;
    assert.equal(older.messages.length,2);
    assert.equal(new Set([...page.messages,...older.messages].map(row=>row.id)).size,52);
    assert.ok(older.messages.every(row=>row.kind==='chat'));
    assert.equal(older.before,undefined);
    assert.equal((await b({before:[-1,2]})).status,400);
    for(let i=0;i<48;i++)await a({...draft,retryKey:crypto.randomUUID()});
    const admin=service.inboxPage();
    assert.equal(admin.messages.length,100);
    assert.equal(admin.messages[0].kind,'support');
    const rest=service.inboxPage(admin.before);
    assert.equal(rest.messages.length,2);
    assert.equal(rest.before,undefined);
    assert.equal(new Set([...admin.messages,...rest.messages].map(m=>m.id)).size,102);
    const appeal={...draft,kind:'appeal',reference:'submission_1',retryKey:crypto.randomUUID()};
    assert.equal((await a(appeal)).body.declined,'results_not_published');
    const configured={...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest:()=>({configuration:{rulePackage:{evidenceRetentionPolicy:{appealWindow:{choiceId:'one_hour_after_last_game'}}}}})}}};
    const cases=createReaderMessages(configured);
    cases.published('event',{standings:[{scoreTotalMicrounits:123}]});
    const submit=()=>cases.participant({eventCode:'SYN',eventId:'event',participantId:'p1'},{...appeal,eventCode:'SYN'});
    const filed=await submit();
    assert.match(filed.id,/^apl_/);
    assert.equal((await submit()).id,filed.id);
    appeal.content='Different appeal';
    assert.equal((await submit()).declined,'invalid_request');
    assert.equal((await a()).body.appeals[0].id,filed.id);
    assert.equal((await b()).body.appeals.length,0);
    const closeAt=deadline=>opened.db.prepare("UPDATE events SET status='closed',closed_at=?,appeal_deadline_at=? WHERE event_id='event'")
      .run(new Date(Date.now()-120000).toISOString(),new Date(Date.now()+deadline).toISOString());
    closeAt(3600000);
    appeal.retryKey=crypto.randomUUID();
    assert.match((await submit()).id,/^apl_/);
    closeAt(-60000);
    appeal.retryKey=crypto.randomUUID();
    assert.equal((await submit()).declined,'appeal_deadline_expired');
    assert.equal((await a()).body.appeals.length,2);
    assert.equal((await a({...draft,retryKey:crypto.randomUUID()})).status,403);
    assert.equal(discordCalls.length,0);
  });
});
