import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiscordParticipantStatusService } from '../src/application/discord-participant-status.js';

test('Discord /my-appeals returns only the caller linked appeal state and final ruling', () => {
  const calls = [];
  const service = createDiscordParticipantStatusService({
    eventsRepository: {
      findActiveEventByCode() { return null; }, findActiveEventParticipant() { return null; },
      findParticipantEventByCode: (input) => { calls.push(['event', input]); return { eventId: 'event-1', eventCode: 'YOLO', participantId: 'p-1' }; },
    },
    submissionsRepository: { getParticipantStatus() {} },
    participantAppealCasesRepository: { listForParticipant: (input) => { calls.push(['appeals', input]); return { items: [
      { appealId: 'apl_0123456789abcdef0123456789abcdef', reference: 'match-2', status: 'upheld', receivedAt: '2026-11-14T20:00:00.000Z', deadlineAt: '2026-11-14T21:00:00.000Z', decidedAt: '2026-11-14T20:30:00.000Z', decisionReason: 'The official log candidate was confirmed.' },
    ], hasMore: false }; } },
  });
  assert.deepEqual(service.getMyAppeals({ discordUserId: '12345678901234567', eventCode: 'yolo' }), [
    { appealId: 'apl_0123456789abcdef0123456789abcdef', reference: 'match-2', status: 'upheld', receivedAt: '2026-11-14T20:00:00.000Z', deadlineAt: '2026-11-14T21:00:00.000Z', decidedAt: '2026-11-14T20:30:00.000Z', decisionReason: 'The official log candidate was confirmed.' },
  ]);
  assert.deepEqual(calls, [
    ['event', { discordUserId: '12345678901234567', eventCode: 'YOLO' }],
    ['appeals', { eventId: 'event-1', participantId: 'p-1', limit: 10 }],
  ]);
  assert.equal(service.getMyAppeals({ discordUserId: '12345678901234568', eventCode: 'yolo' }).length, 1);
  assert.equal(service.getMyAppeals({ discordUserId: 'bad', eventCode: 'yolo' }), null);
});

test('Discord participant status returns only the active caller’s safe score projection', () => {
  const calls = [];
  const service = createDiscordParticipantStatusService({
    eventsRepository: {
      findActiveEventByCode: (input) => { calls.push(['event', input]); return { eventId: 'event-1', eventCode: 'YOLO' }; },
      findActiveEventParticipant: (input) => { calls.push(['member', input]); return { participantId: 'p-1', eventRole: 'participant' }; },
    },
    submissionsRepository: {
      getParticipantStatus: (input) => { calls.push(['status', input]); return {
        submissionStatus: 'completed', resultStatus: 'corrected', fields: [{ fieldName: 'player', value: 'PRIVATE FIELD' }],
        score: { status: 'current', totalMicrounits: 12345678, calculatedAt: '2026-11-10T12:00:00.000Z' },
      }; },
    },
  });
  assert.deepEqual(service.getMySubmissionStatus({ discordUserId: '12345678901234567', eventCode: 'yolo', submissionId: 'submission-1' }), {
    submissionId: 'submission-1', submissionStatus: 'completed', resultStatus: 'corrected', scoreStatus: 'current',
    score: { totalMicrounits: 12345678, calculatedAt: '2026-11-10T12:00:00.000Z' },
    scoreCalculatedAt: '2026-11-10T12:00:00.000Z',
  });
  assert.deepEqual(calls, [
    ['event', { eventCode: 'YOLO' }],
    ['member', { discordUserId: '12345678901234567', eventId: 'event-1' }],
    ['status', { eventCode: 'YOLO', eventId: 'event-1', participantId: 'p-1', submissionId: 'submission-1' }],
  ]);
});

test('Discord participant status selects the caller’s newest submission when no submission ID is supplied', () => {
  const calls = [];
  const service = createDiscordParticipantStatusService({
    eventsRepository: {
      findActiveEventByCode: () => ({ eventId: 'event-1', eventCode: 'YOLO' }),
      findActiveEventParticipant: () => ({ participantId: 'p-1' }),
    },
    submissionsRepository: {
      listParticipantSubmissionIds: (input) => { calls.push(['list', input]); return ['latest-submission']; },
      getParticipantStatus: (input) => { calls.push(['status', input]); return {
        submissionStatus: 'completed', resultStatus: 'complete', fields: [],
        score: { status: 'current', totalMicrounits: 9876543, calculatedAt: '2026-11-10T12:00:00.000Z' },
      }; },
    },
  });
  const result = service.getMySubmissionStatus({ discordUserId: '12345678901234567', eventCode: 'YOLO' });
  assert.equal(result.submissionId, 'latest-submission');
  assert.deepEqual(calls, [
    ['list', { eventCode: 'YOLO', eventId: 'event-1', participantId: 'p-1', limit: 1 }],
    ['status', { eventCode: 'YOLO', eventId: 'event-1', participantId: 'p-1', submissionId: 'latest-submission' }],
  ]);
});

