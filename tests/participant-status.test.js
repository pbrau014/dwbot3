import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { createParticipantDiscordOperationsService } from '../src/application/participant-tournament-chat.js';
import { createParticipantOperationRelayStore, validateParticipantOperationEnvelope, validateParticipantOperationResult } from '../src/feed/participant-operation-relay.js';
import { METRIC_CATALOG, createMetricCollectionPolicy, getDefaultMetricPolicyAnswers, scoreMeasurementLabel, SINGLE_METRIC_PRIMARY_IDS } from '../src/scoring/metric-catalog.js';

const now = '2026-11-09T16:30:00.000Z';
const fields = [
  ['result', 'Victory'], ['player', 'Pilot One'], ['map', 'Map Alpha'], ['mode', 'Random'],
  ['battleStart', '2026-11-09T16:00:00.000Z'], ['credits', 100], ['freeXp', 10], ['damage', 12345], ['xp', 99], ['kills', null],
];
function request({ participantId = 'p1', submissionId = 'submission_1', requestId = 'act_0123456789abcdef0123456789abcdef' } = {}) {
  return {
    requestId, eventCode: 'SYN', participantId, operationId: 'get-my-submission-status', schemaVersion: 1,
    idempotencyKey: 'participant-status-request-0001', payload: { submissionId },
    createdAt: Date.now(), expiresAt: Date.now() + 120000, attempt: 1,
  };
}

async function withFixture(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-participant-status-'));
  // Windows ACL behavior is covered separately by windows-data-permissions.test.js.
  const opened = openDatabase({ dataDir, secureDataDirectory: () => ({ applied: true }) });
  try {
    const db = opened.db;
    db.prepare("INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('rules', 'v1', 'synthetic', ?, 'active')").run('a'.repeat(64));
    db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES ('event','SYN','Synthetic','pilot','UTC','active','rules-v1','rules',?,?)").run(now, now);
    for (const [participantId, discordId, displayName] of [['p1', '22345678901234567', 'Pilot One'], ['p2', '22345678901234568', 'Pilot Two']]) {
      db.prepare('INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at) VALUES (?,?,?,?,?)').run(participantId, discordId, displayName, now, now);
      db.prepare("INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES ('event',?,'participant',?)").run(participantId, now);
    }
    db.prepare("INSERT INTO submissions (submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES ('submission_1','event','p1','submission-key','completed',?)").run(now);
    db.prepare("INSERT INTO reconciled_records (record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES ('record_1','submission_1','ten-field-v1','complete',?,'synthetic-reviewed','v1')").run(now);
    const addField = db.prepare("INSERT INTO reconciled_fields (record_id,field_name,selected_value_json,selected_candidate_id,review_state) VALUES ('record_1',?,?,NULL,?)");
    for (const [name, value] of fields) addField.run(name, value === null ? null : JSON.stringify(value), value === null ? 'absent' : 'populated');
    db.prepare("INSERT INTO score_results (score_result_id,event_id,submission_id,record_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES ('score_1','event','submission_1','record_1','rules','synthetic-v1',?,'{}',2500000,?)").run('b'.repeat(64), '2026-11-09T16:31:00.000Z');
    const published = [];
    const configured = { configuration: { rulePackage: { scoreFieldPolicy: {
      schemaVersion: 2, requiredCoreFields: ['result', 'credits', 'freeXp', 'xp', 'damage', 'kills'],
    }, manualMetricPolicy: { schemaVersion: 1, items: [{ id: 'ship_xp', status: 'optional' }] } } } };
    const service = createParticipantDiscordOperationsService({
      opened: { ...opened, repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => configured } } },
      guildId: '22345678901234569', clock: () => new Date(now),
      discordClient: { async publishMessage(value) { published.push(value); return { messageId: '22345678901234570' }; } },
    });
    await fn({ opened, service, published });
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

test('participant status operation accepts only a submission reference', () => {
  const envelope = { operationId: 'get-my-submission-status', schemaVersion: 1,
    idempotencyKey: 'participant-status-request-0001', payload: { submissionId: 'submission_1' } };
  assert.deepEqual(validateParticipantOperationEnvelope(envelope), envelope);
  assert.throws(() => validateParticipantOperationEnvelope({ ...envelope, payload: { ...envelope.payload, participantId: 'p2' } }), /invalid_participant_operation/i);
  assert.throws(() => validateParticipantOperationEnvelope({ ...envelope, payload: { submissionId: '../../other' } }), /invalid_participant_operation/i);
});

test('manual claim relay requires an explicit participant source-review acknowledgement', () => {
  const payload = { submissionId: 'submission_1', values: { credits: 99809 }, reason: 'Checked against the battle result.' };
  assert.throws(() => validateParticipantOperationEnvelope({ operationId: 'submit-manual-reward-values', schemaVersion: 1,
    idempotencyKey: 'participant-claim-ack-0001', payload }), /invalid_participant_operation/i);
  assert.equal(validateParticipantOperationEnvelope({ operationId: 'submit-manual-reward-values', schemaVersion: 1,
    idempotencyKey: 'participant-claim-ack-0002', payload: { ...payload, sourceReviewAcknowledged: true } }).payload.sourceReviewAcknowledged, true);
});

