import { getParticipantScoringSummary } from './participant-scoring-summary.js';
import { tournamentTimeMs } from '../context/tournament-clock.js';
import { PARTICIPANT_SCHEDULE_PAGE_SIZE, PARTICIPANT_STANDINGS_PAGE_SIZE, PARTICIPANT_VIEW_MAX_PAGE } from '../discord/participant-view-limits.js';

const EVENT_CODE = /^[A-Z0-9_-]{1,40}$/;
const IDENTIFIER = /^[A-Za-z0-9_-]{1,100}$/;
const TRACE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const DISCORD_USER_ID = /^\d{17,24}$/;
const SUBMISSION_STATUSES = new Set(['received', 'queued', 'processing', 'review_required', 'completed', 'failed', 'cancelled']);
const RESULT_STATUSES = new Set(['not_ready', 'incomplete', 'conflicted', 'review_required', 'complete', 'corrected']);
const SCORE_STATUSES = new Set(['current', 'needs_review', 'not_calculated']);
const READABLE_EVENT_STATUSES = new Set(['scheduled', 'active', 'paused', 'closed', 'archived']);

function findParticipantEvent(eventsRepository, discordUserId, eventCode) {
  if (typeof eventsRepository.findParticipantEventByCode === 'function') {
    return eventsRepository.findParticipantEventByCode({ discordUserId, eventCode });
  }
  const event = eventsRepository.findActiveEventByCode({ eventCode });
  if (!event) return null;
  const member = eventsRepository.findActiveEventParticipant({ discordUserId, eventId: event.eventId });
  return member ? { ...event, participantId: member.participantId } : null;
}

function validOptionalUtc(value) {
  return value === null || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value);
}

