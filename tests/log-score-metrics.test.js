import assert from 'node:assert/strict';
import test from 'node:test';
import { extractScoreFromLog } from '../src/participant-viewer/log-score-extract.js';
import { scoreDeliveryFailure, buildReplayUpload, decodeReplayUploadPackage } from '../src/participant-viewer/evidence-recovery.js';

test('local log extraction returns only the requested field for the matching battle', async () => {
  const record = "[SysMessagesFactory] Got message: {'type': 'BattleResults', 'data': {'arenaUniqueID': 42L, 'private': {'damage': 999}, 'damage': 123, 'shipsKilled': 0}}";
  const file = new File(['unrelated diagnostic\n', record], 'python.log');
  assert.deepEqual(await extractScoreFromLog(file, 'damage', '42'), { damage: 123 });
  assert.deepEqual(await extractScoreFromLog(file, 'kills', '42'), { kills: 0 });
  const privateMarker = 'PRIVATE_UNRELATED_LOG_CONTENT';
  const extracted = await extractScoreFromLog(new File([privateMarker + '\n' + record], 'python.log'), 'damage', '42');
  const packageBytes = Buffer.from(await buildReplayUpload(null, null, null, 'game', extracted).arrayBuffer());
  assert.equal(packageBytes.includes(Buffer.from(privateMarker)), false);
  assert.equal(packageBytes.includes(Buffer.from('python.log')), false);
  assert.equal(await extractScoreFromLog(file, 'damage', '43'), null);
  assert.equal(await extractScoreFromLog(file, 'credits', '42'), null);
  await assert.rejects(extractScoreFromLog(new File([
    record, '\n', record.replace("'damage': 123", "'damage': 124"),
  ], 'python.log'), 'damage', '42'), /conflicting scores/);
});

test('local score extraction accepts current result records in rotated logs', async () => {
  const record = "[SysMessagesFactory] Got message: {'typeId': 5, 'data': {'arenaUniqueID': 42, 'damage': 61718, 'shipsKilled': 1}}, builder: game.SysMessagesSettings.BattleResultsMessageBuilder.BattleResultsMessageBuilder;";
  const file = new File([record], 'python_1.log');
  assert.deepEqual(await extractScoreFromLog(file, 'damage', '42'), { damage: 61718 });
  assert.deepEqual(await extractScoreFromLog(file, 'kills', '42'), { kills: 1 });
  assert.equal(await extractScoreFromLog(file, 'damage', '43'), null);
  const other = new File([record.replace(/BattleResultsMessageBuilder/g, 'OtherBuilder')], 'python_1.log');
  assert.equal(await extractScoreFromLog(other, 'damage', '42'), null);
});

test('score extraction never decodes unrelated log content', async () => {
  const scoreLine = "[SysMessagesFactory] Got message: {'type': 'BattleResults', 'data': {'arenaUniqueID': 42L, 'damage': 123}}";
  const unrelated = Uint8Array.from([0xff, 0xfe, 0x00, 0xc0, 0x0a]);
  const scoreBytes = new TextEncoder().encode(scoreLine);
  const bytes = new Uint8Array(unrelated.length + scoreBytes.length);
  bytes.set(unrelated);
  bytes.set(scoreBytes, unrelated.length);
  const result = await extractScoreFromLog(new File([bytes], 'python.log'), 'damage', '42');
  assert.deepEqual(result, { damage: 123 });
});
test('Reader submits only the validated score value for the selected game', async () => {
  const payload = buildReplayUpload(null, null, null, 'game', { damage: 123 });
  const buffer = await payload.arrayBuffer();
  assert.throws(() => decodeReplayUploadPackage(buffer), /invalid_replay_package/);
  const recovered = decodeReplayUploadPackage(buffer, { allowScoreMetrics: true });
  assert.deepEqual(recovered.scoreMetrics, { damage: 123 });
  assert.equal(recovered.gameId, 'game');
  assert.equal(recovered.log, null);
  const decoded = decodeReplaySubmissionPackage({
    bytes: Buffer.from(buffer), allowScoreMetrics: true, rejectRawLog: true,
  });
  assert.deepEqual(decoded, { replay: null, battleLog: null, gameId: 'game', scoreMetrics: { damage: 123 } });
  assert.throws(() => buildReplayUpload(null, null, null, 'game', { damage: 123, rawLog: 'private' }));
});
import { validateLogScoreMetrics } from '../src/scoring/metric-catalog.js';
import { createParticipantReplayDelivery, createReplayEvidenceAuthorizer } from '../src/application/participant-replay-delivery.js';

