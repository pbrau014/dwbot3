import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createParticipantReplayDelivery, createReplayEvidenceAuthorizer } from '../src/application/participant-replay-delivery.js';
import { encodeReplaySubmissionPackage } from '../src/domain/replay-submission-package.js';
import { createParticipantReplayDeliveryRepository } from '../src/persistence/participant-replay-delivery-repository.js';

test('replay authorization enforces the event and scheduled game evidence policy', () => {
  const items = [{ id: 'replay', status: 'required' }, { id: 'python_log', status: 'not_collected' }];
  let scope = 'tournament_wide';
  let occurrence = { eventId: 'event-1', gameStatus: 'open', items };
  const authorize = createReplayEvidenceAuthorizer({
    projection: { buildPreview: () => ({ event: { eventCode: 'SYN' }, view: { evidenceRequirements: { scope, items } } }) },
    eventGames: { getOccurrenceEvidencePolicy: () => occurrence },
  });
  const request = { eventId: 'event-1', eventCode: 'SYN', gameId: null, hasReplay: true, hasBattleLog: false };
  assert.equal(authorize(request), true);
  assert.equal(authorize({ ...request, eventCode: 'OTHER' }), false);
  assert.equal(authorize({ ...request, hasBattleLog: true }), false);
  assert.equal(authorize({ ...request, hasReplay: false, hasBattleLog: true }), false);
  assert.equal(authorize({ ...request, gameId: 'game-1' }), false);
  scope = 'per_occurrence_override';
  assert.equal(authorize(request), false);
  const scheduled = { ...request, gameId: 'game-1' };
  assert.equal(authorize(scheduled), true);
  occurrence = { ...occurrence, eventId: 'event-2' };
  assert.equal(authorize(scheduled), false);
  occurrence = { ...occurrence, eventId: 'event-1', gameStatus: 'scheduled' };
  assert.equal(authorize(scheduled), false);
});

test('replay delivery restores confirmed receipts and preserves uncertain claims after restart', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dwbot-delivery-'));
  const filename = path.join(root, 'test.sqlite');
  let db = new DatabaseSync(filename);
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  db.exec(readFileSync(new URL('../src/persistence/migrations/0070_participant_replay_delivery.sql', import.meta.url), 'utf8'));
  let forwards = 0;
  const initialize = () => createParticipantReplayDelivery({
    repository: createParticipantReplayDeliveryRepository(db),
    authorizeEvidence: ({ gameId }) => gameId === null,
    replayRelay: { async forwardReplay({ submissionId }) {
      forwards++;
      if (submissionId === 'uncertain-submission') throw new Error('connection interrupted');
      return { submissionId, status: 'forwarded' };
    } },
  });
  let accept = initialize();
  const payload = (body) => encodeReplaySubmissionPackage({
    replay: { filename: 'battle.wowsreplay', bytes: Buffer.concat([Buffer.from([0x12, 0x32, 0x34, 0x11]), Buffer.from(body)]) },
  });
  const request = {
    eventId: 'event-1', eventCode: 'SYN', participantId: 'participant-1',
    submissionId: 'confirmed-submission', gameId: null, readReplayPackage: () => payload('synthetic log'),
  };
  const uncertain = { ...request, submissionId: 'uncertain-submission' };
  return (async () => {
    let releasePackage;
    const packageReady = new Promise((resolve) => { releasePackage = resolve; });
    const firstUpload = accept({ ...request, readReplayPackage: () => packageReady });
    const overlapping = await accept({ ...request, readReplayPackage: () => {
      assert.fail('The overlapping request must not read the evidence package.');
    } });
    releasePackage(payload('synthetic log'));
    assert.equal(overlapping.status, 429);
    assert.equal((await firstUpload).status, 202);
    assert.equal((await accept(uncertain)).body.error, 'replay_delivery_unconfirmed');
    db.close();
    db = new DatabaseSync(filename);
    accept = initialize();
    assert.equal((await accept(request)).body.duplicate, true);
    assert.equal((await accept(uncertain)).body.error, 'replay_delivery_unconfirmed');
    assert.equal((await accept({ ...request, readReplayPackage: () => payload('changed synthetic log') })).body.error, 'submission_id_conflict');
    assert.equal(forwards, 2);
  })();
});

test('an uncertain delivery reconciles its exact Discord receipt after restart without resending', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dwbot-reconcile-'));
  const filename = path.join(root, 'test.sqlite');
  let db = new DatabaseSync(filename);
  db.exec(readFileSync(new URL('../src/persistence/migrations/0070_participant_replay_delivery.sql', import.meta.url), 'utf8'));
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  let forwards = 0;
  let reconciliations = 0;
  const replayRelay = {
    async forwardReplay({ submissionId }) { forwards++; throw new Error(`synthetic uncertain result for ${submissionId}`); },
    async reconcileReplay({ submissionId, createdAt }) {
      reconciliations++;
      assert.equal(submissionId, 'reconcile-submission-1');
      assert.equal(Number.isFinite(Date.parse(createdAt)), true);
      return { submissionId, status: 'forwarded', discordMessageId: '12345678901234567', receivedAt: createdAt };
    },
  };
  const initialize = () => createParticipantReplayDelivery({
    repository: createParticipantReplayDeliveryRepository(db),
    authorizeEvidence: () => true,
    replayRelay,
  });
  const accept = initialize();
  const request = {
    eventId: 'event-1', eventCode: 'SYN', participantId: 'participant-1', submissionId: 'reconcile-submission-1', gameId: null,
    readReplayPackage: () => encodeReplaySubmissionPackage({ replay: { filename: 'battle.wowsreplay', bytes: Buffer.from([0x12, 0x32, 0x34, 0x11, 0x99]) } }),
  };
  return (async () => {
    assert.equal((await accept(request)).body.error, 'replay_delivery_unconfirmed');
    assert.equal(forwards, 1);
    db.close();
    db = new DatabaseSync(filename);
    const restarted = initialize();
    const reconciled = await restarted(request);
    assert.equal(reconciled.status, 202);
    assert.equal(reconciled.body.duplicate, true);
    assert.equal(reconciled.body.discordMessageId, '12345678901234567');
    assert.equal((await restarted(request)).body.duplicate, true);
    assert.equal(forwards, 1);
    assert.equal(reconciliations, 1);
  })();
});