test('Discord private score status includes assigned night formula without admin-only fields', () => {
  const service = createDiscordParticipantStatusService({
    eventsRepository: {
      findActiveEventByCode: () => ({ eventId: 'event-1', eventCode: 'YOLO' }),
      findActiveEventParticipant: () => ({ participantId: 'p-1' }),
    },
    submissionsRepository: { getParticipantStatus: () => ({ submissionStatus: 'completed', resultStatus: 'complete',
      score: { status: 'not_calculated', totalMicrounits: null, calculatedAt: null } }) },
    eventGamesRepository: { getParticipantScoringContextForSubmission: (input) => {
      assert.deepEqual(input, { eventId: 'event-1', participantId: 'p-1', submissionId: 'submission-1' });
      return { scoringNightKey: '2026-11-09', scoreKind: 'race', primaryMetric: null };
    } },
  });
  const status = service.getMySubmissionStatus({ discordUserId: '12345678901234567', eventCode: 'YOLO', submissionId: 'submission-1' });
  assert.deepEqual(status.activeScoring, { scoringNightKey: '2026-11-09', formulaFamily: 'race_inverse_time',
    metricCode: 'race_elapsed_seconds', metricLabel: 'Race time (shorter is better)', formulaVersion: 'dwbot-three-family-neutral-coefficients-2026-11-12.v2' });
  assert.equal(Object.hasOwn(status.activeScoring, 'gameId'), false);
  assert.equal(Object.hasOwn(status.activeScoring, 'coefficientProfile'), false);
});

test('Discord participant status hides scores that are missing, stale, or not owned by the caller', () => {
  let lookupCount = 0;
  const service = createDiscordParticipantStatusService({
    eventsRepository: {
      findActiveEventByCode: () => ({ eventId: 'event-1', eventCode: 'YOLO' }),
      findActiveEventParticipant: ({ discordUserId }) => discordUserId === '12345678901234567' ? { participantId: 'p-1' } : null,
    },
    submissionsRepository: { getParticipantStatus: ({ submissionId }) => { lookupCount += 1; if (submissionId !== 'submission-1') return null; return {
      submissionStatus: 'completed', resultStatus: 'review_required', fields: [],
      score: { status: 'needs_review', totalMicrounits: null, calculatedAt: '2026-11-10T12:00:00.000Z' },
    }; } },
  });
  assert.deepEqual(service.getMySubmissionStatus({ discordUserId: '12345678901234567', eventCode: 'YOLO', submissionId: 'submission-1' }), {
    submissionId: 'submission-1', submissionStatus: 'completed', resultStatus: 'review_required', scoreStatus: 'needs_review', score: null,
    scoreCalculatedAt: '2026-11-10T12:00:00.000Z',
  });
  assert.equal(service.getMySubmissionStatus({ discordUserId: '22345678901234567', eventCode: 'YOLO', submissionId: 'submission-1' }), null);
  assert.equal(service.getMySubmissionStatus({ discordUserId: '12345678901234567', eventCode: 'YOLO', submissionId: 'other-submission' }), null);
  assert.equal(lookupCount, 2);
});

test('Discord participant status reports a pending submission without exposing fields', () => {
  const service = createDiscordParticipantStatusService({
    eventsRepository: {
      findActiveEventByCode: () => ({ eventId: 'event-1', eventCode: 'YOLO' }),
      findActiveEventParticipant: () => ({ participantId: 'p-1' }),
    },
    submissionsRepository: { getParticipantStatus: () => ({ submissionStatus: 'processing', resultStatus: 'not_ready', fields: [],
      score: { status: 'not_calculated', totalMicrounits: null, calculatedAt: null } }) },
  });
  assert.deepEqual(service.getMySubmissionStatus({ discordUserId: '12345678901234567', eventCode: 'YOLO', submissionId: 'submission-1' }), {
    submissionId: 'submission-1', submissionStatus: 'processing', resultStatus: 'not_ready', scoreStatus: 'not_calculated', score: null, scoreCalculatedAt: null,
  });
});

