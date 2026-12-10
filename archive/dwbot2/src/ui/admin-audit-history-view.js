const MAX_DISPLAYED_ITEMS = 50;
const MAX_DETAIL_CHARACTERS = 8_000;
const SENSITIVE_KEY = /(token|secret|password|authorization|api[_-]?key|credential|discord|webhook|channel[_-]?id|guild[_-]?id|user[_-]?id|server[_-]?id|image|bytes|path|file|replay|message|request)/i;

function safeText(value, maximum = 160) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, maximum) : 'Unavailable';
}

function safeActorIdentity(value) {
  const identity = safeText(value, 100);
  if (/discord/i.test(identity) || /\d{17,24}/.test(identity)) return '[REDACTED]';
  return identity;
}

function safeTargetId(value, targetType) {
  if (typeof value !== 'string' || !value) return 'Not recorded';
  if (/^\d{17,24}$/.test(value) || /discord/i.test(String(targetType || ''))) return '[REDACTED]';
  return value.slice(0, 100);
}

function safeTimestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return 'Time unavailable';
  return new Date(value).toLocaleString();
}

function safeTraceId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(value) ? value : 'Unavailable';
}

function sanitize(value, key = '', seen = new WeakSet(), depth = 0) {
  if (SENSITIVE_KEY.test(key)) return '[REDACTED]';
  if (depth > 5) return '[DEPTH_LIMIT]';
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : '[NON_FINITE]';
  if (typeof value === 'string') return value.slice(0, 1000);
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[CIRCULAR]';
    seen.add(value);
    const result = value.slice(0, 25).map((entry) => sanitize(entry, '', seen, depth + 1));
    seen.delete(value);
    return result;
  }
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return '[UNSUPPORTED_VALUE]';
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);
  const result = Object.create(null);
  for (const [entryKey, entryValue] of Object.entries(value).slice(0, 30)) {
    result[String(entryKey).slice(0, 80)] = sanitize(entryValue, entryKey, seen, depth + 1);
  }
  seen.delete(value);
  return result;
}

function detailText(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Not recorded';
  try { return JSON.stringify(sanitize(value), null, 2).slice(0, MAX_DETAIL_CHARACTERS); }
  catch { return 'Details unavailable'; }
}

function safeCursor(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.occurredAt !== 'string' || typeof value.auditEventId !== 'string' ||
      value.occurredAt.length > 24 || value.auditEventId.length > 100) return null;
  return Object.freeze({ occurredAt: value.occurredAt, auditEventId: value.auditEventId });
}

export function renderAdminAuditHistory(target, payload, createElement = (tag) => document.createElement(tag)) {
  if (!target || typeof target.replaceChildren !== 'function' || typeof createElement !== 'function' ||
      !payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.items)) {
    throw new Error('An administrator audit history response is required.');
  }
  const items = payload.items.slice(0, MAX_DISPLAYED_ITEMS);
  const nodes = items.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('An administrator audit history item is invalid.');
    const row = createElement('li');
    const heading = createElement('strong');
    heading.textContent = safeText(item.action, 100);
    const summary = createElement('small');
    summary.textContent = safeActorIdentity(item.actorIdentity) + ' · ' + safeText(item.actorRole, 40) + ' · ' +
      safeText(item.targetType, 60) + ' · ' + safeTargetId(item.targetId, item.targetType) + ' · ' + safeTimestamp(item.occurredAt) +
      ' · Trace ' + safeTraceId(item.traceId);
    const details = createElement('details');
    const summaryLabel = createElement('summary');
    summaryLabel.textContent = 'View recorded details';
    const before = createElement('pre');
    before.textContent = 'Before: ' + detailText(item.redactedBefore);
    const after = createElement('pre');
    after.textContent = 'After: ' + detailText(item.redactedAfter);
    details.append(summaryLabel, before, after);
    row.append(heading, summary, details);
    return row;
  });
  target.replaceChildren(...nodes);
  return Object.freeze({
    displayedCount: nodes.length,
    hasMore: payload.hasMore === true,
    nextCursor: payload.hasMore === true ? safeCursor(payload.nextCursor) : null,
  });
}

/** Render only structured, bounded diagnostics; never display raw log lines. */
export function renderAdminRecentLogs(target, payload, createElement = (tag) => document.createElement(tag)) {
  if (!target || typeof target.replaceChildren !== 'function' || !Array.isArray(payload?.items) || typeof createElement !== 'function') {
    throw new Error('A recent diagnostics response is required.');
  }
  const items = payload.items.slice(0, 50);
  const rows = items.map((entry) => {
    const row = createElement('li');
    const event = typeof entry?.event === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(entry.event)
      ? entry.event.replaceAll('_', ' ').replaceAll('.', ' ') : 'Unrecognized event';
    const rawLevel = String(entry?.level || '').toLowerCase();
    const level = rawLevel === 'warn' || rawLevel === 'warning' ? 'warning'
      : ['info', 'error'].includes(rawLevel) ? rawLevel : 'unknown';
    const time = typeof entry?.timestamp === 'string' && Number.isFinite(Date.parse(entry.timestamp))
      ? new Date(entry.timestamp).toLocaleString() : 'Time unavailable';
    const trace = typeof entry?.traceId === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(entry.traceId)
      ? ` · Trace ${entry.traceId}` : '';
    row.textContent = `${time} · ${level} · ${event}${trace}`;
    return row;
  });
  target.replaceChildren(...rows);
  return Object.freeze({ displayedCount: rows.length, truncated: payload.items.length > rows.length });
}