test('participant viewer offers a manual private status lookup and clears its result on sign-out', async () => {
  const html = await fs.readFile(new URL('../src/participant-viewer/viewer.html', import.meta.url), 'utf8');
  const script = await fs.readFile(new URL('../src/participant-viewer/viewer.js', import.meta.url), 'utf8');
  assert.match(html, /participant-result-form/);
  assert.match(html, /Check status/);
  assert.match(html, /does not continuously poll your private submission/);
  assert.match(html, /participant-manual-metric-fields/);
  assert.doesNotMatch(html, /participant-log-candidates/);
  assert.match(html, /participant-active-scoring/);
  assert.match(html, /participant-reward-acknowledge/);
  assert.match(script, /get-my-submission-status/);
  assert.match(script, /manualMetricDefinitions/);
  assert.doesNotMatch(script, /pythonLogCandidates/);
  assert.match(script, /activeScoring/);
  assert.match(script, /sourceReviewAcknowledged: true/);
  assert.match(script, /valueShape === 'pair'/);
  assert.match(script, /total points cannot be exceeded|cannot exceed total points/i);
  assert.match(script, /Signing out clears text drafts and keeps unconfirmed battle files/);
});

test('participant status omits unverified python.log candidates and exposes only saved score state', async () => {
  await withFixture(async ({ opened }) => {
    const candidates = [
      { fieldCode: 'credits', status: 'mapped', normalizedValue: 99809, unit: 'credits', parserVersion: 'python-log-v1', mappingVersion: 'crosswalk-v1' },
      { fieldCode: 'freeXp', status: 'missing', normalizedValue: null, unit: 'free_xp', parserVersion: 'python-log-v1', mappingVersion: 'crosswalk-v1' },
      { fieldCode: 'ship_xp', status: 'mapped', normalizedValue: 9016, unit: 'ship_xp', parserVersion: 'python-log-v1', mappingVersion: 'crosswalk-v1' },
    ];
    const service = createParticipantDiscordOperationsService({
      opened: { ...opened, repositories: { ...opened.repositories,
        pythonLogCandidates: { listForSubmission: () => candidates },
        eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: {
          scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['result', 'credits', 'freeXp', 'xp', 'damage', 'kills'] },
          manualMetricPolicy: { schemaVersion: 1, items: [{ id: 'ship_xp', status: 'optional' }] },
        } } }) },
      } },
      guildId: '22345678901234569', clock: () => new Date(now),
      discordClient: { async publishMessage() { return { messageId: '22345678901234570' }; } },
    });
    const result = await service.dispatch(request());
    assert.deepEqual(result.result.pythonLogCandidates, []);
  });
});

test('owner returns only the signed-in participant’s safe status fields and current score without Discord or durable action receipts', async () => {
  await withFixture(async ({ opened, service, published }) => {
    const result = await service.dispatch(request());
    assert.deepEqual(result.status, 'completed');
    assert.equal(result.result.submissionStatus, 'completed');
    assert.equal(result.result.resultStatus, 'complete');
    assert.deepEqual(result.result.fields, fields.map(([fieldName, value]) => ({ fieldName, reviewState: value === null ? 'absent' : 'populated', value })));
    assert.deepEqual(result.result.score, { status: 'current', totalMicrounits: 2500000, calculatedAt: '2026-11-09T16:31:00.000Z' });
    assert.deepEqual(published, []);
    assert.equal(opened.repositories.participantActionReceipts.findByActionId({ actionId: request().requestId }), null);
    const serialized = JSON.stringify(result);
    for (const forbidden of ['discordUserId', 'raw_text', 'rawText', 'candidateId', 'sha256', 'storage_key', 'filesystem']) {
      assert.equal(serialized.includes(forbidden), false, `private status result must omit ${forbidden}`);
    }
  });
});

test('participant status includes only the safe active scoring-night summary for the assigned submission', async () => {
  await withFixture(async ({ opened }) => {
    const service = createParticipantDiscordOperationsService({
      opened: { ...opened, repositories: { ...opened.repositories,
        eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: {
          scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['result', 'credits', 'freeXp', 'xp', 'damage', 'kills'] },
          manualMetricPolicy: { schemaVersion: 1, items: [{ id: 'ship_xp', status: 'optional' }] },
        } } }) },
        eventGames: { getParticipantScoringContextForSubmission: (input) => {
          assert.deepEqual(input, { eventId: 'event', participantId: 'p1', submissionId: 'submission_1' });
          return { scoringNightKey: '2026-11-09', scoreKind: 'damage', primaryMetric: 'spotting_damage' };
        } },
      } },
      guildId: '22345678901234569', clock: () => new Date(now),
      discordClient: { async publishMessage() { return { messageId: '22345678901234570' }; } },
    });
    const result = await service.dispatch(request());
    assert.deepEqual(result.result.activeScoring, {
      scoringNightKey: '2026-11-09', formulaFamily: 'single_metric', metricCode: 'spotting_damage',
      metricLabel: 'Spotting damage', formulaVersion: 'dwbot-three-family-neutral-coefficients-2026-11-12.v2',
    });
    for (const forbidden of ['gameId', 'configurationId', 'coefficientProfile', 'profileId', 'audit']) assert.equal(JSON.stringify(result.result.activeScoring).includes(forbidden), false);
  });
});

test('participant status lookup does not reveal another participant submission or nonexistent submissions', async () => {
  await withFixture(async ({ opened, service }) => {
    assert.deepEqual(await service.dispatch(request({ participantId: 'p2' })), { status: 'declined', result: { reasonCode: 'not_authorized' } });
    assert.deepEqual(await service.dispatch(request({ submissionId: 'missing_submission' })), { status: 'declined', result: { reasonCode: 'not_authorized' } });
    assert.equal(opened.repositories.participantActionReceipts.findByActionId({ actionId: request().requestId }), null);
  });
});

