import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeFileAtomically } from '../persistence/atomic-file.js';

const SAFE_EXPORT_ERROR_CODES = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR']);

function cleanText(value) { return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : ''; }
function csvCell(value) {
  let text = cleanText(value);
  if (/^[\s]*[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
function makeCsv(event, participants, exportedAt) {
  const rows = [
    ['event_code', 'event_name', 'exported_at', 'display_name', 'roster_assignment', 'team_assignment', 'event_role', 'joined_at'],
    ...participants.map((item) => [event.eventCode, event.name, exportedAt, item.displayName, item.rosterAssignment,
      item.teamAssignment, item.eventRole, item.joinedAt]),
  ];
  return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
function safeEventCode(value) {
  if (typeof value !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(value)) throw new Error('Event code cannot be used in an export filename.');
  return value;
}
function resolveDefaultDestinations({ env = process.env, home = os.homedir() } = {}) {
  const profile = env.USERPROFILE && path.isAbsolute(env.USERPROFILE) ? env.USERPROFILE : home;
  const localAppData = env.LOCALAPPDATA && path.isAbsolute(env.LOCALAPPDATA)
    ? env.LOCALAPPDATA : path.join(profile, 'AppData', 'Local');
  return [
    { kind: 'Desktop', directory: path.join(profile, 'Desktop') },
    { kind: 'Documents', directory: path.join(profile, 'Documents') },
    { kind: 'LocalAppData', directory: path.join(localAppData, 'DWBOT3', 'Exports') },
  ];
}

export function createParticipantRosterExportService({ getEvent, directoryCandidates = resolveDefaultDestinations,
  writeAtomic = writeFileAtomically, clock = () => new Date() } = {}) {
  if (typeof getEvent !== 'function' || typeof directoryCandidates !== 'function' || typeof writeAtomic !== 'function' || typeof clock !== 'function') {
    throw new TypeError('Roster export requires an authorized event reader, export paths, atomic writer, and clock.');
  }
  async function exportRoster({ eventId, format, actor } = {}) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim()) throw new Error('Administrator access is required to export a participant roster.');
    if (typeof eventId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(eventId) || !['csv', 'json'].includes(format)) throw new Error('Roster export request is invalid.');
    const now = clock();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error('Roster export clock is invalid.');
    const details = await getEvent(eventId, actor);
    const event = details?.event;
    const participants = details?.participants;
    if (!event || !Array.isArray(participants) || participants.length > 10000) throw new Error('Event roster is unavailable or exceeds the export limit.');
    const eventCode = safeEventCode(event.eventCode);
    const exportedAt = now.toISOString();
    const body = format === 'json'
      ? JSON.stringify({ schemaVersion: 1, event: { eventCode, name: cleanText(event.name) }, exportedAt,
        participants: participants.map((participant) => ({
          displayName: cleanText(participant.displayName), rosterAssignment: cleanText(participant.rosterAssignment),
          teamAssignment: cleanText(participant.teamAssignment), eventRole: cleanText(participant.eventRole), joinedAt: cleanText(participant.joinedAt),
        })) }, null, 2) + '\n'
      : makeCsv(event, participants, exportedAt);
    const bytes = Buffer.from(body, 'utf8');
    if (bytes.length > 5 * 1024 * 1024) throw new Error('Roster export exceeds the 5 MiB safety limit.');
    const stamp = exportedAt.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const fileName = `DWBOT-Participants-${eventCode}-${stamp}-${randomUUID().slice(0, 8)}.${format}`;
    const destinations = directoryCandidates();
    if (!Array.isArray(destinations) || destinations.length !== 3 || destinations.some((item) =>
      !item || !['Desktop', 'Documents', 'LocalAppData'].includes(item.kind) || typeof item.directory !== 'string' || !path.isAbsolute(item.directory))) {
      throw new Error('Participant export destinations are invalid.');
    }
    let lastError = null;
    for (const destination of destinations) {
      try {
        await writeAtomic(path.join(destination.directory, fileName), bytes, { mode: 0o600, replace: false });
        return Object.freeze({ fileName, destination: destination.kind, byteLength: bytes.length });
      } catch (error) {
        if (!SAFE_EXPORT_ERROR_CODES.has(error?.code)) throw error;
        lastError = error;
      }
    }
    const error = new Error('The roster could not be saved to Desktop, Documents, or the local DWBOT export folder.');
    error.code = 'participant_roster_export_failed';
    error.cause = lastError;
    throw error;
  }
  return Object.freeze({ exportRoster });
}
