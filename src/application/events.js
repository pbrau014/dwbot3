import { randomUUID } from 'node:crypto';
import { createWriteQueue } from '../persistence/write-queue.js';

const EVENT_ROLES = new Set(['participant', 'captain', 'referee', 'administrator']);

function requiredText(value, field, maxLength) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > maxLength) throw new Error(field + ' is required and must be no more than ' + maxLength + ' characters.');
  return text;
}

function optionalText(value, field, maxLength) {
  if (value === null || value === undefined || value === '') return null;
  return requiredText(value, field, maxLength);
}

function validateUtcTimestamp(value, field) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) {
    throw new Error(field + ' must be a UTC timestamp.');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(field + ' must be a valid UTC timestamp.');
  return date.toISOString();
}

function validateTimezone(value) {
  const timezone = requiredText(value, 'Event timezone', 100);
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date(0)); }
  catch { throw new Error('Event timezone must be a recognized IANA timezone.'); }
  return timezone;
}

export function createEventService({
  opened,
  authorizeAdmin,
  authorizeDiscordIdentity,
  authorizeRead,
  writeQueue = opened?.writeQueue ?? createWriteQueue(),
  now = () => new Date().toISOString(),
} = {}) {
  const repository = opened?.repositories?.events;
  if (!repository) throw new Error('An open DWBOT persistence context with an event repository is required.');
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Persistence services must share the database write queue.');
  if (typeof authorizeAdmin !== 'function' || typeof authorizeDiscordIdentity !== 'function' || typeof authorizeRead !== 'function') {
    throw new Error('Event, Discord identity, and read authorization callbacks are required.');
  }
  if (typeof now !== 'function') throw new Error('A UTC clock function is required.');

  async function createEvent(input = {}) {
    const eventCode = requiredText(input.eventCode, 'Event code', 40);
    if (!/^[A-Z0-9][A-Z0-9_-]*$/.test(eventCode)) throw new Error('Event code must use uppercase letters, numbers, underscore, or hyphen.');
    const name = requiredText(input.name, 'Event name', 160);
    const format = requiredText(input.format, 'Event format', 60);
    const timezone = validateTimezone(input.timezone);
    const startsAt = validateUtcTimestamp(input.startsAt, 'Event start time');
    const endsAt = validateUtcTimestamp(input.endsAt, 'Event end time');
    if (startsAt && endsAt && endsAt < startsAt) throw new Error('Event end time cannot precede its start time.');
    const rulesVersion = requiredText(input.rulesVersion, 'Rules version', 100);
    const authorized = await authorizeAdmin(input.actor, Object.freeze({ operation: 'create-event', eventCode }));
    if (authorized !== true) throw new Error('Event creation requires administrator authorization.');

    const eventId = randomUUID();
    const createdAt = now();
    return writeQueue.run(() => repository.createEventWithAudit({
      event: { eventId, eventCode, name, format, timezone, startsAt, endsAt, rulesVersion, createdAt, updatedAt: createdAt },
      audit: {
        actor: { identity: input.actor?.identity, role: input.actor?.role || 'administrator' },
        action: 'event.create', targetType: 'event', targetId: eventId,
        after: { eventCode, name, format, timezone, startsAt, endsAt, rulesVersion, status: 'draft' }, occurredAt: createdAt,
      },
    }));
  }

  async function linkDiscordParticipant({ discordUserId, displayName, actor } = {}) {
    const verifiedDiscordUserId = requiredText(discordUserId, 'Discord user ID', 100);
    const name = requiredText(displayName, 'Participant display name', 120);
    const authorized = await authorizeDiscordIdentity(actor, Object.freeze({ discordUserId: verifiedDiscordUserId }));
    if (authorized !== true) throw new Error('Discord identity could not be verified.');

    return writeQueue.run(() => {
      const existing = repository.findParticipantByDiscordUserId({ discordUserId: verifiedDiscordUserId });
      if (existing) {
        if (existing.deletionState !== 'active') throw new Error('This participant identity is not active.');
        return Object.freeze({ participantId: existing.participantId, displayName: existing.displayName, createdAt: existing.createdAt, reused: true });
      }
      const participantId = randomUUID();
      const createdAt = now();
      try {
        const participant = repository.createParticipant({ participantId, discordUserId: verifiedDiscordUserId, displayName: name, createdAt });
        return Object.freeze({ participantId: participant.participantId, displayName: participant.displayName, createdAt: participant.createdAt, reused: false });
      } catch (error) {
        if (String(error?.message ?? '').includes('UNIQUE constraint failed: participants.discord_user_id')) {
          const winner = repository.findParticipantByDiscordUserId({ discordUserId: verifiedDiscordUserId });
          if (winner?.deletionState === 'active') {
            return Object.freeze({ participantId: winner.participantId, displayName: winner.displayName, createdAt: winner.createdAt, reused: true });
          }
        }
        throw error;
      }
    });
  }

  async function resolveDiscordParticipant({ discordUserId, eventId, actor } = {}) {
    const verifiedDiscordUserId = requiredText(discordUserId, 'Discord user ID', 100);
    const validEventId = requiredText(eventId, 'Event ID', 80);
    if (actor?.type !== 'discord' || actor.identity !== verifiedDiscordUserId) {
      throw new Error('Discord interaction identity does not match the requested participant.');
    }
    const authorized = await authorizeDiscordIdentity(actor, Object.freeze({
      discordUserId: verifiedDiscordUserId, eventId: validEventId, operation: 'resolve-event-participant',
    }));
    if (authorized !== true) throw new Error('Discord identity could not be verified.');
    const row = repository.findActiveEventParticipant({ discordUserId: verifiedDiscordUserId, eventId: validEventId });
    if (!row) throw new Error('Linked Discord participant is not enrolled in an active event.');
    return Object.freeze({ participantId: row.participantId, displayName: row.displayName, eventRole: row.eventRole });
  }

  async function enrollParticipant({
    eventId, participantId, rosterAssignment = null, teamAssignment = null, eventRole = 'participant', actor,
  } = {}) {
    const validEventId = requiredText(eventId, 'Event ID', 80);
    const validParticipantId = requiredText(participantId, 'Participant ID', 80);
    const roster = optionalText(rosterAssignment, 'Roster assignment', 120);
    const team = optionalText(teamAssignment, 'Team assignment', 120);
    if (!EVENT_ROLES.has(eventRole)) throw new Error('Event role is not supported.');
    const authorized = await authorizeAdmin(actor, Object.freeze({
      operation: 'enroll-participant', eventId: validEventId, participantId: validParticipantId,
    }));
    if (authorized !== true) throw new Error('Roster changes require administrator authorization.');

    const joinedAt = now();
    return writeQueue.run(() => {
      try {
        return repository.enrollParticipantWithAudit({
          eventId: validEventId, participantId: validParticipantId, rosterAssignment: roster,
          teamAssignment: team, eventRole, joinedAt,
          audit: {
            actor: { identity: actor?.identity, role: actor?.role || 'administrator' },
            action: 'event.roster.enroll', targetType: 'event_roster', targetId: validParticipantId,
            after: { eventId: validEventId, rosterAssignment: roster, teamAssignment: team, eventRole }, occurredAt: joinedAt,
          },
        });
      } catch (error) {
        if (String(error?.message ?? '').includes('UNIQUE constraint failed: event_participants.event_id, event_participants.participant_id')) {
          throw new Error('Participant already belongs to this event.');
        }
        throw error;
      }
    });
  }

  async function createAndEnrollDiscordParticipant({ eventId, discordUserId, displayName, rosterAssignment = null,
    teamAssignment = null, eventRole = 'participant', reason, actor } = {}) {
    const validEventId = requiredText(eventId, 'Event ID', 80);
    const verifiedDiscordUserId = requiredText(discordUserId, 'Discord user ID', 24);
    if (!/^\d{17,24}$/.test(verifiedDiscordUserId)) throw new Error('A valid Discord user ID is required.');
    const name = requiredText(displayName, 'Participant display name', 120);
    if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error('Participant display name cannot contain control characters.');
    const roster = optionalText(rosterAssignment, 'Roster assignment', 120);
    const team = optionalText(teamAssignment, 'Team assignment', 120);
    if (roster && /[\u0000-\u001f\u007f]/.test(roster) || team && /[\u0000-\u001f\u007f]/.test(team)) {
      throw new Error('Roster and team assignments cannot contain control characters.');
    }
    if (!['participant', 'captain'].includes(eventRole)) throw new Error('Only participant or captain roles can use the Discord participant view.');
    const validReason = requiredText(reason, 'Reason', 500);
    if (/[\u0000-\u001f\u007f]/.test(validReason)) throw new Error('Reason cannot contain control characters.');
    const authorized = await authorizeAdmin(actor, Object.freeze({
      operation: 'link-event-participant', eventId: validEventId,
    }));
    if (authorized !== true) throw new Error('Linking a Discord participant requires administrator authorization.');

    const joinedAt = now();
    return writeQueue.run(() => repository.createAndEnrollDiscordParticipantWithAudit({
      participantId: randomUUID(), discordUserId: verifiedDiscordUserId, displayName: name,
      eventId: validEventId, rosterAssignment: roster, teamAssignment: team, eventRole, joinedAt,
      audit: {
        actor: { identity: actor?.identity, role: actor?.role || 'administrator' },
        action: 'event.roster.link_discord', targetType: 'event_roster', targetId: validEventId,
        after: { eventId: validEventId, displayName: name, rosterAssignment: roster, teamAssignment: team, eventRole, reason: validReason },
        occurredAt: joinedAt,
      },
    }));
  }

  async function listEvents(actor, requestedLimit = 50) {
    const authorized = await authorizeRead(actor, Object.freeze({ operation: 'list-events' }));
    if (authorized !== true) throw new Error('Actor is not authorized to list events.');
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) throw new Error('Event list limit is invalid.');
    return repository.listEvents({ limit: Math.min(requestedLimit, 100) });
  }

  async function getEvent(eventId, actor) {
    const validEventId = requiredText(eventId, 'Event ID', 80);
    const authorized = await authorizeRead(actor, Object.freeze({ eventId: validEventId }));
    if (authorized !== true) throw new Error('Actor is not authorized to read this event.');
    const details = repository.getEventDetails({ eventId: validEventId });
    if (!details) throw new Error('Event was not found.');
    return details;
  }

  async function recordRosterAction({eventId,participantId,action,reason,actor} = {}) {
    if (await authorizeAdmin(actor, {operation:'manage-roster-attendance',eventId,participantId}) !== true)
      throw new Error('Roster changes require administrator authorization.');
    const explanation = requiredText(reason,'Roster action reason',500);
    if (/[\u0000-\u001f\u007f]/.test(explanation)) throw new Error('Invalid roster reason.');
    return writeQueue.run(() => repository.recordRosterAction({eventId,participantId,action,reason:explanation,actor,occurredAt:now()}));
  }

  async function setParticipationLimits({actor,...options} = {}) {
    if (await authorizeAdmin(actor,{operation:'manage-roster-attendance',eventId:options.eventId}) !== true)
      throw new Error('Participation limits require administrator authorization.');
    return writeQueue.run(() => repository.setParticipationLimits({...options,actor,occurredAt:now()}));
  }

  function hasActiveEvent() {
    if (typeof repository.hasActiveEvent !== 'function') return false;
    return repository.hasActiveEvent() === true;
  }

  return Object.freeze({ createEvent, linkDiscordParticipant, resolveDiscordParticipant, enrollParticipant,
    createAndEnrollDiscordParticipant, recordRosterAction, setParticipationLimits, listEvents, getEvent, hasActiveEvent, get pendingWrites() { return writeQueue.pending; } });
}