test('status result is marked for review when a later correction makes the stored score stale', async () => {
  await withFixture(async ({ opened, service }) => {
    opened.db.prepare("UPDATE reconciled_records SET selected_at='2026-11-09T16:32:00.000Z',status='corrected' WHERE record_id='record_1'").run();
    const result = await service.dispatch(request());
    assert.deepEqual(result.result.score, { status: 'needs_review', totalMicrounits: null, calculatedAt: '2026-11-09T16:31:00.000Z' });
  });
});

test('participant status fails closed when the active host score-field policy is absent or malformed', async () => {
  await withFixture(async ({ opened }) => {
    for (const policy of [null, { schemaVersion: 1, requiredCoreFields: ['credits'] },
      { schemaVersion: 2, requiredCoreFields: ['credits', 'credits'] }]) {
      const service = createParticipantDiscordOperationsService({
        opened: { ...opened, repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: {
          scoreFieldPolicy: policy, manualMetricPolicy: { schemaVersion: 1, items: [{ id: 'ship_xp', status: 'optional' }] },
        } } }) } } },
        guildId: '22345678901234569', clock: () => new Date(now),
        discordClient: { async publishMessage() { return { messageId: '22345678901234570' }; } },
      });
      const result = await service.dispatch(request());
      assert.deepEqual(result, { status: 'declined', result: { reasonCode: 'workspace_unavailable' } });
    }
  });
});

test('participant status fails closed when the host Ship XP policy is absent or invalid', async () => {
  await withFixture(async ({ opened }) => {
    for (const policy of [null, { schemaVersion: 2, items: [{ id: 'ship_xp', status: 'optional' }] },
      { schemaVersion: 1, items: [{ id: 'ship_xp', status: 'optional' }, { id: 'ship_xp', status: 'required' }] },
      { schemaVersion: 1, items: [{ id: 'credits', status: 'required' }] }]) {
      const service = createParticipantDiscordOperationsService({
        opened: { ...opened, repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: {
          scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['result', 'credits', 'freeXp', 'xp', 'damage', 'kills'] },
          manualMetricPolicy: policy,
        } } }) } } },
        guildId: '22345678901234569', clock: () => new Date(now),
        discordClient: { async publishMessage() { return { messageId: '22345678901234570' }; } },
      });
      assert.deepEqual(await service.dispatch(request()), { status: 'declined', result: { reasonCode: 'workspace_unavailable' } });
    }
  });
});

test('participant status exposes only host-allowed manual metrics and prompts for required Ship XP', async () => {
  await withFixture(async ({ opened }) => {
    const makeService = (status) => createParticipantDiscordOperationsService({
      opened: { ...opened, repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: {
        scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['result', 'credits', 'freeXp', 'xp', 'damage', 'kills'] },
        manualMetricPolicy: { schemaVersion: 1, items: [{ id: 'ship_xp', status }] },
      } } }) } } },
      guildId: '22345678901234569', clock: () => new Date(now),
      discordClient: { async publishMessage() { return { messageId: '22345678901234570' }; } },
    });
    const required = await makeService('required').dispatch(request());
    assert.deepEqual(required.result.requiredManualMetrics, ['ship_xp']);
    assert.deepEqual(required.result.allowedManualMetrics, ['credits', 'ship_xp', 'freeXp', 'base_xp']);
    const notCollected = await makeService('not_collected').dispatch(request());
    assert.deepEqual(notCollected.result.requiredManualMetrics, []);
    assert.deepEqual(notCollected.result.allowedManualMetrics, ['credits', 'freeXp', 'base_xp']);
  });
});

test('missing Damage/Kills fallback prompts follow only the active host metric policy', async () => {
  await withFixture(async ({ opened }) => {
    const defaults = { ...getDefaultMetricPolicyAnswers(), damage:'required', kills:'required' };
    const metricCollectionPolicy = createMetricCollectionPolicy({ defaults, defaultPrimaryMetric:'damage' });
    const configured = { configuration:{ rulePackage:{
      scoreFieldPolicy:{schemaVersion:2,requiredCoreFields:['result','credits','freeXp','xp','damage','kills']},
      manualMetricPolicy:{schemaVersion:1,items:[{id:'ship_xp',status:'optional'}]},metricCollectionPolicy,
    } } };
    const service = createParticipantDiscordOperationsService({
      opened:{...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest:()=>configured}}},
      guildId:'22345678901234569',clock:()=>new Date(now),
      discordClient:{async publishMessage(){return {messageId:'22345678901234570'};}},
    });
    const status = await service.dispatch(request());
    assert.equal(status.status,'completed');
    // Damage already has a valid reconciled python.log value. Kills is absent,
    // so only Kills requires a manual fallback claim under this host policy.
    assert.deepEqual(status.result.requiredManualMetrics,['kills']);
    assert.ok(status.result.allowedManualMetrics.includes('damage'));
    assert.ok(status.result.allowedManualMetrics.includes('kills'));
  });
});