export function createDiscordParticipantStatusService({ eventsRepository, submissionsRepository, roundScoresRepository = null, eventGamesRepository = null, projectionService, participantAppealCasesRepository = null, clock = tournamentTimeMs } = {}) {
  if (!eventsRepository || typeof eventsRepository.findActiveEventByCode !== 'function' ||
      typeof eventsRepository.findActiveEventParticipant !== 'function' ||
      typeof submissionsRepository?.getParticipantStatus !== 'function') {
    throw new Error('Discord participant status repositories are required.');
  }

  function getMySubmissionStatus({ discordUserId, eventCode, submissionId } = {}) {
    const suppliedSubmissionId = submissionId === undefined || submissionId === null || submissionId === '' ? null : submissionId;
    if (!DISCORD_USER_ID.test(discordUserId || '') || typeof eventCode !== 'string' ||
        !EVENT_CODE.test(eventCode.trim().toUpperCase()) || (suppliedSubmissionId !== null && !IDENTIFIER.test(suppliedSubmissionId))) return null;
    const normalizedEventCode = eventCode.trim().toUpperCase();
    const event = findParticipantEvent(eventsRepository, discordUserId, normalizedEventCode);
    if (!event) return null;
    if (!IDENTIFIER.test(event.participantId || '')) return null;
    let selectedSubmissionId = suppliedSubmissionId;
    if (selectedSubmissionId === null) {
      if (typeof submissionsRepository.listParticipantSubmissionIds !== 'function') return null;
      selectedSubmissionId = submissionsRepository.listParticipantSubmissionIds({
        eventCode: event.eventCode, eventId: event.eventId, participantId: event.participantId, limit: 1,
      })?.[0];
      if (!IDENTIFIER.test(selectedSubmissionId || '')) return null;
    }
    const status = submissionsRepository.getParticipantStatus({
      eventCode: event.eventCode, eventId: event.eventId, participantId: event.participantId, submissionId: selectedSubmissionId,
    });
    if (!status || !SUBMISSION_STATUSES.has(status.submissionStatus) || !RESULT_STATUSES.has(status.resultStatus)) return null;
    let selectedScore = status.score;
    if (selectedScore?.status === 'not_calculated' && status.submissionStatus === 'completed' &&
        ['complete', 'corrected'].includes(status.resultStatus)) {
      selectedScore = roundScoresRepository?.getParticipantRoundScore?.({
        eventId: event.eventId, participantId: event.participantId, submissionId: selectedSubmissionId,
      }) ?? selectedScore;
    }
    const scoreStatus = selectedScore?.status;
    if (!SCORE_STATUSES.has(scoreStatus)) return null;
    const score = scoreStatus === 'current' && Number.isSafeInteger(selectedScore.totalMicrounits)
      ? Object.freeze({ totalMicrounits: selectedScore.totalMicrounits, calculatedAt: selectedScore.calculatedAt,
          ...(selectedScore.roundNumber ? { roundNumber: selectedScore.roundNumber } : {}) })
      : null;
    if (scoreStatus === 'current' && score === null) return null;
    const result = { submissionId: selectedSubmissionId, submissionStatus: status.submissionStatus, resultStatus: status.resultStatus,
      scoreStatus, score, scoreCalculatedAt: selectedScore.calculatedAt || null };
    if (eventGamesRepository) result.activeScoring = getParticipantScoringSummary({ eventGamesRepository, eventId: event.eventId,
      participantId: event.participantId, submissionId: selectedSubmissionId });
    return Object.freeze(result);
  }

  function getMyLatestSubmissionReceipt({ discordUserId } = {}) {
    if (!DISCORD_USER_ID.test(discordUserId || '') || typeof submissionsRepository.getLatestParticipantReceipt !== 'function') return null;
    const receipt = submissionsRepository.getLatestParticipantReceipt({ discordUserId });
    if (!receipt || !IDENTIFIER.test(receipt.submissionId || '') ||
        (receipt.traceId !== null && (typeof receipt.traceId !== 'string' || !TRACE_ID.test(receipt.traceId))) ||
        !EVENT_CODE.test(receipt.eventCode || '') ||
        !validOptionalUtc(receipt.receivedAt) || receipt.receivedAt === null) return null;
    const metadata = receipt.eventMetadata;
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
    const candidates = [
      { label: 'Original file', sha256: receipt.imageSha256 || metadata.image_sha256 || metadata.original_sha256 },
      { label: 'Replay', sha256: receipt.replaySha256 || metadata.replay_sha256 },
      { label: 'Battle log', sha256: metadata.battle_log_sha256 },
    ];
    const fileHashes = [];
    for (const item of candidates) {
      if (item.sha256 == null) continue;
      if (typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) return null;
      if (!fileHashes.some((existing) => existing.label === item.label && existing.sha256 === item.sha256)) {
        fileHashes.push(Object.freeze(item));
      }
    }
    return Object.freeze({ eventCode: receipt.eventCode, submissionId: receipt.submissionId, traceId: receipt.traceId,
      receivedAt: receipt.receivedAt, fileHashes: Object.freeze(fileHashes) });
  }

  function getMySubmissions({ discordUserId, eventCode } = {}) {
    if (!DISCORD_USER_ID.test(discordUserId || '') || typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode.trim().toUpperCase()) ||
        typeof submissionsRepository.listParticipantSubmissionIds !== 'function') return null;
    const normalizedEventCode = eventCode.trim().toUpperCase();
    const event = findParticipantEvent(eventsRepository, discordUserId, normalizedEventCode);
    if (!event) return null;
    if (!IDENTIFIER.test(event.participantId || '')) return null;
    const submissionIds = submissionsRepository.listParticipantSubmissionIds({
      eventCode: event.eventCode, eventId: event.eventId, participantId: event.participantId, limit: 10,
    });
    if (!Array.isArray(submissionIds) || submissionIds.length > 10) return null;
    const results = [];
    for (const submissionId of submissionIds) {
      if (!IDENTIFIER.test(submissionId || '')) return null;
      const status = submissionsRepository.getParticipantStatus({ eventCode: event.eventCode, eventId: event.eventId,
        participantId: event.participantId, submissionId });
      if (!status || !SUBMISSION_STATUSES.has(status.submissionStatus) || !RESULT_STATUSES.has(status.resultStatus) ||
          !SCORE_STATUSES.has(status.score?.status) || typeof status.receivedAt !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(status.receivedAt) ||
          Number.isNaN(Date.parse(status.receivedAt)) || new Date(status.receivedAt).toISOString() !== status.receivedAt) continue;
      const scoreStatus = status.score.status;
      const totalMicrounits = scoreStatus === 'current' && Number.isSafeInteger(status.score.totalMicrounits)
        ? status.score.totalMicrounits : null;
      if (scoreStatus === 'current' && totalMicrounits === null) return null;
      results.push(Object.freeze({ submissionId, submissionStatus: status.submissionStatus, receivedAt: status.receivedAt,
        resultStatus: status.resultStatus, scoreStatus, totalMicrounits }));
    }
    return Object.freeze(results);
  }

  function getMyEvents({ discordUserId } = {}) {
    if (!DISCORD_USER_ID.test(discordUserId || '') || typeof eventsRepository.listParticipantEventsByDiscordUserId !== 'function') return null;
    const events = eventsRepository.listParticipantEventsByDiscordUserId({ discordUserId, limit: 10 });
    if (!Array.isArray(events) || events.length > 10) return null;
    const result = [];
    for (const event of events) {
      if (!event || !READABLE_EVENT_STATUSES.has(event.status) || !EVENT_CODE.test(event.eventCode || '') ||
          !IDENTIFIER.test(event.participantId || '') || !validOptionalUtc(event.startsAt ?? null) || !validOptionalUtc(event.endsAt ?? null)) return null;
      result.push(Object.freeze({ eventCode: event.eventCode, name: typeof event.name === 'string' ? event.name.slice(0, 100) : null,
        status: event.status, timezone: typeof event.timezone === 'string' ? event.timezone.slice(0, 80) : null,
        startsAt: event.startsAt || null, endsAt: event.endsAt || null }));
    }
    return Object.freeze(result);
  }

  function getMyAppeals({ discordUserId, eventCode } = {}) {
    if (!DISCORD_USER_ID.test(discordUserId || '') || typeof eventCode !== 'string' ||
        !EVENT_CODE.test(eventCode.trim().toUpperCase()) || typeof participantAppealCasesRepository?.listForParticipant !== 'function') return null;
    const event = findParticipantEvent(eventsRepository, discordUserId, eventCode.trim().toUpperCase());
    if (!event || !IDENTIFIER.test(event.eventId || '') || !IDENTIFIER.test(event.participantId || '') ||
        !EVENT_CODE.test(event.eventCode || '')) return null;
    const result = participantAppealCasesRepository.listForParticipant({ eventId: event.eventId, participantId: event.participantId, limit: 10 });
    if (!result || !Array.isArray(result.items) || result.items.length > 10 || typeof result.hasMore !== 'boolean') return null;
    const items = [];
    for (const item of result.items) {
      if (!item || !/^apl_[A-Fa-f0-9]{32}$/.test(item.appealId || '') || !STATUS.has(item.status) ||
          typeof item.reference !== 'string' || item.reference.length > 100 || !validOptionalUtc(item.receivedAt) ||
          !validOptionalUtc(item.deadlineAt ?? null) || !validOptionalUtc(item.decidedAt ?? null) ||
          (item.decisionReason != null && (typeof item.decisionReason !== 'string' || item.decisionReason.length > 800))) return null;
      items.push(Object.freeze({ appealId: item.appealId, reference: item.reference, status: item.status,
        receivedAt: item.receivedAt, deadlineAt: item.deadlineAt || null, decidedAt: item.decidedAt || null,
        decisionReason: item.decisionReason || null }));
    }
    return Object.freeze(items);
  }

  function getStandings({ discordUserId, eventCode, page = 1 } = {}) {
    if (!Number.isSafeInteger(page) || page < 1 || page > PARTICIPANT_VIEW_MAX_PAGE) return null;
    const snapshot = getApprovedEventProjection({ discordUserId, eventCode });
    if (!snapshot || !Array.isArray(snapshot.standings)) return null;
    const pageSize = PARTICIPANT_STANDINGS_PAGE_SIZE;
    const pageCount = Math.max(1, Math.ceil(snapshot.standings.length / pageSize));
    return Object.freeze({ eventCode: snapshot.event.eventCode, dataAsOf: new Date(snapshot.dataAsOf).toISOString(), page, pageCount,
      standings: Object.freeze(snapshot.standings.slice((page - 1) * pageSize, page * pageSize).map((row) => Object.freeze({
        rank: Number.isSafeInteger(row.rank) && row.rank > 0 ? row.rank : null,
        displayName: typeof row.displayName === 'string' ? row.displayName.slice(0, 80) : null,
        team: typeof row.team === 'string' ? row.team.slice(0, 80) : null,
        ...(row.adjustmentNote ? {adjustmentNote:row.adjustmentNote} : {}),
        scoreTotalMicrounits: Number.isSafeInteger(row.scoreTotalMicrounits) && row.scoreTotalMicrounits >= 0 ? row.scoreTotalMicrounits : null,
      }))) });
  }

  function getApprovedEventProjection({ discordUserId, eventCode } = {}) {
    if (!DISCORD_USER_ID.test(discordUserId || '') || typeof eventCode !== 'string' ||
        !EVENT_CODE.test(eventCode.trim().toUpperCase()) || typeof projectionService?.buildPreview !== 'function') return null;
    const normalizedEventCode = eventCode.trim().toUpperCase();
    const event = findParticipantEvent(eventsRepository, discordUserId, normalizedEventCode);
    if (!event) return null;
    if (!IDENTIFIER.test(event.participantId || '')) return null;
    const snapshot = projectionService.buildPreview({ eventId: event.eventId });
    if (!snapshot || snapshot.event?.eventCode !== event.eventCode || typeof snapshot.dataAsOf !== 'string' ||
        Number.isNaN(Date.parse(snapshot.dataAsOf)) || new Date(snapshot.dataAsOf).toISOString() !== snapshot.dataAsOf) return null;
    return snapshot;
  }

  function eventStatusFromSnapshot(snapshot) {
    if (!snapshot) return null;
    const event = snapshot.event;
    return Object.freeze({ eventCode: event.eventCode, dataAsOf: snapshot.dataAsOf,
      name: typeof event.name === 'string' ? event.name.slice(0, 100) : null,
      status: typeof event.status === 'string' ? event.status.slice(0, 40) : null,
      timezone: typeof event.timezone === 'string' ? event.timezone.slice(0, 80) : null,
      startsAt: typeof event.startsAt === 'string' ? event.startsAt : null,
      endsAt: typeof event.endsAt === 'string' ? event.endsAt : null });
  }

  function getEventStatus({ discordUserId, eventCode } = {}) {
    return eventStatusFromSnapshot(getApprovedEventProjection({ discordUserId, eventCode }));
  }

  function getLiveStatus({ discordUserId, eventCode } = {}) {
    const snapshot = getApprovedEventProjection({ discordUserId, eventCode });
    const status = eventStatusFromSnapshot(snapshot);
    if (!status || !Array.isArray(snapshot.schedule)) return null;
    const clockValue = clock();
    const now = clockValue instanceof Date ? clockValue.getTime() : clockValue;
    if (!Number.isFinite(now)) return null;
    const schedule = snapshot.schedule.filter((item) => item &&
      (item.title === null || typeof item.title === 'string') &&
      validOptionalUtc(item.startsAt ?? null) && validOptionalUtc(item.endsAt ?? null) &&
      (item.status === null || READABLE_EVENT_STATUSES.has(item.status)));
    const current = schedule.filter((item) => {
      const start = item.startsAt === null ? null : Date.parse(item.startsAt);
      const end = item.endsAt === null ? null : Date.parse(item.endsAt);
      return item.status === 'active' && (start === null || start <= now) && (end === null || end >= now) ||
        start !== null && start <= now && (end === null || end >= now) && !['closed', 'archived'].includes(item.status);
    }).sort((left, right) => Date.parse(right.startsAt || '1970-01-01T00:00:00.000Z') - Date.parse(left.startsAt || '1970-01-01T00:00:00.000Z'));
    const upcoming = schedule.filter((item) => item.startsAt !== null && Date.parse(item.startsAt) > now &&
      !['closed', 'archived'].includes(item.status)).sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt));
    const activity = current[0] || upcoming[0] || null;
    const activityState = current.length ? 'current' : activity ? 'upcoming' : null;
    return Object.freeze({ ...status, activity: activity ? Object.freeze({ title: activity.title,
      status: activity.status, startsAt: activity.startsAt, endsAt: activity.endsAt }) : null,
      activityState, countdownAt: activity ? activityState === 'current' ? activity.endsAt : activity.startsAt : null });
  }

  function getSchedule({ discordUserId, eventCode, page = 1 } = {}) {
    if (!Number.isSafeInteger(page) || page < 1 || page > PARTICIPANT_VIEW_MAX_PAGE) return null;
    const snapshot = getApprovedEventProjection({ discordUserId, eventCode });
    if (!snapshot || !Array.isArray(snapshot.schedule)) return null;
    const pageCount = Math.max(1, Math.ceil(snapshot.schedule.length / PARTICIPANT_SCHEDULE_PAGE_SIZE));
    const entries = snapshot.schedule.slice((page - 1) * PARTICIPANT_SCHEDULE_PAGE_SIZE, page * PARTICIPANT_SCHEDULE_PAGE_SIZE).map((item) => Object.freeze({
      title: typeof item.title === 'string' ? item.title.slice(0, 100) : null,
      startsAt: typeof item.startsAt === 'string' ? item.startsAt : null,
      endsAt: typeof item.endsAt === 'string' ? item.endsAt : null,
      timezone: typeof item.timezone === 'string' ? item.timezone.slice(0, 80) : null,
      status: typeof item.status === 'string' ? item.status.slice(0, 40) : null,
    }));
    const policy = snapshot.view?.evidenceRequirements;
    const rawOccurrences = policy?.occurrences ?? policy?.scoreGames;
    const occurrences = Array.isArray(rawOccurrences) ? rawOccurrences.slice(0, 100).flatMap((item) => {
      if (!item || !IDENTIFIER.test(item.gameId || '') || !Number.isSafeInteger(item.roundNumber) || item.roundNumber < 1 ||
          !Number.isSafeInteger(item.gameNumber) || item.gameNumber < 1) return [];
      return [Object.freeze({ gameId: item.gameId, roundNumber: item.roundNumber, gameNumber: item.gameNumber })];
    }) : Object.freeze([]);
    return Object.freeze({ eventCode: snapshot.event.eventCode, dataAsOf: snapshot.dataAsOf, page, pageCount,
      entries: Object.freeze(entries), occurrences: Object.freeze(occurrences) });
  }

  return Object.freeze({ getMyEvents, getMyAppeals, getMySubmissionStatus, getMyLatestSubmissionReceipt, getMySubmissions,
    getStandings, getEventStatus, getLiveStatus, getSchedule });
}

const STATUS = new Set(['received','under_review','upheld','denied','withdrawn','invalid']);
