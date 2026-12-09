import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createParticipantRosterExportService } from '../src/application/participant-roster-export.js';

const eventDetails = {
  event: { eventId: 'event-1', eventCode: 'PILOT_1', name: 'Example event' },
  participants: [{ participantId: 'private-id', discordUserId: '123456789012345678', displayName: '=HYPERLINK("bad")',
    rosterAssignment: 'Captain', teamAssignment: 'Blue', eventRole: 'captain', joinedAt: '2026-12-01T12:00:00.000Z' }],
};
const actor = { identity: 'synthetic-admin', role: 'administrator' };
const profile = path.join(os.tmpdir(), 'synthetic-profile');
const candidates = [
  { kind: 'Desktop', directory: path.join(profile, 'Desktop') },
  { kind: 'Documents', directory: path.join(profile, 'Documents') },
  { kind: 'LocalAppData', directory: path.join(profile, 'AppData', 'Local', 'DWBOT3', 'Exports') },
];

test('participant roster CSV export falls back from protected folders and neutralizes spreadsheet formulas', async () => {
  const attempted = [];
  let saved;
  const unicodeName = '山田太郎 — Олена';
  const service = createParticipantRosterExportService({ getEvent: async () => ({ ...eventDetails,
    participants: [...eventDetails.participants, { ...eventDetails.participants[0], displayName: unicodeName }],
  }), directoryCandidates: () => candidates,
    clock: () => new Date('2026-12-01T12:34:56.000Z'),
    writeAtomic: async (filePath, bytes, options) => {
      attempted.push(filePath);
      assert.deepEqual(options, { mode: 0o600, replace: false });
      if (attempted.length < 3) throw Object.assign(new Error('blocked'), { code: 'EPERM' });
      saved = { filePath, bytes: Buffer.from(bytes) };
    } });
  const result = await service.exportRoster({ eventId: 'event-1', format: 'csv', actor });
  assert.equal(result.destination, 'LocalAppData');
  assert.equal(attempted.length, 3);
  assert.equal(saved.filePath, path.join(candidates[2].directory, result.fileName));
  assert.equal(saved.bytes.subarray(0, 3).toString('hex'), 'efbbbf');
  const csv = saved.bytes.subarray(3).toString('utf8');
  assert.ok(csv.includes(unicodeName));
  assert.match(csv, /"'=HYPERLINK\(""bad""\)"/);
  assert.doesNotMatch(csv, /private-id|123456789012345678/);
});

test('participant roster JSON export contains only display fields and uses no fallback unless needed', async () => {
  let saved;
  const service = createParticipantRosterExportService({ getEvent: async () => eventDetails, directoryCandidates: () => candidates,
    clock: () => new Date('2026-12-01T12:34:56.000Z'),
    writeAtomic: async (filePath, bytes) => { saved = { filePath, body: JSON.parse(Buffer.from(bytes).toString('utf8')) }; } });
  const result = await service.exportRoster({ eventId: 'event-1', format: 'json', actor });
  assert.equal(result.destination, 'Desktop');
  assert.equal(saved.body.event.eventCode, 'PILOT_1');
  assert.equal(saved.body.participants[0].displayName, '=HYPERLINK("bad")');
  assert.equal('participantId' in saved.body.participants[0], false);
  assert.equal('discordUserId' in saved.body.participants[0], false);
});

test('roster export validates role, format, event ID, and export directories before writing', async () => {
  let reads = 0;
  let writes = 0;
  const service = createParticipantRosterExportService({ getEvent: async () => { reads += 1; return eventDetails; },
    directoryCandidates: () => candidates, writeAtomic: async () => { writes += 1; } });
  await assert.rejects(service.exportRoster({ eventId: 'event-1', format: 'csv', actor: { identity: 'player', role: 'participant' } }), /Administrator access/);
  await assert.rejects(service.exportRoster({ eventId: '..\\escape', format: 'csv', actor }), /invalid/);
  await assert.rejects(service.exportRoster({ eventId: 'event-1', format: 'xml', actor }), /invalid/);
  assert.equal(reads, 0);
  assert.equal(writes, 0);
});
