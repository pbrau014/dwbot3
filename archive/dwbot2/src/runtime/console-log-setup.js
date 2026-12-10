import path from 'node:path';
import { createTraceId, getCurrentTraceId } from '../context/trace-context.js';
import { createRotatingLogWriter } from './rotating-log-writer.js';

const NO_FILE_LOGGING = Object.freeze({ enabled: false, close: async () => {} });
const consoleEvents = [
  ['DWBOT local server started on loopback', 'owner_listening'],
  ['Sent the local DWBOT interface launch request', 'owner_browser_opened'],
  ['The local DWBOT server is running, but no browser', 'owner_browser_unavailable'],
  ['DWBOT is running, but Windows could not open', 'owner_browser_unavailable'],
  ['DWBOT is already running.', 'owner_activation_requested'],
  ['DWBOT checked the local database after an interrupted session', 'database_recovery_verified'],
  ['Background publication failed unexpectedly.', 'publication_worker_failed'],
  ['DWBOT could not update the active-session sleep guard.', 'sleep_guard_failed'],
  ['DWBOT could not shut down every service cleanly.', 'shutdown_failed'],
];

function reportSafely(reportFallback, message) {
  try { reportFallback(message); } catch {}
}

function diagnosticWrite(stream, severity) {
  return (chunk, encoding, callback) => {
    const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    let source;
    try { source = JSON.parse(text); } catch { source = null; }
    const record = { timestamp: new Date().toISOString(), severity, event: 'runtime_console',
      trace_id: getCurrentTraceId() || createTraceId() };
    if (!source) record.event = consoleEvents.find(([prefix]) => text.startsWith(prefix))?.[1] || record.event;
    // Only the owner lifecycle and gateway emit structured console events.
    // Free-form output may contain multiline credentials or subprocess data.
    if (['SESSION_START', 'SESSION_READY', 'SESSION_CLEAN_EXIT'].includes(source?.event) ||
        (source?.component === 'discord-participant-gateway' && /^[a-z][a-z0-9_]{0,63}$/.test(source.event))) {
      record.event = source.event;
      record.severity = /error|failed|unavailable/.test(source.event) || source.status >= 500 ? 'error' :
        /closed|rate_limit_low/.test(source.event) || source.status >= 400 ? 'warn' : 'info';
      if (source.component === 'discord-participant-gateway') record.component = source.component;
      for (const key of ['pid', 'port', 'status', 'latencyMs', 'retryCount', 'rateLimitRemaining', 'retryAfterMs', 'closeCode']) {
        if (Number.isSafeInteger(source[key])) record[key] = source[key];
      }
      for (const key of ['applicationVersion', 'schemaVersion', 'osRelease', 'runtimeVersion']) {
        if (typeof source[key] === 'string' && /^v?\d+(?:[.-]\d+){0,5}$/.test(source[key])) record[key] = source[key];
      }
      if (typeof source.wasClean === 'boolean') record.wasClean = source.wasClean;
      if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(source.traceId || '')) record.trace_id = source.traceId;
    }
    return stream.write(JSON.stringify(record) + '\n', typeof encoding === 'function' ? encoding : callback);
  };
}

export async function setupRotatingConsoleLogs({
  directory,
  output = process,
  structured = false,
  createWriter = createRotatingLogWriter,
  reportFallback = (message) => process.stderr.write(message),
} = {}) {
  if (directory === undefined || directory === null || directory === '') return NO_FILE_LOGGING;
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) {
    reportSafely(reportFallback, 'DWBOT log folder setting must be an absolute path; continuing without file logging.\n');
    return NO_FILE_LOGGING;
  }

  const originalStdoutWrite = output.stdout.write;
  const originalStderrWrite = output.stderr.write;
  const writers = [];
  let stdoutRedirected = false;
  try {
    const stdout = await createWriter({ directory, fileName: 'startup.log' });
    writers.push(stdout);
    const stderr = await createWriter({ directory, fileName: 'startup-errors.log' });
    writers.push(stderr);

    stdout.stream.on('error', () => reportSafely(reportFallback, 'DWBOT could not write its bounded startup log.\n'));
    stderr.stream.on('error', () => reportSafely(reportFallback, 'DWBOT could not write its bounded error log.\n'));
    output.stdout.write = structured ? diagnosticWrite(stdout.stream, 'info') : (...args) => stdout.stream.write(...args);
    stdoutRedirected = true;
    output.stderr.write = structured ? diagnosticWrite(stderr.stream, 'error') : (...args) => stderr.stream.write(...args);

    let closed = false;
    return Object.freeze({
      enabled: true,
      async close() {
        if (closed) return;
        closed = true;
        await Promise.all(writers.map((writer) => writer.close().catch(() => {})));
        output.stdout.write = originalStdoutWrite;
        output.stderr.write = originalStderrWrite;
      },
    });
  } catch {
    if (stdoutRedirected) output.stdout.write = originalStdoutWrite;
    output.stderr.write = originalStderrWrite;
    await Promise.all(writers.map((writer) => writer.close().catch(() => {})));
    reportSafely(reportFallback, 'DWBOT could not initialize bounded startup logs; continuing without file logging.\n');
    return NO_FILE_LOGGING;
  }
}