test('a required primary claimed as zero stops prompting after scoring approval and returns after rejection',async()=>{
  await withFixture(async({opened})=>{
    const metricCollectionPolicy=createMetricCollectionPolicy({defaultPrimaryMetric:'fires',
      defaults:{...getDefaultMetricPolicyAnswers(),damage:'optional',fires:'required'}});
    const rulePackage={scoreFieldPolicy:{schemaVersion:2,requiredCoreFields:['result']},
      manualMetricPolicy:{schemaVersion:1,items:[{id:'ship_xp',status:'optional'}]},metricCollectionPolicy};
    for (const [reviewState,required] of [['pending_review',[]],['accepted_for_score',[]],['rejected',['fires']]]) {
      const service=createParticipantDiscordOperationsService({
        opened:{...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest:()=>({configuration:{rulePackage}})},
          participantManualMetricClaims:{listForSubmission:({eventId,participantId,submissionId})=>{
            assert.deepEqual([eventId,participantId,submissionId],['event','p1','submission_1']);
            return [{metricCode:'fires',value:0,reviewState}];
          }}}},
        guildId:'22345678901234569',clock:()=>new Date(now),
        discordClient:{async publishMessage(){throw Error('unexpected send');}},
      });
      const status=await service.dispatch(request());
      assert.deepEqual(status.result.requiredManualMetrics,required,reviewState);
    }
  });
});

test('participant reward submission is rejected when the host marked Ship XP not collected', async () => {
  await withFixture(async ({ opened }) => {
    const service = createParticipantDiscordOperationsService({
      opened: { ...opened, repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: {
        scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['result', 'credits', 'freeXp', 'xp', 'damage', 'kills'] },
        manualMetricPolicy: { schemaVersion: 1, items: [{ id: 'ship_xp', status: 'not_collected' }] },
      } } }) } } },
      guildId: '22345678901234569', clock: () => new Date(now),
      discordClient: { async publishMessage() { return { messageId: '22345678901234570' }; } },
    });
    const envelope = { operationId: 'submit-manual-reward-values', schemaVersion: 1, idempotencyKey: 'participant-claim-request-0001',
      payload: { submissionId: 'submission_1', values: { ship_xp: 9000 }, reason: 'Copied from the credits and XP screen.', sourceReviewAcknowledged: true } };
    const submitted = await service.dispatch({ ...envelope, eventCode: 'SYN', participantId: 'p1', requestId: 'act_abcdef0123456789abcdef0123456789',
      createdAt: Date.now(), expiresAt: Date.now() + 120000, attempt: 1 });
    assert.deepEqual(submitted, { status: 'declined', result: { reasonCode: 'invalid_request' } });
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM participant_manual_reward_claims').get().count, 0);
  });
});

test('participant can submit host-allowed optional Ship XP as supplemental evidence', async () => {
  await withFixture(async ({ opened }) => {
    const service = createParticipantDiscordOperationsService({
      opened: { ...opened, repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: {
        scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['result', 'credits', 'freeXp', 'xp', 'damage', 'kills'] },
        manualMetricPolicy: { schemaVersion: 1, items: [{ id: 'ship_xp', status: 'optional' }] },
      } } }) } } },
      guildId: '22345678901234569', clock: () => new Date(now),
      discordClient: { async publishMessage() { return { messageId: '22345678901234570' }; } },
    });
    const requestValue = { eventCode: 'SYN', participantId: 'p1', operationId: 'submit-manual-reward-values', schemaVersion: 1,
      requestId: 'act_abcdef0123456789abcdef0123456789', idempotencyKey: 'participant-claim-request-0002',
      payload: { submissionId: 'submission_1', values: { ship_xp: 9000 }, reason: 'Copied from the credits and XP screen.', sourceReviewAcknowledged: true },
      createdAt: Date.now(), expiresAt: Date.now() + 120000, attempt: 1 };
    const submitted = await service.dispatch(requestValue);
    assert.equal(submitted.status, 'completed');
    assert.deepEqual(submitted.result.metricCodes, ['ship_xp']);
    assert.equal(opened.db.prepare("SELECT evidence_state FROM participant_manual_reward_claims WHERE metric_code='ship_xp'").get().evidence_state, 'self_reported_unverified');
    assert.equal(opened.db.prepare("SELECT source_review_acknowledged FROM participant_manual_reward_claims WHERE metric_code='ship_xp'").get().source_review_acknowledged, 1);
  });
});

