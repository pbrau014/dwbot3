import { statfsSync } from 'node:fs';
import { assertSettingsEditable } from './settings-deadline.js';
import { FIXED_METRIC_TIEBREAKS, fixtureStandings } from '../domain/fixture-standings.js';
import { archiveChampionship } from './championship-archive.js';
import { finalRevision, usesReviewedFinals } from './evening-results.js';
import { createPublicTournamentProjectionRepository } from './public-tournament-projection-repository.js';
import { tournamentDate } from '../context/tournament-clock.js';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const EVENT_ROLE = new Set(['participant', 'captain', 'referee', 'administrator']);
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
import { calculateAppealDeadline } from '../domain/appeal-window.js';

function requiredText(value, label, maxLength) {
  if (typeof value !== 'string') throw new Error('A valid ' + label + ' is required.');
  const result = value.trim();
  if (!result || result.length > maxLength || /[\u0000-\u001f\u007f]/.test(result)) throw new Error('A valid ' + label + ' is required.');
  return result;
}

function identifier(value, label) {
  const result = requiredText(value, label, 80);
  if (!ID.test(result)) throw new Error('A valid ' + label + ' is required.');
  return result;
}

function utcTimestamp(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error(label + ' must be a normalized UTC timestamp.');
  }
  return value;
}

function mapEvent(row) {
  return Object.freeze({
    eventId: row.event_id, eventCode: row.event_code, name: row.name, format: row.format, timezone: row.timezone,
    startsAt: row.starts_at, endsAt: row.ends_at, status: row.status, rulesVersion: row.rules_version,
    scoringRuleSetId: row.scoring_rule_set_id, closedAt: row.closed_at || null, appealDeadlineAt: row.appeal_deadline_at || null,
    archivedAt: row.archived_at || null, createdAt: row.created_at, updatedAt: row.updated_at,
  });
}

/**
 * Typed SQLite boundary for local event and roster operations.
 * @param {{ db: { prepare: Function, exec: Function }, adminAudit: { insertInTransaction: Function } }} opened
 */
