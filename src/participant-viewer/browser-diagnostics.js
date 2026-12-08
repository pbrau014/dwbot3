const STORAGE_KEY = 'dwbot-participant-diagnostics-v1';
const MAX_PENDING_EVENTS = 64;
const MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const EVENT_TYPES = new Set([
  'viewer_opened', 'page_error', 'unhandled_rejection', 'offline', 'online', 'tab_resumed',
  'gateway_connect_started', 'gateway_connect_succeeded', 'gateway_connect_failed',
  'snapshot_refresh_started', 'snapshot_refresh_succeeded', 'snapshot_refresh_failed', 'snapshot_cache_write_failed',
  'signed_update_import_started', 'signed_update_import_succeeded', 'signed_update_import_failed', 'evidence_saved_local',
  'evidence_outbox_queued', 'evidence_retry_started', 'evidence_retry_succeeded', 'evidence_retry_failed', 'evidence_cleared',
  'disk_evidence_recovery_failed', 'reader_request_failed', 'reader_snapshot_received', 'reader_recovery_completed',
]);
const ERROR_NAMES = new Set([
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError',
  'AbortError', 'NetworkError', 'SecurityError', 'QuotaExceededError', 'NotFoundError',
]);

function safeStorage(storage) {
  if (storage !== undefined) return storage;
  try { return globalThis.localStorage; } catch { return null; }
}

function normalizeEvent(value, now) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !EVENT_TYPES.has(value.type)) return null;
  const parsed = Date.parse(value.occurredAt);
  const timestamp = Number.isFinite(parsed) ? parsed : now();
  if (timestamp > now() + 60_000 || now() - timestamp > MAX_EVENT_AGE_MS) return null;
  const event = { type: value.type, occurredAt: new Date(timestamp).toISOString() };
  if (typeof value.trace_id === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value.trace_id)) event.trace_id = value.trace_id;
  if ((event.type === 'page_error' || event.type === 'unhandled_rejection') && ERROR_NAMES.has(value.errorName)) {
    event.errorName = value.errorName;
  }
  return Object.freeze(event);
}

function readPending(storage, now) {
  if (!storage) return [];
  let raw;
  try { raw = storage.getItem(STORAGE_KEY); } catch { return []; }
  if (typeof raw !== 'string' || raw.length > 64 * 1024) return [];
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(-MAX_PENDING_EVENTS).map((event) => normalizeEvent(event, now)).filter(Boolean);
}

export function createParticipantBrowserDiagnostics({
  storage: providedStorage,
  fetchImpl = globalThis.fetch,
  navigatorObject = globalThis.navigator,
  launchToken = '',
  clock = () => Date.now(),
  endpoint = '/api/diagnostics',
} = {}) {
  const storage = safeStorage(providedStorage);
  if (typeof fetchImpl !== 'function' || typeof clock !== 'function' || typeof endpoint !== 'string' || !endpoint.startsWith('/api/')) {
    throw new TypeError('Participant browser diagnostics configuration is invalid.');
  }
  const now = () => {
    const value = clock();
    return value instanceof Date ? value.getTime() : value;
  };
  let pending = readPending(storage, now);
  let flushing = null;

  function persist() {
    if (!storage) return false;
    try { storage.setItem(STORAGE_KEY, JSON.stringify(pending)); return true; }
    catch { return false; }
  }

  function record(type, details = {}) {
    let occurredAt;
    try { occurredAt = new Date(now()).toISOString(); } catch { return false; }
    const event = normalizeEvent({ type, occurredAt, errorName: details.errorName, trace_id: details.trace_id }, now);
    if (!event) return false;
    pending = [...pending, event].slice(-MAX_PENDING_EVENTS);
    persist();
    if (navigatorObject?.onLine !== false) void flush();
    return true;
  }

  function flush() {
    if (flushing) return flushing;
    if (!launchToken || navigatorObject?.onLine === false || pending.length === 0) return Promise.resolve(false);
    pending = pending.filter(event => now() - Date.parse(event.occurredAt) <= MAX_EVENT_AGE_MS);
    persist();
    if (!pending.length) return Promise.resolve(false);
    const batch = pending.slice(0, 16);
    flushing = (async () => {
      try {
        const response = await fetchImpl(endpoint, {
          method: 'POST', cache: 'no-store', keepalive: true,
          headers: { 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken },
          body: JSON.stringify({ events: batch }),
        });
        if (!response.ok) return false;
        pending = pending.filter(event => !batch.includes(event));
        persist();
        return true;
      } catch { return false; }
    })().then(sent => {
      flushing = null;
      if (sent && pending.length) queueMicrotask(() => void flush());
      return sent;
    });
    return flushing;
  }

  return Object.freeze({ record, flush, getPendingCount: () => pending.length });
}

export function installParticipantBrowserDiagnostics({
  windowObject = globalThis.window,
  navigatorObject = globalThis.navigator,
  storage: providedStorage,
  fetchImpl = globalThis.fetch,
  launchToken = '',
} = {}) {
  if (!windowObject?.addEventListener) return Object.freeze({ record: () => false, flush: async () => false, close() {} });
  const storage = safeStorage(providedStorage);
  const diagnostics = createParticipantBrowserDiagnostics({ storage, fetchImpl, navigatorObject, launchToken });
  const onError = (event) => diagnostics.record('page_error', { errorName: event?.error?.name });
  const onRejection = (event) => diagnostics.record('unhandled_rejection', { errorName: event?.reason?.name });
  const onOffline = () => diagnostics.record('offline');
  const onOnline = () => { diagnostics.record('online'); void diagnostics.flush(); };
  const onVisibility = () => { if (windowObject.document?.visibilityState === 'visible') { diagnostics.record('tab_resumed'); void diagnostics.flush(); } };
  const onPageHide = () => { void diagnostics.flush(); };
  windowObject.addEventListener('error', onError);
  windowObject.addEventListener('unhandledrejection', onRejection);
  windowObject.addEventListener('offline', onOffline);
  windowObject.addEventListener('online', onOnline);
  windowObject.document?.addEventListener('visibilitychange', onVisibility);
  windowObject.addEventListener('pagehide', onPageHide);
  diagnostics.record('viewer_opened');
  return Object.freeze({
    ...diagnostics,
    close() {
      windowObject.removeEventListener?.('error', onError);
      windowObject.removeEventListener?.('unhandledrejection', onRejection);
      windowObject.removeEventListener?.('offline', onOffline);
      windowObject.removeEventListener?.('online', onOnline);
      windowObject.document?.removeEventListener?.('visibilitychange', onVisibility);
      windowObject.removeEventListener?.('pagehide', onPageHide);
    },
  });
}