test('Discord participant submissions list is capped, private, and contains no field evidence', () => {
  const calls = [];
  const service = createDiscordParticipantStatusService({
    eventsRepository: {
      findActiveEventByCode: () => ({ eventId: 'event-1', eventCode: 'YOLO' }),
      findActiveEventParticipant: ({ discordUserId }) => discordUserId === '12345678901234567' ? { participantId: 'p-1' } : null,
    },
    submissionsRepository: {
      listParticipantSubmissionIds: (input) => { calls.push(['list', input]); return ['sub-new', 'sub-old']; },
      getParticipantStatus: ({ submissionId }) => {
        calls.push(['status', submissionId]);
        return { submissionStatus: 'completed', receivedAt: submissionId === 'sub-new' ? '2026-11-10T12:00:00.000Z' : '2026-11-09T12:00:00.000Z',
          resultStatus: 'complete', fields: [{ fieldName: 'player', value: 'PRIVATE PLAYER' }],
          score: { status: submissionId === 'sub-new' ? 'current' : 'needs_review', totalMicrounits: submissionId === 'sub-new' ? 2000000 : null,
            calculatedAt: '2026-11-10T12:00:00.000Z' } };
      },
    },
  });
  assert.deepEqual(service.getMySubmissions({ discordUserId: '12345678901234567', eventCode: 'YOLO' }), [
    { submissionId: 'sub-new', submissionStatus: 'completed', receivedAt: '2026-11-10T12:00:00.000Z', resultStatus: 'complete', scoreStatus: 'current', totalMicrounits: 2000000 },
    { submissionId: 'sub-old', submissionStatus: 'completed', receivedAt: '2026-11-09T12:00:00.000Z', resultStatus: 'complete', scoreStatus: 'needs_review', totalMicrounits: null },
  ]);
  assert.deepEqual(calls[0], ['list', { eventCode: 'YOLO', eventId: 'event-1', participantId: 'p-1', limit: 10 }]);
  assert.equal(calls.filter(([kind]) => kind === 'status').length, 2);
  assert.equal(JSON.stringify(service.getMySubmissions({ discordUserId: '22345678901234567', eventCode: 'YOLO' })).includes('PRIVATE PLAYER'), false);
});

test('Discord participant event list includes scheduled through archived memberships and omits private fields', () => {
  const calls = [];
  const service = createDiscordParticipantStatusService({
    eventsRepository: {
      findActiveEventByCode() { throw new Error('active-only lookup should not be used when readable lookup is available'); },
      findActiveEventParticipant() { throw new Error('active-only lookup should not be used when readable lookup is available'); },
      listParticipantEventsByDiscordUserId: (input) => {
        calls.push(input);
        return ['scheduled', 'active', 'paused', 'closed', 'archived'].map((status, index) => ({
          eventId: `event-${index}`, eventCode: `EVENT${index}`, name: `Event ${index}`, status, timezone: 'UTC',
          startsAt: '2026-11-10T12:00:00.000Z', endsAt: null, participantId: 'private-participant-id',
          displayName: 'private display name', eventRole: 'participant', secret: 'must not escape',
        }));
      },
    },
    submissionsRepository: { getParticipantStatus() {}, listParticipantSubmissionIds() {} },
  });
  assert.deepEqual(service.getMyEvents({ discordUserId: '12345678901234567' }), [
    { eventCode: 'EVENT0', name: 'Event 0', status: 'scheduled', timezone: 'UTC', startsAt: '2026-11-10T12:00:00.000Z', endsAt: null },
    { eventCode: 'EVENT1', name: 'Event 1', status: 'active', timezone: 'UTC', startsAt: '2026-11-10T12:00:00.000Z', endsAt: null },
    { eventCode: 'EVENT2', name: 'Event 2', status: 'paused', timezone: 'UTC', startsAt: '2026-11-10T12:00:00.000Z', endsAt: null },
    { eventCode: 'EVENT3', name: 'Event 3', status: 'closed', timezone: 'UTC', startsAt: '2026-11-10T12:00:00.000Z', endsAt: null },
    { eventCode: 'EVENT4', name: 'Event 4', status: 'archived', timezone: 'UTC', startsAt: '2026-11-10T12:00:00.000Z', endsAt: null },
  ]);
  assert.deepEqual(calls, [{ discordUserId: '12345678901234567', limit: 10 }]);
  assert.equal(service.getMyEvents({ discordUserId: 'not-a-discord-id' }), null);
});