test('participant status and claim submission follow host-selected Detailed Report metrics', async () => {
  await withFixture(async ({ opened }) => {
    const defaults = { ...getDefaultMetricPolicyAnswers(), damage_received:'required', spotting_damage:'optional' };
    const metricCollectionPolicy = createMetricCollectionPolicy({ defaults, defaultPrimaryMetric:'damage' });
    const configured = { configuration:{ rulePackage:{
      scoreFieldPolicy:{schemaVersion:2,requiredCoreFields:['result','credits','freeXp','xp','damage','kills']},
      manualMetricPolicy:{schemaVersion:1,items:[{id:'ship_xp',status:'optional'}]}, metricCollectionPolicy,
    } } };
    const service = createParticipantDiscordOperationsService({
      opened:{...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest:()=>configured}}},
      guildId:'22345678901234569',clock:()=>new Date(now),
      discordClient:{async publishMessage(){return {messageId:'22345678901234570'};}},
    });
    const status = await service.dispatch(request());
    assert.equal(status.status,'completed');
    assert.deepEqual(status.result.requiredManualMetrics,['damage_received']);
    assert.ok(status.result.allowedManualMetrics.includes('spotting_damage'));
    assert.equal(status.result.manualMetricDefinitions.find(item=>item.id==='capture_points').valueShape,'pair');
    const envelope = { operationId:'submit-manual-reward-values',schemaVersion:1,idempotencyKey:'discord-123456789012345678',
      payload:{submissionId:'submission_1',values:{ship_xp:9000,damage_received:40550,spotting_damage:31567,capture_points:{earned:0,total:122}},
        reason:'Copied from the matching Detailed Report screenshot.',sourceReviewAcknowledged:true} };
    const submitted = await service.dispatch({ ...envelope,eventCode:'SYN',participantId:'p1',requestId:'act_abcdef0123456789abcdef0123456789',
      createdAt:Date.now(),expiresAt:Date.now()+120000,attempt:1 });
    assert.equal(submitted.status,'completed');
    assert.deepEqual(submitted.result.metricCodes,['ship_xp','damage_received','spotting_damage','capture_points']);
    const stored = opened.repositories.participantManualMetricClaims.listForSubmission({eventId:'event',participantId:'p1',submissionId:'submission_1'});
    assert.equal(stored.length,3);
    assert.deepEqual(stored.find(item=>item.metricCode==='capture_points').value,{earned:0,total:122});
    assert.equal(stored.every(item=>item.reviewState==='pending_review'),true);
    assert.equal(stored.every(item=>item.sourceReviewAcknowledged === 1),true);
    const reader = createReaderMetricOperations({opened:{...opened,repositories:{...opened.repositories,
      eventConfigurations:{getLatest:()=>configured}}},clock:()=>new Date(now)});
    const command = {eventCode:'SYN',participantId:'p1',submissionId:'submission_1',
      retryKey:'repeat_discord_00001',values:envelope.payload.values};
    const count = () => opened.db.prepare('SELECT COUNT(*) AS n FROM participant_manual_metric_claims').get().n;
    assert.equal((await reader(command)).recorded,true);
    assert.equal((await reader(command)).recorded,true);
    assert.equal(count(),3);
    const changed = {...command.values,damage_received:40551};
    assert.equal((await reader({...command,retryKey:'changed_reader_00001',values:changed})).recorded,true);
    assert.equal(count(),6);
    const retry = await service.dispatch({...envelope,eventCode:'SYN',participantId:'p1',
      idempotencyKey:'discord-123456789012345679',requestId:'act_abcdef0123456789abcdef0123456788',
      payload:{...envelope.payload,values:changed},createdAt:Date.now(),expiresAt:Date.now()+120000,attempt:1});
    assert.equal(retry.status,'completed');
    assert.equal(count(),6);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_manual_reward_claims').get().n,2);
    const partial = await service.dispatch({...envelope,eventCode:'SYN',participantId:'p1',
      idempotencyKey:'discord-123456789012345680',requestId:'act_abcdef0123456789abcdef0123456787',
      payload:{...envelope.payload,values:{damage_received:40551}},createdAt:Date.now(),expiresAt:Date.now()+120000,attempt:1});
    assert.equal(partial.status,'completed');
    assert.equal(count(),7);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM human_corrections').get().count,0);
  });
});

test('mixed reward and Detailed Report claim submission rolls back atomically on storage failure', async () => {
  await withFixture(async ({ opened }) => {
    const defaults = { ...getDefaultMetricPolicyAnswers(), damage_received: 'required' };
    const metricCollectionPolicy = createMetricCollectionPolicy({ defaults, defaultPrimaryMetric: 'damage' });
    const configured = { configuration: { rulePackage: {
      scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['result', 'credits', 'freeXp', 'xp', 'damage', 'kills'] },
      manualMetricPolicy: { schemaVersion: 1, items: [{ id: 'ship_xp', status: 'optional' }] },
      metricCollectionPolicy,
    } } };
    const service = createParticipantDiscordOperationsService({
      opened: { ...opened, repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => configured } } },
      guildId: '22345678901234569', clock: () => new Date(now),
      discordClient: { async publishMessage() { return { messageId: '22345678901234570' }; } },
    });
    opened.db.exec("CREATE TRIGGER fail_detailed_metric_claim BEFORE INSERT ON participant_manual_metric_claims BEGIN SELECT RAISE(ABORT, 'synthetic detailed-claim storage failure'); END;");
    const envelope = { operationId: 'submit-manual-reward-values', schemaVersion: 1, idempotencyKey: 'atomic-claim-request-0001',
      payload: { submissionId: 'submission_1', values: { ship_xp: 9016, damage_received: 40550 }, reason: 'Synthetic atomicity check.', sourceReviewAcknowledged: true } };
    const result = await service.dispatch({ ...envelope, eventCode: 'SYN', participantId: 'p1',
      requestId: 'act_abcdef0123456789abcdef0123456789', createdAt: Date.now(), expiresAt: Date.now() + 120000, attempt: 1 });
    assert.notEqual(result.status, 'completed');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM participant_manual_reward_claims').get().count, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM participant_manual_metric_claims').get().count, 0);
  });
});

test('owner rejects a manual claim that omits host-required Ship XP', async () => {
  await withFixture(async ({ opened }) => {
    const service = createParticipantDiscordOperationsService({
      opened: { ...opened, repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: {
        scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['result', 'credits', 'freeXp', 'xp', 'damage', 'kills'] },
        manualMetricPolicy: { schemaVersion: 1, items: [{ id: 'ship_xp', status: 'required' }] },
      } } }) } } },
      guildId: '22345678901234569', clock: () => new Date(now),
      discordClient: { async publishMessage() { return { messageId: '22345678901234570' }; } },
    });
    const submitted = await service.dispatch({ eventCode: 'SYN', participantId: 'p1', operationId: 'submit-manual-reward-values', schemaVersion: 1,
      requestId: 'act_abcdef0123456789abcdef0123456789', idempotencyKey: 'participant-claim-request-0003',
      payload: { submissionId: 'submission_1', values: { credits: 100 }, reason: 'Copied from the credits and XP screen.', sourceReviewAcknowledged: true },
      createdAt: Date.now(), expiresAt: Date.now() + 120000, attempt: 1 });
    assert.deepEqual(submitted, { status: 'declined', result: { reasonCode: 'invalid_request' } });
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM participant_manual_reward_claims').get().count, 0);
  });
});