test('delivery sends a validated score without a Discord replay relay', async () => {
  let saved;
  const accept = createParticipantReplayDelivery({
    repository: { claim: () => ({ state: 'new' }), saveReceipt: (entry) => { saved = entry; } },
    authorizeEvidence: ({ scoreMetrics, gameId }) => gameId === 'game' && scoreMetrics?.kills === 0,
    scoreRelay: { forwardScore: ({ eventId, scoreMetrics, battleLog, replay }) => {
      assert.equal(eventId, 'event');
      assert.deepEqual(scoreMetrics, { kills: 0 });
      assert.equal(battleLog, null);
      assert.equal(replay, null);
      return { submissionId: 'score-1' };
    } },
  });
  const result = await accept({
    eventId: 'event', participantId: 'participant', gameId: 'game', submissionId: 'score-1',
    readReplayPackage: async () => encodeReplaySubmissionPackage({ gameId: 'game', scoreMetrics: { kills: 0 } }),
  });
  assert.equal(result.status, 202);
  assert.deepEqual(saved.receipt, result.body);
  const replay = await accept({
    eventId: 'event', participantId: 'participant', gameId: 'game', submissionId: 'replay-1',
    readReplayPackage: async () => encodeReplaySubmissionPackage({
      gameId: 'game',
      replay: { filename: 'battle.wowsreplay', bytes: Buffer.from([0x12, 0x32, 0x34, 0x11, 1]) },
    }),
  });
  assert.equal(replay.status, 503);
  assert.equal(replay.body.error, 'replay_upload_unavailable');
});

test('a required log metric accepts only the game’s configured value separately from required replay evidence', () => {
  const authorize = createReplayEvidenceAuthorizer({
    projection: { buildPreview: () => ({
      event: { eventCode: 'TEST' },
      view: { evidenceRequirements: { scope: 'per_occurrence_override' } },
    }) },
    eventGames: { getOccurrenceEvidencePolicy: () => ({
      eventId: 'event', gameStatus: 'open', logScoreMetric: 'kills',
      items: [{ id: 'replay', status: 'required' }, { id: 'python_log', status: 'required' }],
    }) },
  });
  const request = { eventId: 'event', eventCode: 'TEST', gameId: 'game' };
  assert.equal(authorize({ ...request, scoreMetrics: { kills: 0 } }), true);
  assert.equal(authorize({ ...request, hasReplay: true }), true);
  assert.equal(authorize(request), false);
  assert.equal(authorize({ ...request, scoreMetrics: { damage: 10 } }), false);
  assert.equal(authorize({ ...request, scoreMetrics: { kills: 0 }, hasBattleLog: true }), false);
});

test('an older log requirement does not block a permitted replay', () => {
  const authorize = createReplayEvidenceAuthorizer({
    projection: { buildPreview: () => ({
      event: { eventCode: 'TEST' },
      view: { evidenceRequirements: { scope: 'tournament_wide', items: [
        { id: 'replay', status: 'optional' }, { id: 'python_log', status: 'required' },
      ] } },
    }) },
  });
  const request = { eventId: 'event', eventCode: 'TEST', gameId: null, hasReplay: true };
  assert.equal(authorize(request), true);
  assert.equal(authorize({ ...request, hasBattleLog: true }), false);
  assert.equal(authorize({ ...request, hasReplay: false }), false);
});

