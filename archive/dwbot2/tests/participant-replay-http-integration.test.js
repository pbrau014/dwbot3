import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createParticipantReplayDelivery } from '../src/application/participant-replay-delivery.js';
import { createParticipantReadOnlyGateway } from '../src/application/participant-read-only-gateway.js';
import { encodeReplaySubmissionPackage } from '../src/domain/replay-submission-package.js';
import { createParticipantReplayDeliveryRepository } from '../src/persistence/participant-replay-delivery-repository.js';
import { startParticipantReadOnlyGatewayServer } from '../src/runtime/participant-read-only-gateway-server.js';

test('Reader replay upload reaches durable delivery through the live HTTP gateway and deduplicates retries', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dwbot-replay-http-'));
  const database = new DatabaseSync(path.join(root, 'replay.sqlite'));
  database.exec(readFileSync(new URL('../src/persistence/migrations/0070_participant_replay_delivery.sql', import.meta.url), 'utf8'));
  const forwarded = [];
  const acceptReplaySubmission = createParticipantReplayDelivery({
    repository: createParticipantReplayDeliveryRepository(database),
    authorizeEvidence: ({ eventId, eventCode, hasReplay, hasBattleLog }) => eventId === 'event-1' && eventCode === 'SYN-1' && hasReplay && !hasBattleLog,
    replayRelay: { async forwardReplay(request) {
      forwarded.push(request);
      return { submissionId: request.submissionId, status: 'forwarded', receiptId: 'synthetic-receipt-1' };
    } },
  });
  const gateway = createParticipantReadOnlyGateway({
    eventsRepository: { getEventDetails: ({ eventId }) => eventId === 'event-1' ? {
      event: { eventId, eventCode: 'SYN-1', status: 'active' },
      participants: [{ participantId: 'participant-1', eventRole: 'participant', displayName: 'Synthetic Player' }],
    } : null },
    projection: { buildPreview: () => ({ event: { eventCode: 'SYN-1' } }) },
    auditRepository: { append() {} },
    acceptReplaySubmission,
    getRouteStatus: () => ({ state: 'ready', routeState: 'ready' }),
  });
  const server = await startParticipantReadOnlyGatewayServer({ gateway });
  t.after(async () => {
    await server.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  });

  const invite = await gateway.issueInvite({ actor: { role: 'administrator', identity: 'synthetic-admin' }, eventId: 'event-1', participantId: 'participant-1' });
  const exchange = await fetch(`${server.baseUrl}/v1/viewer-sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ eventCode: invite.eventCode, code: invite.code }),
  });
  assert.equal(exchange.status, 201);
  const session = await exchange.json();
  const submissionId = 'synthetic-replay-0001';
  const upload = (bytes) => fetch(`${server.baseUrl}/v1/events/SYN-1/replay-submissions`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${session.token}`,
      'content-type': 'application/vnd.dwbot.replay-package',
      'x-dwbot-idempotency-key': submissionId,
    },
    body: bytes,
  });
  const packageBytes = (text) => encodeReplaySubmissionPackage({
    replay: { filename: 'battle.wowsreplay', bytes: Buffer.concat([Buffer.from([0x12, 0x32, 0x34, 0x11]), Buffer.from(text)]) },
  });

  const first = await upload(packageBytes('synthetic participant replay data'));
  assert.equal(first.status, 202);
  assert.deepEqual(await first.json(), { submissionId, status: 'forwarded', receiptId: 'synthetic-receipt-1' });
  const duplicate = await upload(packageBytes('synthetic participant replay data'));
  assert.equal(duplicate.status, 202);
  assert.deepEqual(await duplicate.json(), { submissionId, status: 'forwarded', receiptId: 'synthetic-receipt-1', duplicate: true });
  const conflict = await upload(packageBytes('changed synthetic payload'));
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: 'submission_id_conflict' });
  assert.equal(forwarded.length, 1);

  const revoked = await fetch(`${server.baseUrl}/v1/viewer-sessions`, {
    method: 'DELETE', headers: { authorization: `Bearer ${session.token}` },
  });
  assert.equal(revoked.status, 200);
  const afterRevocation = await upload(packageBytes('unauthorized synthetic payload'));
  assert.equal(afterRevocation.status, 401);
  assert.deepEqual(await afterRevocation.json(), { error: 'viewer_session_required' });
  assert.equal(forwarded.length, 1);
});