test('a rejected required reward claim is prompted again instead of suppressing the missing field', async () => {
  await withFixture(async ({ opened, service }) => {
    opened.db.prepare("UPDATE reconciled_fields SET selected_value_json=NULL,review_state='absent' WHERE record_id='record_1' AND field_name='xp'").run();
    const claims = opened.repositories.participantManualRewardClaims;
    claims.recordClaims({ eventId: 'event', participantId: 'p1', submissionId: 'submission_1', values: { base_xp: 949 },
      reason: 'Entered from Team Score.', actorIdentity: '22345678901234567', requiredMetrics: [],
      allowedMetrics: ['credits','ship_xp','freeXp','base_xp'], requestId: 'act_0123456789abcdef0123456789abcdef',
      idempotencyKey: 'rejected-base-xp-claim-0001', requestHash: 'c'.repeat(64), enteredAt: now });
    const claimId = opened.db.prepare("SELECT claim_id FROM participant_manual_reward_claims WHERE metric_code='base_xp'").get().claim_id;
    opened.db.prepare("INSERT INTO participant_manual_reward_claim_reviews(claim_id,review_state,reviewer_identity,reason,reviewed_at) VALUES(?,'rejected','22345678901234569','Evidence did not match.','2026-11-09T16:40:00.000Z')").run(claimId);
    const result = await service.dispatch(request());
    assert.deepEqual(result.result.requiredManualMetrics, ['base_xp']);
  });
});

test('relay retains and returns only the bounded participant status projection for its own viewer', () => {
  let clock = 1000;
  const store = createParticipantOperationRelayStore({ clock: () => clock });
  const envelope = { operationId: 'get-my-submission-status', schemaVersion: 1, idempotencyKey: 'participant-status-request-0001', payload: { submissionId: 'submission_1' } };
  const queued = store.enqueue({ eventCode: 'SYN', participantId: 'p1', envelope });
  store.claim();
  const safe = { submissionStatus: 'completed', receivedAt: now, resultStatus: 'complete', fields: fields.map(([fieldName, value]) => ({ fieldName, reviewState: value === null ? 'absent' : 'populated', value })),
    score: { status: 'current', totalMicrounits: 2500000, calculatedAt: '2026-11-09T16:31:00.000Z' }, requiredManualMetrics: [], allowedManualMetrics: ['credits', 'ship_xp', 'freeXp', 'base_xp'],
    activeScoring: { scoringNightKey: '2026-11-09', formulaFamily: 'single_metric', metricCode: 'damage', metricLabel: 'Damage caused to ships', formulaVersion: 'dwbot-three-family-neutral-coefficients-2026-11-12.v2' } };
  store.complete({ requestId: queued.requestId, status: 'completed', result: safe });
  for (const damage of SINGLE_METRIC_PRIMARY_IDS) {
    for (const kills of SINGLE_METRIC_PRIMARY_IDS) {
      const activeScoring={...safe.activeScoring,formulaFamily:'grand_multi_metric_final',metricCode:null,
        metricLabel:[scoreMeasurementLabel(damage),scoreMeasurementLabel(kills),'Time (seconds)'].join(' + ')};
      assert.doesNotThrow(()=>validateParticipantOperationResult('get-my-submission-status','completed',{...safe,activeScoring}));
    }
  }
  assert.throws(()=>validateParticipantOperationResult('get-my-submission-status','completed',{...safe,
    activeScoring:{...safe.activeScoring,formulaFamily:'grand_multi_metric_final',metricCode:null,metricLabel:'Private text + Base XP + Time (seconds)'}}));
  assert.deepEqual(store.read({ eventCode: 'SYN', participantId: 'p1', requestId: queued.requestId }).result, safe);
  assert.equal(store.read({ eventCode: 'SYN', participantId: 'p2', requestId: queued.requestId }), null);
  const unsafe = store.enqueue({ eventCode: 'SYN', participantId: 'p1', envelope: { ...envelope, idempotencyKey: 'participant-status-request-0002' } });
  store.claim();
  assert.throws(() => store.complete({ requestId: unsafe.requestId, status: 'completed', result: { ...safe, rawText: 'not allowed' } }), /invalid_participant_operation_result/i);
  assert.throws(() => validateParticipantOperationResult('get-my-submission-status', 'completed', {
    ...safe, allowedManualMetrics: ['credits','freeXp','base_xp'],
    pythonLogCandidates: [{ fieldCode: 'ship_xp', status: 'mapped', value: 9016, unit: 'ship_xp', parserVersion: 'python-log-v1', mappingVersion: 'crosswalk-v1' }],
  }), /invalid_participant_operation_result/i);
  assert.deepEqual(validateParticipantOperationResult('get-my-submission-status', 'declined', { reasonCode: 'results_not_published' }), { reasonCode: 'results_not_published' });
  assert.deepEqual(validateParticipantOperationResult('get-my-submission-status', 'declined', { reasonCode: 'appeal_deadline_expired' }), { reasonCode: 'appeal_deadline_expired' });
  assert.throws(() => validateParticipantOperationResult('get-my-submission-status', 'completed', {
    ...safe, activeScoring: { ...safe.activeScoring, coefficientProfile: { private: true } },
  }), /invalid_participant_operation_result/i);
  clock += 121000;
});

