import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { assertIndependentDataPath } from '../persistence/local-data-path.js';
import { PARTICIPANT_DIAGNOSTICS_LOG_FILES, sanitizeParticipantDiagnosticEvents } from '../participant-viewer/diagnostics-log.js';

const MAX_TAIL_BYTES = 128 * 1024;
const OWNER_LOG_FILES = Object.freeze([
  'startup.log.2', 'startup.log.1', 'startup.log',
  'startup-errors.log.2', 'startup-errors.log.1', 'startup-errors.log',
]);
const SESSION_EVENTS = new Set(['SESSION_START', 'SESSION_READY', 'SESSION_CLEAN_EXIT']);
const DISCORD_EVENTS = new Set([
  'connected', 'gateway_closed', 'gateway_error', 'gateway_unavailable',
  'gateway_checkpoint_failed', 'gateway_checkpoint_clear_failed',
  'gateway_outage_persistence_failed', 'gateway_outage_clock_failed',
  'participant_command_failed', 'participant_command_fallback_reply_failed',
  'participant_viewer_code_unavailable_reply_failed', 'interaction_dispatch_failed',
  'participant_score_metric_labels_failed', 'participant_my_events_failed',
  'discord_rest_response', 'discord_rest_rate_limit_low', 'discord_rest_transport_failed',
  'discord_rest_invalid_response', 'replay_catchup_completed', 'replay_catchup_failed',
]);
const ERROR_EVENTS = new Set([
  'gateway_error', 'gateway_unavailable', 'interaction_dispatch_failed',
  'discord_rest_transport_failed', 'discord_rest_invalid_response',
  'page_error', 'unhandled_rejection',
]);
const TRACE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

async function readTailLines(directory, fileName, maxFileBytes) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) return [];
  assertIndependentDataPath(directory);
  const filePath = path.join(directory, fileName);
  let info;
  try { info = await lstat(filePath); }
  catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > maxFileBytes) return [];
  const handle = await open(filePath, 'r');
  try {
    const length = Math.min(info.size, MAX_TAIL_BYTES);
    if (length === 0) return [];
    const offset = info.size - length;
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    const firstCompleteLine = offset === 0 ? 0 : text.indexOf('\n') + 1;
    return (offset > 0 && firstCompleteLine === 0 ? '' : text.slice(firstCompleteLine)).split('\n').slice(-200);
  } finally { await handle.close(); }
}

function ownerEvent(line, now) {
  let value;
  try { value = JSON.parse(line); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const session = SESSION_EVENTS.has(value.event) && value.component === undefined;
  const discord = DISCORD_EVENTS.has(value.event) && value.component === 'discord-participant-gateway';
  if (!session && !discord) return null;
  if (typeof value.timestamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value.timestamp)) return null;
  const timestamp = Date.parse(value.timestamp);
  if (!Number.isFinite(timestamp) || timestamp > now + 60_000 || now - timestamp > 7 * 24 * 60 * 60 * 1000) return null;
  const level = ERROR_EVENTS.has(value.event) || value.event === 'discord_rest_response' && value.status >= 500 ? 'error' :
    /failed|closed|rate_limit_low/.test(value.event) || value.event === 'discord_rest_response' && value.status >= 400 ? 'warn' : 'info';
  return { timestamp: new Date(timestamp).toISOString(), level, event: value.event,
    traceId: TRACE_ID.test(value.trace_id ?? value.traceId ?? '') ? (value.trace_id ?? value.traceId) : null };
}

/** Return only fixed event names and derived severity, never raw diagnostic text. */
export async function readRecentLogEvents({ ownerDirectory, readerDirectory, limit = 50, now = Date.now(), query = '' } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || !Number.isFinite(now)) throw new TypeError('Recent log limit is invalid.');
  const events = [];
  for (const fileName of OWNER_LOG_FILES) {
    for (const line of await readTailLines(ownerDirectory, fileName, 5 * 1024 * 1024)) {
      const item = ownerEvent(line, now);
      if (item) events.push(item);
    }
  }
  for (const fileName of PARTICIPANT_DIAGNOSTICS_LOG_FILES) {
    const lines = await readTailLines(readerDirectory, fileName, 2 * 1024 * 1024);
    for (const item of sanitizeParticipantDiagnosticEvents(lines, { limit: 200, now })) {
      events.push({ timestamp: item.timestamp,
        level: ERROR_EVENTS.has(item.event) ? 'error' : /failed|offline/.test(item.event) ? 'warn' : 'info',
        event: item.event, traceId: item.trace_id || null });
    }
  }
  events.sort((left, right) => right.timestamp.localeCompare(left.timestamp));
  const needle = query.trim().toLowerCase();
  const matches = needle ? events.filter(item => Object.values(item).some(value =>
    typeof value === 'string' && value.toLowerCase().includes(needle))) : events;
  return Object.freeze({ items: Object.freeze(matches.slice(0, limit).map((item) => Object.freeze(item))) });
}