export function createEventsRepository({ db, adminAudit, dataDir, eventGames } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function' ||
      typeof adminAudit?.insertInTransaction !== 'function') {
    throw new Error('An open DWBOT event/audit persistence context is required.');
  }
  const eventById = db.prepare('SELECT event_id, event_code, name, format, timezone, starts_at, ends_at, status, rules_version, scoring_rule_set_id, closed_at, appeal_deadline_at, archived_at, created_at, updated_at FROM events WHERE event_id = ?');
  const participantByDiscordId = db.prepare('SELECT participant_id, display_name, created_at, deletion_state FROM participants WHERE discord_user_id = ?');
  const insertParticipant = db.prepare("INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, deletion_state) VALUES (?, ?, ?, ?, ?, 'active')");
  const activeParticipantForEvent = db.prepare(
    "SELECT p.participant_id, p.display_name, ep.event_role FROM participants p JOIN event_participants ep ON ep.participant_id = p.participant_id " +
    "JOIN events e ON e.event_id = ep.event_id WHERE p.discord_user_id = ? AND p.deletion_state = 'active' " +
    "AND ep.event_id = ? AND ep.event_role IN ('participant', 'captain') AND e.status = 'active'",
  );
  const activeEventByCode = db.prepare("SELECT event_id,event_code FROM events WHERE event_code=? AND status='active'");
  const activeRosterMemberById = db.prepare(
    "SELECT p.discord_user_id,p.display_name,ep.event_role FROM participants p JOIN event_participants ep ON ep.participant_id=p.participant_id " +
    "JOIN events e ON e.event_id=ep.event_id WHERE p.participant_id=? AND ep.event_id=? AND p.deletion_state='active' " +
    "AND ep.event_role IN ('participant','captain') AND e.status='active'",
  );
  const appealEventByParticipant = db.prepare(
    "SELECT e.event_id,e.event_code,e.name,e.status,e.timezone,e.closed_at,e.appeal_deadline_at,p.participant_id,p.display_name,ep.event_role " +
    "FROM events e JOIN event_participants ep ON ep.event_id=e.event_id JOIN participants p ON p.participant_id=ep.participant_id " +
    "WHERE e.event_code=? AND ep.participant_id=? AND p.deletion_state='active' AND ep.event_role IN ('participant','captain') " +
    "AND e.status IN ('active','paused','closed','archived')",
  );
  const participantEventByCode = db.prepare(
    "SELECT e.event_id,e.event_code,e.name,e.status,e.timezone,e.starts_at,e.ends_at,p.participant_id,p.display_name,ep.event_role " +
    "FROM events e JOIN event_participants ep ON ep.event_id=e.event_id JOIN participants p ON p.participant_id=ep.participant_id " +
    "WHERE e.event_code=? AND p.discord_user_id=? AND p.deletion_state='active' " +
    "AND ep.event_role IN ('participant','captain') AND e.status IN ('scheduled','active','paused','closed','archived')",
  );
  const participantEventList = db.prepare(
    "SELECT e.event_id,e.event_code,e.name,e.status,e.timezone,e.starts_at,e.ends_at,p.participant_id,p.display_name,ep.event_role " +
    "FROM event_participants ep JOIN participants p ON p.participant_id=ep.participant_id JOIN events e ON e.event_id=ep.event_id " +
    "WHERE p.discord_user_id=? AND p.deletion_state='active' AND ep.event_role IN ('participant','captain') " +
    "AND e.status IN ('scheduled','active','paused','closed','archived') " +
    "ORDER BY CASE e.status WHEN 'active' THEN 0 WHEN 'scheduled' THEN 1 WHEN 'paused' THEN 2 WHEN 'closed' THEN 3 ELSE 4 END, " +
    "CASE WHEN e.starts_at IS NULL THEN 1 ELSE 0 END,e.starts_at,e.event_code LIMIT ?",
  );
  const participantById = db.prepare('SELECT participant_id, display_name, deletion_state FROM participants WHERE participant_id = ?');
  const eventExistsStatement = db.prepare('SELECT 1 AS found FROM events WHERE event_id = ?');
  const activeEventExistsStatement = db.prepare("SELECT 1 AS found FROM events WHERE status='active' LIMIT 1");
  const insertRoster = db.prepare('INSERT INTO event_participants (event_id, participant_id, roster_assignment, team_assignment, event_role, joined_at) VALUES (?, ?, ?, ?, ?, ?)');
  const eventList = db.prepare('SELECT event_id, event_code, name, format, timezone, starts_at, ends_at, status, rules_version, scoring_rule_set_id, closed_at, appeal_deadline_at, archived_at, created_at, updated_at FROM events ORDER BY created_at DESC, event_id LIMIT ?');
  const eventParticipants = db.prepare(
    "SELECT p.participant_id, p.display_name, ep.roster_assignment, ep.team_assignment, ep.event_role, ep.joined_at, ep.first_eligible_round, ep.withdrawn_from_round, ep.checked_in_at " +
    "FROM event_participants ep JOIN participants p ON p.participant_id = ep.participant_id " +
    "WHERE ep.event_id = ? AND p.deletion_state = 'active' ORDER BY p.display_name, p.participant_id",
  );

  function createEventWithAudit({ event, audit } = {}) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('Event record is invalid.');
    const values = {
      eventId: identifier(event.eventId, 'event ID'),
      eventCode: requiredText(event.eventCode, 'event code', 40),
      name: requiredText(event.name, 'event name', 160),
      format: requiredText(event.format, 'event format', 60),
      timezone: requiredText(event.timezone, 'event timezone', 100),
      startsAt: event.startsAt === null ? null : utcTimestamp(event.startsAt, 'Event start time', true),
      endsAt: event.endsAt === null ? null : utcTimestamp(event.endsAt, 'Event end time', true),
      rulesVersion: requiredText(event.rulesVersion, 'rules version', 100),
      createdAt: utcTimestamp(event.createdAt, 'Event creation time'),
      updatedAt: utcTimestamp(event.updatedAt, 'Event update time'),
    };
    if (!EVENT_CODE.test(values.eventCode)) throw new Error('A valid event code is required.');
    if (values.startsAt && values.endsAt && values.endsAt < values.startsAt) throw new Error('Event end time cannot precede its start time.');

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare("INSERT INTO events (event_id, event_code, name, format, timezone, starts_at, ends_at, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, NULL, ?, ?)")
        .run(values.eventId, values.eventCode, values.name, values.format, values.timezone, values.startsAt, values.endsAt,
          values.rulesVersion, values.createdAt, values.updatedAt);
      adminAudit.insertInTransaction(audit);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return mapEvent({
      event_id: values.eventId, event_code: values.eventCode, name: values.name, format: values.format,
      timezone: values.timezone, starts_at: values.startsAt, ends_at: values.endsAt, status: 'draft',
      rules_version: values.rulesVersion, scoring_rule_set_id: null, created_at: values.createdAt, updated_at: values.updatedAt,
    });
  }

  function findParticipantByDiscordUserId({ discordUserId } = {}) {
    const id = requiredText(discordUserId, 'Discord user ID', 100);
    const row = participantByDiscordId.get(id);
    return row ? Object.freeze({ participantId: row.participant_id, displayName: row.display_name, createdAt: row.created_at, deletionState: row.deletion_state }) : null;
  }

  function createParticipant({ participantId, discordUserId, displayName, createdAt } = {}) {
    const id = identifier(participantId, 'participant ID');
    const discordId = requiredText(discordUserId, 'Discord user ID', 100);
    const name = requiredText(displayName, 'participant display name', 120);
    const timestamp = utcTimestamp(createdAt, 'Participant creation time');
    db.exec('BEGIN IMMEDIATE');
    try {
      insertParticipant.run(id, discordId, name, timestamp, timestamp);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return Object.freeze({ participantId: id, displayName: name, createdAt: timestamp, deletionState: 'active' });
  }

  function findActiveEventParticipant({ discordUserId, eventId } = {}) {
    const row = activeParticipantForEvent.get(
      requiredText(discordUserId, 'Discord user ID', 100),
      identifier(eventId, 'event ID'),
    );
    return row ? Object.freeze({ participantId: row.participant_id, displayName: row.display_name, eventRole: row.event_role }) : null;
  }

  function findActiveEventByCode({ eventCode } = {}) {
    const code = requiredText(eventCode, 'event code', 40).toUpperCase();
    const row = activeEventByCode.get(code);
    return row ? Object.freeze({ eventId: row.event_id, eventCode: row.event_code }) : null;
  }

  function findActiveRosterMemberByParticipantId({ participantId, eventId } = {}) {
    const row = activeRosterMemberById.get(identifier(participantId, 'participant ID'), identifier(eventId, 'event ID'));
    return row ? Object.freeze({ participantId, eventId, discordUserId: row.discord_user_id, displayName: row.display_name, eventRole: row.event_role }) : null;
  }

  function findAppealEventByParticipant({ eventCode, participantId } = {}) {
    const code=requiredText(eventCode,'event code',40).toUpperCase();
    const participantKey=identifier(participantId,'participant ID');
    if(!EVENT_CODE.test(code))throw new Error('A valid event code is required.');
    const row=appealEventByParticipant.get(code,participantKey);
    return row?Object.freeze({eventId:row.event_id,eventCode:row.event_code,name:row.name,status:row.status,timezone:row.timezone,
      closedAt:row.closed_at||null,appealDeadlineAt:row.appeal_deadline_at||null,participantId:row.participant_id,displayName:row.display_name,eventRole:row.event_role}):null;
  }

  function mapReadableParticipantEvent(row) {
    return row ? Object.freeze({
      eventId: row.event_id, eventCode: row.event_code, name: row.name, status: row.status,
      timezone: row.timezone, startsAt: row.starts_at, endsAt: row.ends_at,
      participantId: row.participant_id, displayName: row.display_name, eventRole: row.event_role,
    }) : null;
  }

  function findParticipantEventByCode({ discordUserId, eventCode } = {}) {
    const userId = requiredText(discordUserId, 'Discord user ID', 24);
    const code = requiredText(eventCode, 'event code', 40).toUpperCase();
    return mapReadableParticipantEvent(participantEventByCode.get(code, userId));
  }

  function listParticipantEventsByDiscordUserId({ discordUserId, limit = 10 } = {}) {
    const userId = requiredText(discordUserId, 'Discord user ID', 24);
    if (!/^\d{17,24}$/.test(userId) || !Number.isSafeInteger(limit) || limit < 1 || limit > 10) {
      throw new Error('Participant event list settings are invalid.');
    }
    return Object.freeze(participantEventList.all(userId, limit).map(mapReadableParticipantEvent));
  }

  function findParticipantForEnrollment({ participantId } = {}) {
    const row = participantById.get(identifier(participantId, 'participant ID'));
    return row ? Object.freeze({ participantId: row.participant_id, displayName: row.display_name, deletionState: row.deletion_state }) : null;
  }

  function eventExists({ eventId } = {}) {
    return Boolean(eventExistsStatement.get(identifier(eventId, 'event ID')));
  }

  function hasActiveEvent() {
    return Boolean(activeEventExistsStatement.get());
  }

  function enrollParticipantWithAudit({ eventId, participantId, rosterAssignment = null, teamAssignment = null, eventRole = 'participant', joinedAt, audit } = {}) {
    const eventKey = identifier(eventId, 'event ID');
    const participantKey = identifier(participantId, 'participant ID');
    const roster = rosterAssignment === null ? null : requiredText(rosterAssignment, 'roster assignment', 120);
    const team = teamAssignment === null ? null : requiredText(teamAssignment, 'team assignment', 120);
    if (!EVENT_ROLE.has(eventRole)) throw new Error('Event role is not supported.');
    const timestamp = utcTimestamp(joinedAt, 'Roster join time');
    db.exec('BEGIN IMMEDIATE');
    try {
      const participant = participantById.get(participantKey);
      if (!participant || participant.deletion_state !== 'active') throw new Error('Active participant was not found.');
      if (!eventExistsStatement.get(eventKey)) throw new Error('Event was not found.');
      insertRoster.run(eventKey, participantKey, roster, team, eventRole, timestamp);
      adminAudit.insertInTransaction(audit);
      db.exec('COMMIT');
      return Object.freeze({
        eventId: eventKey, participantId: participantKey, displayName: participant.display_name,
        rosterAssignment: roster, teamAssignment: team, eventRole, joinedAt: timestamp,
      });
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function enrollReader({actor,eventId,participantId,name,joinedAt}) {
    const event = identifier(eventId,'event ID');
    const id = identifier(participantId,'participant ID');
    const timestamp = utcTimestamp(joinedAt,'Roster join time');
    if (actor?.role !== 'administrator' || !/^[a-zA-Z0-9_]{1,40}$/.test(name)) throw Error('Invalid Reader enrollment');
    const identity = 'pilot:' + event + ':' + id;
    if (identity.length > 120) throw Error('Reader identity is too long');
    db.exec('BEGIN IMMEDIATE');
    try {
      const details = getEventDetails({eventId:event});
      if (details?.event.status !== 'active' ||
          details.participants.some(p => p.displayName.toLowerCase() === name.toLowerCase()))
        throw Error('Check the active roster before enrolling a new player');
      const started = db.prepare("SELECT MAX(round_number) AS last FROM event_games WHERE event_id=? AND status IN ('open','closed')").get(event);
      const first = (started.last || 0) + 1;
      insertParticipant.run(id,identity,name,timestamp,timestamp);
      db.prepare("INSERT INTO event_participants (event_id,participant_id,event_role,joined_at,first_eligible_round) VALUES (?,?,'participant',?,?)")
        .run(event,id,timestamp,first);
      adminAudit.insertInTransaction({actor,action:'event.roster.enroll',targetType:'event_roster',targetId:id,
        occurredAt:timestamp,after:{eventId:event,eventRole:'participant',source:'reader',firstEligibleRound:first}});
      db.exec('COMMIT');
      return id;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function createAndEnrollDiscordParticipantWithAudit({ participantId, discordUserId, displayName, eventId, rosterAssignment = null,
    teamAssignment = null, eventRole = 'participant', joinedAt, audit } = {}) {
    const newParticipantKey = identifier(participantId, 'participant ID');
    const discordId = requiredText(discordUserId, 'Discord user ID', 24);
    if (!/^\d{17,24}$/.test(discordId)) throw new Error('A valid Discord user ID is required.');
    const name = requiredText(displayName, 'participant display name', 120);
    if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error('A valid participant display name is required.');
    const eventKey = identifier(eventId, 'event ID');
    const roster = rosterAssignment === null ? null : requiredText(rosterAssignment, 'roster assignment', 120);
    const team = teamAssignment === null ? null : requiredText(teamAssignment, 'team assignment', 120);
    if (roster && /[\u0000-\u001f\u007f]/.test(roster) || team && /[\u0000-\u001f\u007f]/.test(team)) {
      throw new Error('Roster and team assignments cannot contain control characters.');
    }
    if (!new Set(['participant', 'captain']).has(eventRole)) throw new Error('Only participant or captain roles can use the Discord participant view.');
    const timestamp = utcTimestamp(joinedAt, 'Roster join time');
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!eventExistsStatement.get(eventKey)) throw new Error('Event was not found.');
      const existing = participantByDiscordId.get(discordId);
      if (existing && existing.deletion_state !== 'active') throw new Error('This Discord participant identity is inactive.');
      const selectedParticipantId = existing?.participant_id || newParticipantKey;
      if (!existing) insertParticipant.run(selectedParticipantId, discordId, name, timestamp, timestamp);
      try {
        insertRoster.run(eventKey, selectedParticipantId, roster, team, eventRole, timestamp);
      } catch (error) {
        if (String(error?.message || '').includes('UNIQUE constraint failed: event_participants.event_id, event_participants.participant_id')) {
          throw new Error('Participant already belongs to this event.');
        }
        throw error;
      }
      adminAudit.insertInTransaction(audit);
      db.exec('COMMIT');
      return Object.freeze({
        eventId: eventKey, participantId: selectedParticipantId,
        displayName: existing?.display_name || name, rosterAssignment: roster, teamAssignment: team,
        eventRole, joinedAt: timestamp, reusedIdentity: Boolean(existing),
      });
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function listEvents({ limit } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Event list limit must be between 1 and 100.');
    const events = eventList.all(limit).map(mapEvent);
    return Object.freeze({ events: Object.freeze(events) });
  }

  function rosterCheckInOpensAt(event) {
    const policy = participationLimits(event.event_id);
    if (policy?.checkInOpensAt) return policy.checkInOpensAt;
    const setup = db.prepare("SELECT json_extract(accepted_json,'$.checkIn') AS lead FROM pilot_setup WHERE event_id=? AND accepted_json IS NOT NULL").get(event.event_id);
    return event.starts_at && Number.isInteger(setup?.lead) ? new Date(Date.parse(event.starts_at) - setup.lead * 60000).toISOString() : null;
  }

  function participationLimits(eventId) {
    return db.prepare(`SELECT revision,submission_cap AS submissionCap,deadline_at AS deadlineAt,
      check_in_opens_at AS checkInOpensAt,check_in_closes_at AS checkInClosesAt,policy_reference AS policyReference
      FROM event_participation_limits WHERE event_id=?`).get(eventId) || null;
  }

  function setParticipationLimits({eventId,expectedRevision,submissionCap,deadlineAt,checkInOpensAt,checkInClosesAt,policyReference,actor,occurredAt}) {
    const id = identifier(eventId,'event ID');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      (submissionCap !== null && (!Number.isSafeInteger(submissionCap) || submissionCap < 1))) throw new Error('Invalid participation limits.');
    for (const value of [deadlineAt,checkInOpensAt,checkInClosesAt]) utcTimestamp(value,'Participation window',true);
    if (checkInClosesAt && (!checkInOpensAt || checkInClosesAt < checkInOpensAt)) throw new Error('Invalid check-in window.');
    const reference = requiredText(policyReference,'Published policy reference',500);
    const values = {submissionCap,deadlineAt,checkInOpensAt,checkInClosesAt,policyReference:reference};
    db.exec('BEGIN IMMEDIATE');
    try {
      const event = eventById.get(id);
      if (!event) throw new Error('Event not found.');
      const before = participationLimits(id);
      if (!before || !Object.entries(values).every(([key,value]) => value === before[key])) {
        if (expectedRevision !== (before?.revision || 0) || ['closed','archived'].includes(event.status) ||
          db.prepare("SELECT 1 FROM event_games WHERE event_id=? AND status IN ('open','closed') LIMIT 1").get(id) ||
          db.prepare('SELECT 1 FROM submissions WHERE event_id=? LIMIT 1').get(id) ||
          db.prepare('SELECT 1 FROM event_participants WHERE event_id=? AND checked_in_at IS NOT NULL LIMIT 1').get(id))
          throw Object.assign(new Error('Participation limits are locked or changed.'),{code:'participation_limits_conflict'});
        assertSettingsEditable(db,{eventId:id,at:occurredAt});
        db.prepare(`INSERT INTO event_participation_limits(event_id,revision,submission_cap,deadline_at,check_in_opens_at,check_in_closes_at,policy_reference)
          VALUES(?,?,?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET revision=excluded.revision,submission_cap=excluded.submission_cap,
          deadline_at=excluded.deadline_at,check_in_opens_at=excluded.check_in_opens_at,check_in_closes_at=excluded.check_in_closes_at,policy_reference=excluded.policy_reference`)
          .run(id,expectedRevision+1,submissionCap,deadlineAt,checkInOpensAt,checkInClosesAt,reference);
        adminAudit.insertInTransaction({actor,action:'event.participation.limits',targetType:'event',targetId:id,before:before || undefined,after:{...values,revision:expectedRevision+1},occurredAt});
      }
      const result = participationLimits(id);
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function recordRosterAction({ eventId, participantId, action, actor, reason, occurredAt }) {
    const id = identifier(eventId, 'event ID');
    const player = identifier(participantId, 'participant ID');
    const timestamp = utcTimestamp(occurredAt, 'Roster action time');
    db.exec('BEGIN IMMEDIATE');
    try {
      const event = eventById.get(id);
      const member = db.prepare("SELECT ep.* FROM event_participants ep JOIN participants p USING(participant_id) WHERE ep.event_id=? AND ep.participant_id=? AND ep.event_role IN ('participant','captain') AND p.deletion_state='active'").get(id, player);
      if (!event || !member) throw new Error('Roster participant not found.');
      if (!['check_in','withdraw'].includes(action)) throw new Error('Invalid roster action.');
      if (!(action === 'check_in' ? member.checked_in_at : member.withdrawn_from_round)) {
        if (['closed','archived'].includes(event.status)) throw new Error('Roster changes require an unfinished event.');
        const after = {eventId:id, reason};
        if (action === 'check_in') {
          const opensAt = rosterCheckInOpensAt(event);
          const closesAt = participationLimits(id)?.checkInClosesAt || event.ends_at;
          if (member.withdrawn_from_round || !opensAt || timestamp < opensAt || (closesAt && timestamp > closesAt))
            throw new Error('Participant is outside the configured check-in window.');
          db.prepare('UPDATE event_participants SET checked_in_at=? WHERE event_id=? AND participant_id=?').run(timestamp,id,player);
          after.checkedInAt = timestamp;
        } else {
          const started = db.prepare("SELECT MAX(round_number) AS last FROM event_games WHERE event_id=? AND status IN ('open','closed')").get(id);
          after.withdrawnFromRound = Math.max(member.first_eligible_round,(started.last || 0) + 1);
          db.prepare('UPDATE event_participants SET withdrawn_from_round=? WHERE event_id=? AND participant_id=?').run(after.withdrawnFromRound,id,player);
        }
        adminAudit.insertInTransaction({actor,action:'event.roster.'+action,targetType:'event_roster',targetId:player,after,occurredAt:timestamp});
      }
      db.exec('COMMIT');
      return {eventId:id,participantId:player,action};
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function getEventDetails({ eventId } = {}) {
    const id = identifier(eventId, 'event ID');
    const event = eventById.get(id);
    if (!event) return null;
    const participants = eventParticipants.all(id).map((row) => Object.freeze({
      participantId: row.participant_id, displayName: row.display_name, rosterAssignment: row.roster_assignment,
      teamAssignment: row.team_assignment, eventRole: row.event_role, joinedAt: row.joined_at,
      firstEligibleRound: row.first_eligible_round, withdrawnFromRound: row.withdrawn_from_round, checkedInAt: row.checked_in_at,
    }));
    return Object.freeze({ event: mapEvent(event), participationLimits: participationLimits(id), checkInOpensAt: rosterCheckInOpensAt(event), participants: Object.freeze(participants) });
  }

  function transitionStatus({ eventId, nextStatus, actor, reason, occurredAt = tournamentDate().toISOString() } = {}, { simulationMode = false, readerPublication = null } = {}) {
    const id=identifier(eventId,'event ID');
    if(actor?.role!=='administrator'||!['scheduled','active','paused','closed','archived'].includes(nextStatus)||typeof reason!=='string'||!reason.trim()||reason.length>500||
       typeof occurredAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(occurredAt)||Number.isNaN(Date.parse(occurredAt))||new Date(occurredAt).toISOString()!==occurredAt) throw new Error('Invalid administrator event status transition.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const before=eventById.get(id); if(!before)throw new Error('Event was not found.');
      const allowed={draft:['scheduled'],scheduled:['active'],active:['paused','closed'],paused:['active','closed'],closed:['active','archived'],archived:[]};
      if(!allowed[before.status]?.includes(nextStatus))throw new Error('Event status transition is not allowed.');
      if (nextStatus === 'active') {
        if (dataDir) {
          const disk = statfsSync(dataDir);
          if (disk.bavail * disk.bsize < 16 * 1024 * 1024) throw new Error('Insufficient storage for live tournament operations.');
        }
        const blocked = db.prepare(`SELECT 1 FROM discord_publications WHERE event_id=? AND enabled=1 AND status='failed'
          UNION ALL SELECT 1 FROM discord_publication_outbox j JOIN discord_publications p USING(publication_id)
          WHERE j.event_id=? AND p.enabled=1 AND j.source_version=p.source_version AND j.state IN ('failed','retry') LIMIT 1`).get(id,id);
        if (blocked) throw new Error('Resolve failed or deferred publication operations before going live.');
      }
      if(nextStatus==='scheduled'&&before.status==='draft'){
        if(!before.starts_at||!before.ends_at)throw new Error('Event start and end times are required before scheduling.');
        const approvedConfiguration=db.prepare(`SELECT c.event_configuration_id,c.configuration_sha256,c.setup_confirmation_id,
          r.decision,r.artifact_sha256 AS review_artifact_sha256,rc.artifact_sha256 AS confirmation_artifact_sha256,
          rc.draft_revision,d.revision AS current_draft_revision
          FROM event_configuration_versions c
          JOIN organizer_setup_readiness_confirmations rc ON rc.confirmation_id=c.setup_confirmation_id
          JOIN organizer_setup_reviews r ON r.review_id=rc.review_id
          JOIN organizer_setup_drafts d ON d.setup_draft_id=rc.setup_draft_id
          WHERE c.event_id=? ORDER BY c.configuration_version DESC,c.event_configuration_id DESC LIMIT 1`).get(id);
        if(!approvedConfiguration||approvedConfiguration.decision!=='approved_for_prerequisites'||
          approvedConfiguration.configuration_sha256!==approvedConfiguration.confirmation_artifact_sha256||
          approvedConfiguration.configuration_sha256!==approvedConfiguration.review_artifact_sha256||
          approvedConfiguration.draft_revision!==approvedConfiguration.current_draft_revision){
          throw new Error('Event requires a current approved questionnaire configuration before scheduling.');
        }
        const plannedGames=db.prepare('SELECT event_configuration_id,status,starts_at,ends_at FROM event_games WHERE event_id=?').all(id);
        if(!plannedGames.length||plannedGames.some(game=>game.event_configuration_id!==approvedConfiguration.event_configuration_id||game.status!=='planned')){
          throw new Error('At least one planned game using the current approved configuration is required before scheduling.');
        }
        if(plannedGames.some(game=>game.starts_at<before.starts_at||game.ends_at>before.ends_at)){
          throw new Error('Every planned game must fit within the event start and end times.');
        }
      }
      let closedAt=before.closed_at||null, appealDeadlineAt=before.appeal_deadline_at||null, archivedAt=before.archived_at||null;
      if(['closed','archived'].includes(nextStatus) && usesReviewedFinals(db,id)){
        const rows=createPublicTournamentProjectionRepository({db,eventGames}).getPublicProjectionRows({eventId:id,organizerPreview:true});
        if(!finalRevision(db,id,rows).approved)throw new Error('Publish the current final standings before event closeout.');
      }
      if(nextStatus==='closed'){
        const fixture = db.prepare('SELECT state_json FROM published_fixture_revisions WHERE event_id=? ORDER BY revision DESC LIMIT 1').get(id);
        const fixtureState = fixture ? JSON.parse(fixture.state_json) : null;
        if (fixtureState?.policy.tiebreaks[0] === FIXED_METRIC_TIEBREAKS[0]) {
          const standings = fixtureStandings(fixtureState.stageSeeds, fixtureState.rounds, fixtureState.policy);
          const pending = standings.find(row => row.pendingTiebreak);
          if (pending) throw new Error('Complete the missing tiebreaker metric before closing the event: ' + pending.pendingTiebreak);
          if (!fixtureState.finished) throw new Error('Finalize the published fixtures before closing the event.');
        }
        const games=db.prepare('SELECT status,closed_at FROM event_games WHERE event_id=?').all(id);
        if(!games.length||games.some(game=>!['closed','void'].includes(game.status))||games.some(game=>game.status==='closed'&&!game.closed_at))throw new Error('All scheduled games must be closed or void with recorded actual end times before closing the event.');
        const latestGameEnd=games.filter(game=>game.status==='closed').map(game=>game.closed_at).sort().at(-1);
        const published=readerPublication ? readerPublication(id) : db.prepare("SELECT last_published_at FROM discord_publications WHERE event_id=? AND purpose='participant_hub' AND visibility='public' AND enabled=1 AND status='published' AND published_version=source_version AND last_published_at IS NOT NULL ORDER BY last_published_at DESC LIMIT 1").get(id);
        if(!published && !simulationMode)throw new Error('Publish the current participant hub before closing the event.');
        const configRow=db.prepare('SELECT configuration_json FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC,event_configuration_id DESC LIMIT 1').get(id);
        let choiceId;try{const policy=JSON.parse(configRow?.configuration_json||'{}')?.rulePackage;
          choiceId=policy?.evidenceCollectionPolicy?.appealWindow?.choiceId??policy?.evidenceRetentionPolicy?.appealWindow?.choiceId;}catch{}
        if (latestGameEnd && Date.parse(occurredAt)<Date.parse(latestGameEnd)) {
          throw new Error('Event closeout cannot precede the last game end time.');
        }
        if (published && Date.parse(published.last_published_at)>Date.parse(occurredAt)) {
          throw new Error('Event closeout cannot precede the participant hub publication.');
        }
        const resultPostedAt=published?.last_published_at ?? occurredAt;
        closedAt=occurredAt;
        appealDeadlineAt=calculateAppealDeadline({choiceId,resultPostedAt,lastGameEndedAt:latestGameEnd});
        db.prepare("UPDATE participant_appeal_cases SET deadline_at=? WHERE event_id=? AND deadline_at IS NULL AND status IN ('received','under_review')").run(appealDeadlineAt,id);
        if(appealDeadlineAt){
          db.prepare("INSERT INTO participant_appeal_case_history(history_id,appeal_id,previous_status,next_status,actor_type,actor_reference,reason,created_at) SELECT 'aph_'||lower(hex(randomblob(16))),appeal_id,status,status,'system','dwbot:event-closeout','Appeal deadline assigned from the recorded event closeout.',? FROM participant_appeal_cases WHERE event_id=? AND deadline_at=? AND status IN ('received','under_review')").run(occurredAt,id,appealDeadlineAt);
        }
      }
      if(nextStatus==='active'&&before.status==='closed'){closedAt=null;appealDeadlineAt=null;archivedAt=null;}
      if(nextStatus==='archived'){
        if(before.appeal_deadline_at&&Date.parse(occurredAt)<Date.parse(before.appeal_deadline_at))throw new Error('The configured appeal window is still open.');
        const openCases=db.prepare("SELECT COUNT(*) AS count FROM participant_appeal_cases WHERE event_id=? AND status IN ('received','under_review')").get(id).count;
        if(openCases>0)throw new Error('Resolve all open appeal cases before archiving the event.');
        const unimplemented=db.prepare(`SELECT COUNT(*) AS count FROM participant_appeal_cases a WHERE a.event_id=? AND a.status='upheld' AND NOT EXISTS (
          SELECT 1 FROM participant_appeal_case_history h WHERE h.appeal_id=a.appeal_id AND h.previous_status='upheld' AND h.next_status='upheld' AND h.actor_type='administrator'
          AND json_extract(CASE WHEN json_valid(h.reason) THEN h.reason ELSE '{}' END,'$.kind')='appeal_implementation_v1'
          AND (json_extract(h.reason,'$.outcome')='non_score' OR EXISTS (
            SELECT 1 FROM score_results s JOIN reconciled_records r ON r.record_id=s.record_id JOIN human_corrections c ON c.record_id=r.record_id
            WHERE s.score_result_id=json_extract(h.reason,'$.scoreResultId') AND c.correction_id=json_extract(h.reason,'$.correctionId')
            AND s.event_id=a.event_id AND s.submission_id=a.submission_id AND r.submission_id=a.submission_id
            AND c.actor_role='administrator' AND c.corrected_at>=a.decided_at AND s.calculated_at>=c.corrected_at AND s.calculated_at>=r.selected_at
            AND NOT EXISTS(SELECT 1 FROM human_corrections later WHERE later.record_id=r.record_id AND later.corrected_at>s.calculated_at)
            AND NOT EXISTS(SELECT 1 FROM reconciled_records later WHERE later.submission_id=a.submission_id AND later.selected_at>s.calculated_at)
          )))`).get(id).count;
        if(unimplemented>0)throw new Error('Record and verify implementation of every upheld appeal before archiving the event.');
        const published=readerPublication ? readerPublication(id) : db.prepare("SELECT 1 AS found FROM discord_publications WHERE event_id=? AND purpose='participant_hub' AND visibility='public' AND enabled=1 AND status='published' AND published_version=source_version AND last_published_at IS NOT NULL LIMIT 1").get(id);
        if(readerPublication && published && (published.last_published_at<before.closed_at||published.last_published_at>occurredAt))throw new Error('Refresh the closed participant hub before archiving.');
        if(!published && !simulationMode)throw new Error('Publish the current closed participant hub before archiving the event.');
        archivedAt=occurredAt;
        archiveChampionship(db,id,occurredAt,eventGames);
      }
      db.prepare('UPDATE events SET status=?,closed_at=?,appeal_deadline_at=?,archived_at=?,updated_at=? WHERE event_id=?')
        .run(nextStatus,closedAt,appealDeadlineAt,archivedAt,occurredAt,id);
      adminAudit.insertInTransaction({actor,action:'event.status.transition',targetType:'event',targetId:id,occurredAt,
        before:{status:before.status,closedAt:before.closed_at||null,appealDeadlineAt:before.appeal_deadline_at||null,archivedAt:before.archived_at||null},
        after:{status:nextStatus,closedAt,appealDeadlineAt,archivedAt,reason:reason.trim()}});
      db.exec('COMMIT');return Object.freeze({event:mapEvent(eventById.get(id))});
    }catch(error){db.exec('ROLLBACK');throw error;}
  }

  return Object.freeze({
    createEventWithAudit, findParticipantByDiscordUserId, createParticipant,
    findActiveEventParticipant, findParticipantForEnrollment, eventExists, hasActiveEvent,
    findActiveEventByCode, findActiveRosterMemberByParticipantId, findAppealEventByParticipant,
    findParticipantEventByCode, listParticipantEventsByDiscordUserId,
    enrollReader, enrollParticipantWithAudit, createAndEnrollDiscordParticipantWithAudit, recordRosterAction, setParticipationLimits, listEvents, getEventDetails, transitionStatus,
  });
}