for (const status of ['complete','review_required']) test('participant status withholds all selected fields and score for ambiguous latest '+status, async()=>{
  await withFixture(async ({opened,service})=>{
    const db=opened.db;
    db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES('record_2','submission_1','ten-field-v1',?,?,'synthetic-reviewed','v1')").run(status,now);
    db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,review_state) VALUES('record_2','damage','99999','populated')").run();
    const result=await service.dispatch(request());
    assert.equal(result.status,'completed');
    assert.equal(result.result.resultStatus,'conflicted');
    assert.deepEqual(result.result.fields,fields.map(([fieldName])=>({fieldName,reviewState:'absent',value:null})));
    assert.deepEqual(result.result.score,{status:'not_calculated',totalMicrounits:null,calculatedAt:null});
    assert.equal(db.prepare("SELECT count(*) AS n FROM score_results WHERE score_result_id='score_1'").get().n,1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    assert.equal(db.isTransaction,false);
  });
});

for(const status of ['draft','retired'])test('participant status withholds score under '+status+' scoring authority',async()=>{
  await withFixture(async ({opened,service})=>{
    opened.db.prepare("UPDATE scoring_rule_sets SET status=? WHERE rule_set_id='rules'").run(status);
    const result=await service.dispatch(request());
    assert.equal(result.status,'completed');
    assert.equal(result.result.resultStatus,'complete');
    assert.deepEqual(result.result.score,{status:'needs_review',totalMicrounits:null,calculatedAt:'2026-11-09T16:31:00.000Z'});
    assert.equal(opened.db.prepare("SELECT count(*) AS n FROM score_results WHERE score_result_id='score_1'").get().n,1);
  });
});

import { createParticipantManualRewardClaimReviewService } from '../src/application/participant-manual-reward-claim-review.js';
import { createReaderMetricOperations } from '../src/application/participant-tournament-chat.js';
import { createParticipantReadOnlyGateway } from '../src/application/participant-read-only-gateway.js';
import { startParticipantReadOnlyGatewayServer } from '../src/runtime/participant-read-only-gateway-server.js';