test('Discord participant read commands authorize scheduled, closed, and archived memberships without weakening old repositories', () => {
  for (const eventStatus of ['scheduled', 'closed', 'archived']) {
    const service = createDiscordParticipantStatusService({
      eventsRepository: {
        findActiveEventByCode() { throw new Error('readable lookup should be preferred'); },
        findActiveEventParticipant() { throw new Error('readable lookup should be preferred'); },
        findParticipantEventByCode: ({ discordUserId, eventCode }) => discordUserId === '12345678901234567' && eventCode === 'YOLO'
          ? { eventId: 'event-1', eventCode, status: eventStatus, participantId: 'p-1', eventRole: 'participant' } : null,
      },
      submissionsRepository: { getParticipantStatus: () => ({ submissionStatus: 'completed', resultStatus: 'complete', fields: [],
        score: { status: 'current', totalMicrounits: 1000000, calculatedAt: '2026-11-10T12:00:00.000Z' } }) },
      projectionService: { buildPreview: () => ({ event: { eventCode: 'YOLO', status: eventStatus }, dataAsOf: '2026-11-10T12:00:00.000Z', standings: [], schedule: [] }) },
    });
    assert.equal(service.getMySubmissionStatus({ discordUserId: '12345678901234567', eventCode: 'YOLO', submissionId: 'submission-1' }).scoreStatus, 'current', eventStatus);
    assert.deepEqual(service.getStandings({ discordUserId: '12345678901234567', eventCode: 'YOLO' }).standings, [], eventStatus);
    assert.equal(service.getEventStatus({ discordUserId: '12345678901234567', eventCode: 'YOLO' }).status, eventStatus);
    assert.deepEqual(service.getSchedule({ discordUserId: '12345678901234567', eventCode: 'YOLO' }).entries, []);
    assert.equal(service.getMySubmissionStatus({ discordUserId: '22345678901234567', eventCode: 'YOLO', submissionId: 'submission-1' }), null);
  }
});

test('Discord standings requires active event membership and returns only approved bounded projection fields', () => {
  const calls = [];
  const service = createDiscordParticipantStatusService({
    eventsRepository: {
      findActiveEventByCode: ({ eventCode }) => { calls.push(['event', eventCode]); return { eventId: 'event-1', eventCode }; },
      findActiveEventParticipant: ({ participantId, eventId, discordUserId }) => { calls.push(['member', discordUserId, eventId]); return { participantId: 'p-1' }; },
    },
    submissionsRepository: { getParticipantStatus() {}, listParticipantSubmissionIds() {} },
    projectionService: { buildPreview: ({ eventId }) => { calls.push(['projection', eventId]); return {
      event: { eventCode: 'YOLO' }, dataAsOf: '2026-11-10T12:00:00.000Z',
      standings: Array.from({ length: 500 }, (_, index) => ({ rank: index + 1, displayName: `Pilot ${index + 1}`, team: null,
        scoreTotalMicrounits: index === 0 ? 1234567 : null, battleScores: [{ private: 'must not escape' }] })),
    }; } },
  });
  const result = service.getStandings({ discordUserId: '12345678901234567', eventCode: 'yolo', page: 2 });
  assert.equal(result.eventCode, 'YOLO');
  assert.equal(result.page, 2);
  assert.equal(result.pageCount, 25);
  assert.equal(result.standings.length, 20);
  assert.equal(result.standings[0].rank, 21);
  assert.equal(Object.hasOwn(result.standings[0], 'battleScores'), false);
  const lastPage = service.getStandings({ discordUserId: '12345678901234567', eventCode: 'yolo', page: 13 });
  assert.equal(lastPage.standings.length, 20);
  assert.equal(lastPage.standings[0].rank, 241);
  assert.equal(lastPage.pageCount, 25);
  const pageFourteen = service.getStandings({ discordUserId: '12345678901234567', eventCode: 'yolo', page: 14 });
  assert.equal(pageFourteen.standings.length, 20);
  assert.equal(pageFourteen.standings[0].rank, 261);
  assert.equal(service.getStandings({ discordUserId: '12345678901234567', eventCode: 'yolo', page: 10001 }), null);
  assert.deepEqual(calls, [['event', 'YOLO'], ['member', '12345678901234567', 'event-1'], ['projection', 'event-1'],
    ['event', 'YOLO'], ['member', '12345678901234567', 'event-1'], ['projection', 'event-1'],
    ['event', 'YOLO'], ['member', '12345678901234567', 'event-1'], ['projection', 'event-1']]);
  assert.equal(service.getStandings({ discordUserId: 'bad', eventCode: 'YOLO' }), null);
});

