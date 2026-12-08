import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantDiscordOperationsService } from '../src/application/participant-tournament-chat.js';
import { validateParticipantOperationResult } from '../src/feed/participant-operation-relay.js';

const guildId = '12345678901234567';
const event = Object.freeze({ eventId: 'event_grace_1', eventCode: 'GRACE_1', participantId: 'participant_grace_1', displayName: 'Synthetic Captain', status: 'active' });
const publishedAt = '2026-11-15T00:00:00.000Z';
const baseDeadline = '2026-11-16T00:00:00.000Z';
const evaluatedAt = '2026-11-16T02:30:00.000Z';
const outage = Object.freeze({ outageId: 'dgo_00000000000000000000000000000001', guildId,
  startedAt: '2026-11-15T23:00:00.000Z', endedAt: '2026-11-16T02:00:00.000Z' });

function fixture({ outages = [outage], includeOutageRepository = true, eventStatus = 'active', trackingState = 'ready' } = {}) {
  let created = null;
  const eventConfiguration = { rulePackage: { evidenceRetentionPolicy: { appealWindow: { choiceId: '24_hours' } } } };
  const selectedEvent = Object.freeze({ ...event, status: eventStatus, appealDeadlineAt: baseDeadline });
  const repositories = {
    events: { findAppealEventByParticipant: () => selectedEvent },
    discordWorkspaces: { getForGuild: () => null },
    participantActionReceipts: { findByActionId: () => null },
    submissions: { getParticipantStatus: () => null },
    eventConfigurations: { getLatest: () => ({ configuration: eventConfiguration }) },
    publicationOutbox: { listEventPublicationTargets: () => ({ targets: [
      { destination: 'discord', purpose: 'participant_hub', visibility: 'public', enabled: true, lastPublishedAt: publishedAt },
    ] }) },
    participantAppealCases: {
      findByIdempotencyKey: () => null,
      create(input) {
        created = input;
        if (input.deadlineAt && Date.parse(input.receivedAt) > Date.parse(input.deadlineAt)) throw new Error('The appeal window has expired.');
        return { ...input, appealId: 'apl_0123456789abcdef0123456789abcdef', notificationStatus: 'pending' };
      },
    },
  };
  if (includeOutageRepository) repositories.discordGatewayOutages = { getTrackingState: () => trackingState, listForAppealGrace: ({ guildId: requestedGuild, asOf }) => {
    assert.equal(requestedGuild, guildId); assert.equal(asOf, evaluatedAt); return outages;
  } };
  const service = createParticipantDiscordOperationsService({
    opened: { repositories, writeQueue: { run: async (work) => work() } },
    discordClient: { publishMessage: async () => ({ messageId: '12345678901234568' }) },
    guildId, clock: () => evaluatedAt,
  });
  const request = {
    requestId: 'act_0123456789abcdef0123456789abcdef', eventCode: event.eventCode, participantId: event.participantId,
    operationId: 'submit-support-request', schemaVersion: 1, idempotencyKey: 'participant-appeal-request-001',
    payload: { category: 'appeal', reference: 'match-7', message: 'Please review the saved result.' },
    createdAt: Date.now(), expiresAt: Date.now() + 120000, attempt: 1,
  };
  return { service, request, getCreated: () => created };
}

test('a verified Gateway outage crossing the appeal cutoff extends and persists the effective cutoff', async () => {
  const testCase = fixture();
  const result = await testCase.service.dispatch(testCase.request);
  assert.equal(result.status, 'completed');
  assert.deepEqual(validateParticipantOperationResult('submit-support-request', result.status, result.result), result.result);
  assert.equal(result.result.deadlineAt, '2026-11-16T03:00:00.000Z');
  assert.equal(result.result.deadlineGraceMs, 3 * 60 * 60 * 1000);
  assert.equal(testCase.getCreated().deadlineAt, '2026-11-16T03:00:00.000Z');
  assert.equal(testCase.getCreated().originalDeadlineAt, baseDeadline);
  assert.equal(testCase.getCreated().deadlineGraceMs, 3 * 60 * 60 * 1000);
  assert.deepEqual(testCase.getCreated().deadlineGraceOutageIds, [outage.outageId]);
});

test('appeal remains expired when outage history does not cross the cutoff', async () => {
  const testCase = fixture({ outages: [{ ...outage, startedAt: '2026-11-15T19:00:00.000Z', endedAt: '2026-11-15T20:00:00.000Z' }] });
  const result = await testCase.service.dispatch(testCase.request);
  assert.deepEqual(result, { status: 'declined', result: { reasonCode: 'appeal_deadline_expired' } });
  assert.equal(testCase.getCreated().deadlineAt, baseDeadline);
  assert.equal(testCase.getCreated().deadlineGraceMs, 0);
});

test('appeal creation fails closed when Gateway outage history is unavailable', async () => {
  const testCase = fixture({ includeOutageRepository: false });
  const result = await testCase.service.dispatch(testCase.request);
  assert.deepEqual(result, { status: 'declined', result: { reasonCode: 'workspace_unavailable' } });
  assert.equal(testCase.getCreated(), null);
});

test('appeal creation fails closed when outage persistence reported an incomplete history', async () => {
  const testCase = fixture({ trackingState: 'degraded' });
  assert.deepEqual(await testCase.service.dispatch(testCase.request), { status: 'declined', result: { reasonCode: 'workspace_unavailable' } });
  assert.equal(testCase.getCreated(), null);
});

test('an archived event remains appealable only during verified outage grace', async () => {
  const withinGrace = fixture({ eventStatus: 'archived' });
  assert.equal((await withinGrace.service.dispatch(withinGrace.request)).status, 'completed');
  const afterGrace = fixture({ eventStatus: 'archived', outages: [] });
  assert.deepEqual(await afterGrace.service.dispatch(afterGrace.request), { status: 'declined', result: { reasonCode: 'event_inactive' } });
  assert.equal(afterGrace.getCreated(), null);
});