test('direct manual values use signed-in ownership, current policy and one receipt without Discord', async () => {
  await withFixture(async ({opened}) => {
    opened.db.prepare("UPDATE participants SET discord_user_id='pilot:event:slot1' WHERE participant_id='p1'").run();
    const defaults = {...getDefaultMetricPolicyAnswers(),damage_received:'required',spotting_damage:'optional'};
    const configured = {configuration:{rulePackage:{
      scoreFieldPolicy:{schemaVersion:2,requiredCoreFields:['result','credits','freeXp','xp','damage','kills']},
      manualMetricPolicy:{schemaVersion:1,items:[{id:'ship_xp',status:'optional'}]},
      metricCollectionPolicy:createMetricCollectionPolicy({defaults,defaultPrimaryMetric:'damage'})
    }}};
    configured.configuration.rulePackage.evidenceCollectionPolicy = {scope:'tournament_wide',items:[
      {id:'detailed_report',status:'optional'},{id:'credits_xp',status:'optional'},{id:'team_score',status:'optional'}]};
    const readerMetrics = createReaderMetricOperations({opened:{...opened,repositories:{...opened.repositories,
      eventConfigurations:{getLatest:()=>configured}}},clock:()=>new Date(now)});
    const gateway = createParticipantReadOnlyGateway({eventsRepository:opened.repositories.events,readerMetrics,submissionHistory:opened.repositories.submissions,
      acceptReplaySubmission:()=>{},auditRepository:{append(){}},projection:{buildPreview:()=>({view:{}})},
      getRouteStatus:()=>({state:'ready',routeState:'ready'})});
    const server = await startParticipantReadOnlyGatewayServer({gateway});
    try {
      async function login(participantId) {
        const invite=await gateway.issueInvite({actor:{role:'administrator',identity:'owner'},eventId:'event',participantId});
        return (await gateway.exchangeViewerCode({eventCode:'SYN',code:invite.code})).token;
      }
      const token=await login('p1');
      const send=(auth,extra={})=>fetch(server.baseUrl+'/v1/manual-metrics',{method:'POST',
        headers:{authorization:'Bearer '+auth,'content-type':'application/json'},
        body:JSON.stringify({eventCode:'SYN',submissionId:'submission_1',retryKey:'reader-manual-claims-01',...extra})});
      const recent = (auth,extra={})=>fetch(server.baseUrl+'/v1/my-submissions',{method:'POST',
        headers:{authorization:'Bearer '+auth,'content-type':'application/json'},
        body:JSON.stringify({eventCode:'SYN',...extra})});
      const other=await login('p2');
      assert.equal((await send(other)).status,403);
      assert.deepEqual(await (await recent(other)).json(),{items:[]});
      assert.equal((await recent(other,{participantId:'p1'})).status,400);
      assert.deepEqual(await (await recent(token)).json(),{items:[{submissionId:'submission_1',receivedAt:now,
        submissionStatus:'completed',scoreStatus:'current',totalMicrounits:2500000}]});
      const insert=opened.db.prepare("INSERT INTO submissions (submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES (?,'event','p1',?,'completed',?)");
      for(let i=0;i<11;i++)insert.run('history_'+i,'history_key_'+i,now);
      const first=await (await recent(token)).json();
      assert.equal(first.items.length,10);
      assert.equal(first.before,first.items.at(-1).submissionId);
      const next=await (await recent(token,{before:first.before})).json();
      assert.equal(next.items.length,2);
      assert.equal(new Set([...first.items,...next.items].map(row=>row.submissionId)).size,12);
      assert.equal(next.before,undefined);
      assert.deepEqual(await (await recent(other,{before:first.before})).json(),{items:[]});
      assert.equal((await recent(token,{before:{}})).status,400);
      const manifest=await send(token);
      assert.equal(manifest.status,200);
      const {required,definitions}=await manifest.json();
      assert.deepEqual(required,['damage_received']);
      const manual = METRIC_CATALOG.filter(m=>m.sourceType==='participant_manual');
      assert.equal(manual.length,25);
      for(const metric of manual) assert.equal(definitions.find(d=>d.id===metric.id)?.valueShape,metric.valueShape,metric.id);
      for(const metric of METRIC_CATALOG.filter(m=>m.valueEntry==='restricted_candidate_or_context'))
        assert.equal(definitions.some(d=>d.id===metric.id),false,metric.id);
      const values=Object.fromEntries(manual.map(({id,valueShape})=>[id,
        valueShape==='pair' ? {earned:1,total:3} : valueShape==='decimal' ? 1.5 : valueShape==='signed_integer' ? -2 : 24]));
      Object.assign(values,{ship_xp:83,credits:600});
      assert.equal((await send(token,{values})).status,400);
      assert.equal((await send(token,{values,confirmed:true,participantId:'p2'})).status,400);
      opened.db.exec("CREATE TEMP TRIGGER block_receipt BEFORE INSERT ON participant_action_receipts BEGIN SELECT RAISE(ABORT,'receipt test'); END");
      assert.ok((await send(token,{values,confirmed:true})).status >= 400);
      assert.equal(opened.db.prepare('SELECT count(*) AS n FROM participant_manual_metric_claims').get().n,0);
      assert.equal(opened.db.prepare('SELECT count(*) AS n FROM participant_manual_reward_claims').get().n,0);
      opened.db.exec('DROP TRIGGER block_receipt');
      for(let i=0;i<2;i++) {
        const result=await send(token,{values,confirmed:true});
        assert.equal(result.status,202);
        assert.equal((await result.json()).recorded,true);
      }
      assert.equal((await send(token,{confirmed:true,values:{damage_received:30}})).status,403);
      assert.equal(opened.db.prepare('SELECT count(*) AS n FROM participant_manual_metric_claims').get().n,24);
      assert.equal(opened.db.prepare('SELECT count(*) AS n FROM participant_manual_reward_claims').get().n,3);
      const review = createParticipantManualRewardClaimReviewService({opened:{...opened,repositories:{...opened.repositories,
        eventConfigurations:{getLatest:()=>configured}}},now:()=>new Date(now)});
      const actor = {role:'administrator',identity:'windows:fixture'};
      const queue = review.listReaderQueue({actor,eventId:'event'});
      assert.equal(queue.length,27);
      const runtimeStore=createRuntimeStore(opened);
      for (const {claimId,metricCode} of queue) {
        const decision = {actor,claimId,decision:'accepted_supplemental',sourceComparisonReviewed:true,reason:'Reviewed the corresponding evidence.'};
        await assert.rejects(review.review(decision),{code:'not_authorized'});
        assert.equal(runtimeStore.reviewedSubmissionId(claimId),null);
        if (metricCode === 'credits') {
          decision.decision='accepted_for_score';
          await assert.rejects(review.reviewDirectManual({...decision,sourceComparisonReviewed:false}),{code:'source_candidate_review_required'});
          assert.equal((await review.reviewDirectManual(decision)).mappedField,'credits');
          assert.equal(runtimeStore.reviewedSubmissionId(claimId),'submission_1');
          assert.equal(opened.db.prepare("SELECT corrected_value_json FROM human_corrections WHERE field_name='credits'").get().corrected_value_json,'600');
        } else assert.equal((await review.reviewDirectManual(decision)).reviewState,'accepted_supplemental');
      }
    } finally { await server.close(); }
  });
});

import { createRuntimeStore } from '../src/persistence/runtime-store.js';
import { createCorrectionService } from '../src/application/corrections.js';

test('direct numeric correction hides the stale score until a newer calculation is saved',async()=>{
  await withFixture(async ({opened,published})=>{
    const owner={eventCode:'SYN',eventId:'event',participantId:'p1',submissionId:'submission_1'};
    const score=()=>opened.repositories.submissions.getParticipantStatus(owner).score;
    assert.equal(score().totalMicrounits,2500000);
    const correctionService=createCorrectionService({opened,reconciliationMethod:'record-specific',now:()=> '2026-11-09T16:32:00.000Z'});
    const direct=createReaderMetricOperations({opened,correctionService});
    const command={...owner,retryKey:'reader-correct-recalculation',correction:{fieldName:'damage',correctedValue:16000}};
    assert.deepEqual(await direct(command),{correctionRecorded:true});
    assert.equal(score().status,'needs_review');
    assert.equal(score().totalMicrounits,null);
    opened.db.prepare("INSERT INTO score_results (score_result_id,event_id,submission_id,record_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES ('score_2','event','submission_1','record_1','rules','synthetic-v1',?,'{}',3300000,?)").run('d'.repeat(64),'2026-11-09T16:33:00.000Z');
    assert.deepEqual(await direct(command),{correctionRecorded:true});
    assert.equal(score().status,'current');
    assert.equal(score().totalMicrounits,3300000);
    assert.equal(published.length,0);
    assert.equal(opened.db.prepare('SELECT count(*) AS n FROM human_corrections').get().n,1);
  });
});