test('Discord event status and schedule require membership and expose only their projection fields', () => {
  const eventsRepository = {
    findActiveEventByCode: ({ eventCode }) => ({ eventId: 'event-1', eventCode }),
    findActiveEventParticipant: ({ discordUserId }) => discordUserId === '12345678901234567' ? { participantId: 'p-1' } : null,
  };
  const service = createDiscordParticipantStatusService({ eventsRepository,
    submissionsRepository: { getParticipantStatus() {}, listParticipantSubmissionIds() {} },
    projectionService: { buildPreview: () => ({
      event: { eventCode: 'YOLO', name: 'Event Name', status: 'active', timezone: 'UTC', startsAt: '2026-11-10T10:00:00.000Z', endsAt: null,
        secret: 'not returned' },
      dataAsOf: '2026-11-10T12:00:00.000Z',
      view: { evidenceRequirements: { occurrences: [
        { gameId: 'game_1', roundNumber: 1, gameNumber: 1, items: [{ id: 'private-extra', status: 'required' }], secret: 'omit' },
        { gameId: '../../bad', roundNumber: 1, gameNumber: 2 },
      ] } },
      schedule: Array.from({ length: 22 }, (_, index) => ({ title: `Game ${index + 1}`, startsAt: '2026-11-10T13:00:00.000Z',
        endsAt: null, timezone: 'UTC', status: 'scheduled', description: 'private details' })),
    }) },
  });
  assert.deepEqual(service.getEventStatus({ discordUserId: '12345678901234567', eventCode: 'yolo' }), {
    eventCode: 'YOLO', dataAsOf: '2026-11-10T12:00:00.000Z', name: 'Event Name', status: 'active', timezone: 'UTC',
    startsAt: '2026-11-10T10:00:00.000Z', endsAt: null,
  });
  const schedule = service.getSchedule({ discordUserId: '12345678901234567', eventCode: 'YOLO' });
  assert.equal(schedule.entries.length, 10);
  assert.equal(schedule.pageCount, 3);
  assert.equal(schedule.page, 1);
  assert.deepEqual(schedule.entries[0], { title: 'Game 1', startsAt: '2026-11-10T13:00:00.000Z', endsAt: null, timezone: 'UTC', status: 'scheduled' });
  assert.deepEqual(schedule.occurrences, [{ gameId: 'game_1', roundNumber: 1, gameNumber: 1 }]);
  assert.equal(JSON.stringify(schedule).includes('private-extra'), false);
  const schedulePageTwo = service.getSchedule({ discordUserId: '12345678901234567', eventCode: 'YOLO', page: 2 });
  assert.equal(schedulePageTwo.entries.length, 10);
  assert.equal(schedulePageTwo.entries[0].title, 'Game 11');
  const schedulePageThree = service.getSchedule({ discordUserId: '12345678901234567', eventCode: 'YOLO', page: 3 });
  assert.equal(schedulePageThree.entries.length, 2);
  assert.equal(service.getSchedule({ discordUserId: '12345678901234567', eventCode: 'YOLO', page: 10001 }), null);
  assert.equal(service.getSchedule({ discordUserId: '22345678901234567', eventCode: 'YOLO' }), null);
});

test('Discord /status returns the member event state and current activity with its relative deadline source', () => {
  const service = createDiscordParticipantStatusService({
    eventsRepository: { findActiveEventByCode: ({ eventCode }) => ({ eventId: 'event-1', eventCode }),
      findActiveEventParticipant: ({ discordUserId }) => discordUserId === '12345678901234567' ? { participantId: 'p-1' } : null },
    submissionsRepository: { getParticipantStatus() {} },
    projectionService: { buildPreview: () => ({ event: { eventCode: 'YOLO', status: 'active', name: 'Event' },
      dataAsOf: '2026-11-10T12:00:00.000Z', schedule: [
        { title: 'Round 2', status: 'active', startsAt: '2026-11-10T11:00:00.000Z', endsAt: '2026-11-10T13:00:00.000Z', timezone: 'UTC' },
        { title: 'Round 3', status: 'scheduled', startsAt: '2026-11-10T14:00:00.000Z', endsAt: null, timezone: 'UTC' },
      ] }) },
    clock: () => Date.parse('2026-11-10T12:00:00.000Z'),
  });
  assert.deepEqual(service.getLiveStatus({ discordUserId: '12345678901234567', eventCode: 'YOLO' }), {
    eventCode: 'YOLO', dataAsOf: '2026-11-10T12:00:00.000Z', name: 'Event', status: 'active', timezone: null,
    startsAt: null, endsAt: null,
    activity: { title: 'Round 2', status: 'active', startsAt: '2026-11-10T11:00:00.000Z', endsAt: '2026-11-10T13:00:00.000Z' },
    activityState: 'current', countdownAt: '2026-11-10T13:00:00.000Z',
  });
  assert.equal(service.getLiveStatus({ discordUserId: '22345678901234567', eventCode: 'YOLO' }), null);
});

