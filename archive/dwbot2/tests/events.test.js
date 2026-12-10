import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createEventService } from '../src/application/events.js';

async function withDatabase(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-events-'));
  const opened = openDatabase({ dataDir });
  try { await fn(opened); }
  finally { opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

function serviceFor(opened, authorizeAdmin = () => true, authorizeDiscordIdentity = () => true) {
  return createEventService({
    opened,
    authorizeAdmin,
    authorizeDiscordIdentity,
    authorizeRead: () => true,
    now: () => '2026-11-08T12:00:00.000Z',
  });
}

test('creates draft events, links verified Discord participants, and enrolls a roster member', async () => {
  await withDatabase(async (opened) => {
    const service = serviceFor(opened);
    const event = await service.createEvent({
      eventCode: 'PILOT_01',
      name: 'Synthetic Pilot',
      format: 'mock_pilot',
      timezone: 'UTC',
      startsAt: '2026-12-01T18:00:00.000Z',
      endsAt: '2026-12-01T22:00:00.000Z',
      rulesVersion: 'draft-rules',
      actor: { identity: 'local-admin', role: 'administrator' },
    });
    assert.equal(event.status, 'draft');
    assert.equal(event.scoringRuleSetId, null);
    const participant = await service.linkDiscordParticipant({
      discordUserId: 'synthetic-discord-id',
      displayName: 'Synthetic Pilot',
      actor: { type: 'discord', identity: 'synthetic-discord-id' },
    });
    const membership = await service.enrollParticipant({
      eventId: event.eventId,
      participantId: participant.participantId,
      rosterAssignment: 'Blue Team',
      teamAssignment: 'Blue',
      eventRole: 'participant',
      actor: { identity: 'local-admin', role: 'administrator' },
    });
    assert.equal(membership.eventRole, 'participant');
    assert.equal(membership.rosterAssignment, 'Blue Team');
    const details = await service.getEvent(event.eventId, { identity: 'local-admin' });
    assert.equal(details.event.eventCode, 'PILOT_01');
    assert.equal(details.participants.length, 1);
    assert.equal(details.participants[0].displayName, 'Synthetic Pilot');
    assert.equal('discordUserId' in details.participants[0], false);
    assert.equal(opened.db.prepare('SELECT status FROM events WHERE event_id = ?').get(event.eventId).status, 'draft');
  });
});

test('event service exposes only whether at least one event is active for runtime lifecycle checks', async () => {
  await withDatabase(async (opened) => {
    const service = serviceFor(opened);
    assert.equal(service.hasActiveEvent(), false);
    const event = await service.createEvent({ eventCode: 'SLEEP_GUARD', name: 'Sleep Guard', format: 'pilot',
      timezone: 'UTC', rulesVersion: 'draft', actor: { identity: 'local-admin', role: 'administrator' } });
    assert.equal(service.hasActiveEvent(), false);
    opened.db.prepare("UPDATE events SET status='active' WHERE event_id=?").run(event.eventId);
    assert.equal(service.hasActiveEvent(), true);
    opened.db.prepare("UPDATE events SET status='closed' WHERE event_id=?").run(event.eventId);
    assert.equal(service.hasActiveEvent(), false);
  });
});

test('participant Discord event reads include scheduled through archived events but never drafts or other rosters', async () => {
  await withDatabase(async (opened) => {
    const service = serviceFor(opened);
    const discordUserId = '12345678901234567';
    const participant = await service.linkDiscordParticipant({ discordUserId, displayName: 'Synthetic Pilot',
      actor: { type: 'discord', identity: discordUserId } });
    const statuses = ['draft', 'scheduled', 'active', 'paused', 'closed', 'archived'];
    const events = [];
    for (let index = 0; index < statuses.length; index += 1) {
      const event = await service.createEvent({ eventCode: `EV${index}`, name: `Event ${index}`, format: 'pilot', timezone: 'UTC',
        rulesVersion: 'synthetic-rules', startsAt: `2026-12-0${index + 1}T18:00:00.000Z`, endsAt: null,
        actor: { identity: 'local-admin', role: 'administrator' } });
      events.push(event);
      await service.enrollParticipant({ eventId: event.eventId, participantId: participant.participantId, eventRole: 'participant',
        actor: { identity: 'local-admin', role: 'administrator' } });
      opened.db.prepare('UPDATE events SET status=? WHERE event_id=?').run(statuses[index], event.eventId);
    }
    const visible = opened.repositories.events.listParticipantEventsByDiscordUserId({ discordUserId, limit: 10 });
    assert.deepEqual(visible.map(({ eventCode, status }) => [eventCode, status]), [
      ['EV2', 'active'], ['EV1', 'scheduled'], ['EV3', 'paused'], ['EV4', 'closed'], ['EV5', 'archived'],
    ]);
    assert.equal(opened.repositories.events.findParticipantEventByCode({ discordUserId, eventCode: 'EV4' }).status, 'closed');
    assert.equal(opened.repositories.events.findParticipantEventByCode({ discordUserId: '22345678901234567', eventCode: 'EV4' }), null);
    assert.equal(opened.repositories.events.findParticipantEventByCode({ discordUserId, eventCode: 'EV0' }), null);
    assert.throws(() => opened.repositories.events.listParticipantEventsByDiscordUserId({ discordUserId, limit: 11 }), /invalid/i);
  });
});

test('event mutations fail closed when admin or Discord identity verification denies them', async () => {
  await withDatabase(async (opened) => {
    const denied = serviceFor(opened, () => false, () => false);
    await assert.rejects(denied.createEvent({
      eventCode: 'DENIED', name: 'Denied', format: 'pilot', timezone: 'UTC',
      rulesVersion: 'draft', actor: { identity: 'untrusted' },
    }), /administrator authorization/i);
    await assert.rejects(denied.linkDiscordParticipant({
      discordUserId: 'synthetic-discord-id',
      displayName: 'Synthetic Pilot',
      actor: { type: 'discord', identity: 'synthetic-discord-id' },
    }), /Discord identity/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM events').get().count, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM participants').get().count, 0);
  });
});

test('validates event codes, UTC times, timezone, and event roster uniqueness', async () => {
  await withDatabase(async (opened) => {
    const service = serviceFor(opened);
    const input = {
      eventCode: 'BAD CODE', name: 'Synthetic', format: 'pilot', timezone: 'UTC',
      rulesVersion: 'draft', actor: { identity: 'local-admin' },
    };
    await assert.rejects(service.createEvent(input), /event code/i);
    await assert.rejects(service.createEvent({ ...input, eventCode: 'PILOT', timezone: 'Not/AZone' }), /timezone/i);
    await assert.rejects(service.createEvent({ ...input, eventCode: 'PILOT', timezone: 'UTC', startsAt: '2026-12-01' }), /UTC timestamp/i);
    const event = await service.createEvent({ ...input, eventCode: 'PILOT', timezone: 'UTC' });
    const participant = await service.linkDiscordParticipant({
      discordUserId: 'synthetic-discord-id', displayName: 'Synthetic Pilot',
      actor: { type: 'discord', identity: 'synthetic-discord-id' },
    });
    await service.enrollParticipant({
      eventId: event.eventId, participantId: participant.participantId, eventRole: 'participant',
      actor: { identity: 'local-admin' },
    });
    await assert.rejects(service.enrollParticipant({
      eventId: event.eventId, participantId: participant.participantId, eventRole: 'participant',
      actor: { identity: 'local-admin' },
    }), /already belongs|UNIQUE/i);
  });
});

test('administrator can atomically link a Discord identity and enroll the participant without exposing the Discord ID', async () => {
  await withDatabase(async (opened) => {
    const service = serviceFor(opened);
    const event = await service.createEvent({
      eventCode: 'REMOTE_VIEW', name: 'Remote View Event', format: 'pilot', timezone: 'UTC',
      rulesVersion: 'draft', actor: { identity: 'local-admin', role: 'administrator' },
    });
    const result = await service.createAndEnrollDiscordParticipant({
      eventId: event.eventId, discordUserId: '123456789012345678', displayName: 'Synthetic Captain',
      rosterAssignment: 'Blue Roster', teamAssignment: 'Blue', eventRole: 'participant',
      reason: 'Approved registration list', actor: { identity: 'local-admin', role: 'administrator' },
    });
    assert.equal(result.displayName, 'Synthetic Captain');
    assert.equal(result.eventRole, 'participant');
    assert.equal(result.reusedIdentity, false);
    assert.equal(JSON.stringify(result).includes('123456789012345678'), false);
    const membership = (await service.getEvent(event.eventId, { identity: 'local-admin' })).participants[0];
    assert.equal(membership.displayName, 'Synthetic Captain');
    const audit = opened.db.prepare("SELECT action, redacted_after_json FROM admin_audit_events WHERE action='event.roster.link_discord'").get();
    assert.equal(audit.action, 'event.roster.link_discord');
    assert.equal(audit.redacted_after_json.includes('123456789012345678'), false);
    assert.match(audit.redacted_after_json, /Approved registration list/);
  });
});

test('administrator Discord participant linking validates IDs, roles, reasons, and duplicate enrollments', async () => {
  await withDatabase(async (opened) => {
    const service = serviceFor(opened);
    const event = await service.createEvent({
      eventCode: 'REMOTE_VALIDATION', name: 'Validation Event', format: 'pilot', timezone: 'UTC',
      rulesVersion: 'draft', actor: { identity: 'local-admin', role: 'administrator' },
    });
    const input = {
      eventId: event.eventId, discordUserId: '123456789012345678', displayName: 'Synthetic Player',
      eventRole: 'participant', reason: 'Registration verified', actor: { identity: 'local-admin', role: 'administrator' },
    };
    await assert.rejects(service.createAndEnrollDiscordParticipant({ ...input, discordUserId: 'not-a-snowflake' }), /Discord user ID/i);
    await assert.rejects(service.createAndEnrollDiscordParticipant({ ...input, eventRole: 'administrator' }), /participant or captain/i);
    await assert.rejects(service.createAndEnrollDiscordParticipant({ ...input, reason: ' ' }), /reason/i);
    const created = await service.createAndEnrollDiscordParticipant(input);
    await assert.rejects(service.createAndEnrollDiscordParticipant(input), /already belongs/i);
    const secondEvent = await service.createEvent({
      eventCode: 'REMOTE_VALIDATION_2', name: 'Second Event', format: 'pilot', timezone: 'UTC',
      rulesVersion: 'draft', actor: { identity: 'local-admin', role: 'administrator' },
    });
    const reused = await service.createAndEnrollDiscordParticipant({ ...input, eventId: secondEvent.eventId, displayName: 'Different Display Name' });
    assert.equal(created.reusedIdentity, false);
    assert.equal(reused.reusedIdentity, true);
    assert.equal(reused.displayName, 'Synthetic Player');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM participants').get().count, 1);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM event_participants').get().count, 2);
  });
});

test('Discord roster linking rolls back both participant and enrollment when its audit write fails', async () => {
  await withDatabase(async (opened) => {
    const service = serviceFor(opened);
    const event = await service.createEvent({
      eventCode: 'REMOTE_AUDIT_ROLLBACK', name: 'Audit Rollback Event', format: 'pilot', timezone: 'UTC',
      rulesVersion: 'draft', actor: { identity: 'local-admin', role: 'administrator' },
    });
    opened.db.exec("CREATE TRIGGER reject_remote_roster_audit BEFORE INSERT ON admin_audit_events WHEN NEW.action='event.roster.link_discord' BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END;");
    await assert.rejects(service.createAndEnrollDiscordParticipant({
      eventId: event.eventId, discordUserId: '123456789012345678', displayName: 'Synthetic Player',
      eventRole: 'participant', reason: 'Synthetic registration', actor: { identity: 'local-admin', role: 'administrator' },
    }), /synthetic audit failure/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM participants').get().count, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM event_participants').get().count, 0);
  });
});