test('delivery rejects legacy log packages before policy, storage or relay', async () => {
  const unexpected = () => assert.fail('Raw log passed the delivery boundary');
  const service = createParticipantReplayDelivery({
    repository: { claim: unexpected, saveReceipt: unexpected },
    replayRelay: { forwardReplay: unexpected },
    authorizeEvidence: unexpected,
  });
  const result = await service({
    readReplayPackage: async () => encodeReplaySubmissionPackage({
      battleLog: { filename: 'python.log', bytes: Buffer.from('synthetic private content') },
    }),
  });
  assert.equal(result.status, 400);
});
import { decodeReplaySubmissionPackage, encodeReplaySubmissionPackage } from '../src/domain/replay-submission-package.js';

test('score-only package preserves the game and zero without a log payload', () => {
  const bytes = encodeReplaySubmissionPackage({ gameId: 'game', scoreMetrics: { kills: 0 } });
  assert.equal(bytes.length, 12 + bytes.readUInt32BE(8));
  assert.deepEqual(decodeReplaySubmissionPackage({ bytes, allowScoreMetrics: true, rejectRawLog: true }), {
    replay: null, battleLog: null, gameId: 'game', scoreMetrics: { kills: 0 },
  });
  assert.throws(() => decodeReplaySubmissionPackage({ bytes }), { statusCode: 400 });
  assert.throws(() => encodeReplaySubmissionPackage({ scoreMetrics: { kills: 0 } }));
});

test('HTTP decoder mode rejects a legacy raw log package', () => {
  const logBytes = Buffer.from('synthetic private content');
  const header = Buffer.from(JSON.stringify({ replayFilename: null, replayLength: 0, battleLogFilename: 'python.log',
    battleLogLength: logBytes.length, battleLogLastModified: 1000, battleLogSourcePath: 'profile/python.log' }));
  const prefix = Buffer.alloc(12);
  prefix.write('DWBEVID2', 0, 'ascii');
  prefix.writeUInt32BE(header.length, 8);
  const bytes = Buffer.concat([prefix, header, logBytes]);
  assert.throws(() => decodeReplaySubmissionPackage({ bytes, rejectRawLog: true }), {
    statusCode: 400,
    message: /Full battle logs are no longer accepted/,
  });
});

test('log score intake preserves valid values including zero', () => {
  assert.deepEqual(validateLogScoreMetrics({ kills: 0 }, 'kills'), { kills: 0 });
  assert.deepEqual(validateLogScoreMetrics({ damage: 31000 }, 'damage'), { damage: 31000 });
});

test('log score intake refuses unrelated, missing, or invalid values', () => {
  for (const input of [
    { damage: 1, rawLog: 'synthetic private text' },
    { damage: 1, kills: 0 },
    { kills: 0 },
    { damage: '1' },
    { damage: -1 },
    { damage: 0.5 },
    { damage: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.throws(() => validateLogScoreMetrics(input, 'damage'));
  }
  assert.throws(() => validateLogScoreMetrics({ credits: 1 }, 'credits'));
});

test('Reader treats only an exact durable score rejection as terminal',()=>{
 const draft={id:'submission-1',gameId:'game-1'};
 const responseBody={status:'score_rejected',error:'score_occurrence_rejected',submissionId:draft.id,gameId:draft.gameId};
 assert.equal(scoreDeliveryFailure({status:403,responseBody},draft).terminal,true);
 for (const error of [new Error('connection failed'),{status:403,responseBody:{error:'replay_submission_not_authorized'}},
  {status:403,responseBody:{...responseBody,submissionId:'other'}},{status:403,responseBody:{...responseBody,gameId:'other'}},
  {status:409,responseBody},{status:403,responseBody:{...responseBody,status:'unknown'}}]) {
  assert.equal(scoreDeliveryFailure(error,draft).terminal,false);
 }
});