test('Discord /receipt returns only the latest member receipt fields and rejects malformed stored hashes', () => {
  const receipt = { submissionId: 'submission-1', traceId: 'trace_receipt_1', eventCode: 'YOLO', receivedAt: '2026-11-10T12:00:00.000Z',
    imageSha256: null, replaySha256: 'a'.repeat(64), eventMetadata: { battle_log_sha256: 'b'.repeat(64), battle_log_source_path: 'C:\\private\\python.log' } };
  const service = createDiscordParticipantStatusService({
    eventsRepository: { findActiveEventByCode() {}, findActiveEventParticipant() {} },
    submissionsRepository: { getParticipantStatus() {}, getLatestParticipantReceipt: () => receipt },
  });
  assert.deepEqual(service.getMyLatestSubmissionReceipt({ discordUserId: '12345678901234567' }), {
    eventCode: 'YOLO', submissionId: 'submission-1', traceId: 'trace_receipt_1', receivedAt: '2026-11-10T12:00:00.000Z',
    fileHashes: [{ label: 'Replay', sha256: 'a'.repeat(64) }, { label: 'Battle log', sha256: 'b'.repeat(64) }],
  });
  assert.equal(JSON.stringify(service.getMyLatestSubmissionReceipt({ discordUserId: '12345678901234567' })).includes('private'), false);
  receipt.traceId = null;
  const legacy = service.getMyLatestSubmissionReceipt({ discordUserId: '12345678901234567' });
  assert.equal(legacy.submissionId, 'submission-1');
  assert.equal(legacy.traceId, null);
  assert.equal(legacy.fileHashes.length, 2);
  receipt.traceId = '';
  assert.equal(service.getMyLatestSubmissionReceipt({ discordUserId: '12345678901234567' }), null);
  receipt.traceId = 'invalid trace id';
  assert.equal(service.getMyLatestSubmissionReceipt({ discordUserId: '12345678901234567' }), null);
  receipt.traceId = 'trace_receipt_1';
  receipt.eventMetadata.battle_log_sha256 = 'not-a-hash';
  assert.equal(service.getMyLatestSubmissionReceipt({ discordUserId: '12345678901234567' }), null);
  assert.equal(service.getMyLatestSubmissionReceipt({ discordUserId: 'invalid' }), null);
});

test('my-score falls back only for a completed unscored submission owned by the caller', () => {
  let status = 'not_calculated';
  let reads = 0;
  const service = createDiscordParticipantStatusService({
    eventsRepository: {
      findActiveEventByCode: () => ({ eventId: 'e1', eventCode: 'YOLO' }),
      findActiveEventParticipant: () => ({ participantId: 'p1' }),
    },
    submissionsRepository: {
      listParticipantSubmissionIds: () => ['s1'],
      getParticipantStatus: () => ({ submissionStatus: 'completed', resultStatus: 'corrected',
        score: { status, totalMicrounits: 7 } }),
    },
    roundScoresRepository: { getParticipantRoundScore(input) {
      reads++;
      assert.deepEqual(input, { eventId: 'e1', participantId: 'p1', submissionId: 's1' });
      return { status: 'current', roundNumber: 1, totalMicrounits: 0, calculatedAt: '2026-12-17T12:00:00.000Z' };
    } },
  });
  const read = () => service.getMySubmissionStatus({ discordUserId: '12345678901234567', eventCode: 'YOLO' });
  assert.deepEqual(read().score, { roundNumber: 1, totalMicrounits: 0, calculatedAt: '2026-12-17T12:00:00.000Z' });
  status = 'current';
  assert.equal(read().score.totalMicrounits, 7);
  status = 'needs_review';
  assert.equal(read().score, null);
  assert.equal(reads, 1);
});
