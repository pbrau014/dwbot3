import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantViewerCodeService } from '../src/application/participant-viewer-code-service.js';

test('viewer code is issued privately only to an active event member and records interaction idempotency', async () => {
  const transitions = []; const replies = []; let feedCalls = 0;
  const service = createParticipantViewerCodeService({
    eventsRepository: {
      findActiveEventByCode: ({ eventCode }) => eventCode === 'PILOT_1' ? { eventId: 'event1', eventCode } : null,
      findActiveEventParticipant: ({ discordUserId, eventId }) => discordUserId === '11111111111111111' && eventId === 'event1'
        ? { participantId: 'p1', eventRole: 'participant' } : null,
    },
    interactionsRepository: {
      beginInteraction: () => ({ duplicate: false }),
      transitionOutcome: (value) => transitions.push(value),
    },
    feedClient: { createViewerCode: async ({ participantId }) => { assert.equal(participantId, 'p1'); feedCalls += 1; return { eventCode: 'PILOT_1', code: 'synthetic-one-use-code-0123456789', expiresAt: 123456 }; } },
    verifyInteraction: async (interaction) => interaction?.verified === true
      ? { isApplicationInteraction: true, userId: interaction.userId, interactionId: interaction.id } : null,
    sendPrivateResponse: async (_interaction, response) => replies.push(response),
    clock: () => Date.parse('2026-11-08T12:00:00.000Z'),
  });
  const result = await service.issueViewerCode({ interaction: { verified: true, userId: '11111111111111111', id: '777777777777777777' }, eventCode: 'PILOT_1' });
  assert.equal(result.eventCode, 'PILOT_1');
  assert.equal(feedCalls, 1);
  assert.equal(replies[0].ephemeral, true);
  assert.match(replies[0].content, /synthetic-one-use-code/);
  assert.deepEqual(transitions.map((row) => row.nextOutcome), ['processing', 'succeeded']);
});

test('viewer code request rejects nonmembers and unverified interactions without contacting the feed', async () => {
  let feedCalls = 0;
  const service = createParticipantViewerCodeService({
    eventsRepository: {
      findActiveEventByCode: () => ({ eventId: 'event1', eventCode: 'PILOT_1' }),
      findActiveEventParticipant: () => null,
    },
    interactionsRepository: { beginInteraction() { throw new Error('must not begin'); }, transitionOutcome() {} },
    feedClient: { createViewerCode: async () => { feedCalls += 1; return {}; } },
    verifyInteraction: async (interaction) => interaction?.verified ? { isApplicationInteraction: true, userId: '22222222222222222', interactionId: '888888888888888888' } : null,
    sendPrivateResponse: async () => {},
  });
  await assert.rejects(service.issueViewerCode({ interaction: {}, eventCode: 'PILOT_1' }), /verified Discord/);
  await assert.rejects(service.issueViewerCode({ interaction: { verified: true }, eventCode: 'PILOT_1' }), /not an active event participant/);
  assert.equal(feedCalls, 0);
});
