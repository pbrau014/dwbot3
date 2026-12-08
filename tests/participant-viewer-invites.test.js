import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantViewerInviteService } from '../src/application/participant-viewer-invites.js';

function makeService(overrides = {}) {
  const audit = [];
  const calls = [];
  const service = createParticipantViewerInviteService({
    eventsRepository: { getEventDetails: ({ eventId }) => eventId === 'event-1' ? {
      event: { eventId, eventCode: 'PILOT_1', status: 'active' },
      participants: [
        { participantId: 'player-1', displayName: 'Synthetic Player', eventRole: 'participant' },
        { participantId: 'staff-1', displayName: 'Synthetic Staff', eventRole: 'administrator' },
      ],
    } : null },
    publicationRepository: { getFeedTarget: ({ eventId }) => eventId === 'event-1' ? { endpoint: 'https://feed.example/v1', enabled: true } : null },
    createViewerCode: async (input) => { calls.push(input); return { eventCode: input.eventCode, code: 'synthetic-one-use-code-0123456789', expiresAt: 1_800_000_000_000 }; },
    auditRepository: { append: (entry) => audit.push(entry) },
    clock: () => Date.parse('2026-11-09T12:00:00.000Z'),
    ...overrides,
  });
  return { service, audit, calls };
}

test('organizer can issue an event-scoped viewer invite for an active roster participant without a Discord interaction', async () => {
  const { service, audit, calls } = makeService();
  const result = await service.issue({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1', participantId: 'player-1' });
  assert.deepEqual(calls, [{ feedEndpoint: 'https://feed.example/v1', eventCode: 'PILOT_1', participantId: 'player-1', lifetimeMs: 600_000 }]);
  assert.deepEqual(result, { eventCode: 'PILOT_1', participantName: 'Synthetic Player', code: 'synthetic-one-use-code-0123456789', expiresAt: 1_800_000_000_000 });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'participant.viewer_invite.issue');
  assert.equal(JSON.stringify(audit[0]).includes(result.code), false);
});

test('concurrent clicks for one participant share a single one-use invite and audit record', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const { service, audit } = makeService({ createViewerCode: async (input) => {
    calls.push(input);
    await gate;
    return { eventCode: input.eventCode, code: 'synthetic-one-use-code-0123456789', expiresAt: 1_800_000_000_000 };
  } });
  const request = { actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1', participantId: 'player-1' };
  const first = service.issue(request);
  const second = service.issue(request);
  const third = service.issue(request);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  release();
  const results = await Promise.all([first, second, third]);
  assert.equal(results[0].code, results[1].code);
  assert.equal(results[1].code, results[2].code);
  assert.equal(audit.length, 1);
});

test('failed invite issuance releases its rate-limit reservation for a safe retry', async () => {
  let attempts = 0;
  const { service, audit } = makeService({ createViewerCode: async (input) => {
    attempts += 1;
    if (attempts === 1) throw new Error('synthetic provider failure');
    return { eventCode: input.eventCode, code: 'synthetic-one-use-code-0123456789', expiresAt: 1_800_000_000_000 };
  } });
  const request = { actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1', participantId: 'player-1' };
  await assert.rejects(service.issue(request), /synthetic provider failure/);
  const retry = await service.issue(request);
  assert.equal(retry.code, 'synthetic-one-use-code-0123456789');
  assert.equal(attempts, 2);
  assert.equal(audit.length, 1);
});

test('viewer invite rate limiting blocks a fourth sequential issuance in the same fifteen-minute window', async () => {
  const { service, calls, audit } = makeService();
  const request = { actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1', participantId: 'player-1' };
  await service.issue(request);
  await service.issue(request);
  await service.issue(request);
  await assert.rejects(service.issue(request), /too many times/);
  assert.equal(calls.length, 3);
  assert.equal(audit.length, 3);
});

test('participant cannot issue organizer viewer invites', async () => {
  const { service, calls, audit } = makeService();
  await assert.rejects(service.issue({ actor: { identity: 'player', role: 'participant' }, eventId: 'event-1', participantId: 'player-1' }), /administrator/);
  assert.equal(calls.length, 0);
  assert.equal(audit.length, 0);
});

test('viewer invites reject inactive events, non-roster identities, and disabled feeds', async () => {
  const inactive = makeService({ eventsRepository: { getEventDetails: () => ({ event: { eventId: 'event-1', eventCode: 'PILOT_1', status: 'draft' }, participants: [{ participantId: 'player-1', displayName: 'Player', eventRole: 'participant' }] }) } });
  await assert.rejects(inactive.service.issue({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1', participantId: 'player-1' }), /active event/);
  const nonMember = makeService();
  await assert.rejects(nonMember.service.issue({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1', participantId: 'missing' }), /active event participant/);
  const noFeed = makeService({ publicationRepository: { getFeedTarget: () => ({ endpoint: 'https://feed.example/v1', enabled: false }) } });
  await assert.rejects(noFeed.service.issue({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1', participantId: 'player-1' }), /feed is not enabled/);
});
