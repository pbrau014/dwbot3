import { randomUUID } from 'node:crypto';
import { getCurrentTraceId } from '../context/trace-context.js';

const SENSITIVE_KEY = /(token|secret|password|authorization|api[_-]?key|credential|discord|webhook|image|bytes|storage[_-]?path|file[_-]?path)/i;
const AUDIT_ROLES = new Set(['administrator', 'technical_operator']);
const MAX_DETAIL_BYTES = 12_000;
const AUDIT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const TRACE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const ACTION_FILTER = /^[a-z][a-z0-9._-]{0,99}$/;
const TARGET_TYPE = /^[a-z][a-z0-9._-]{0,59}$/;
const MAX_LIMIT = 100;

function validateCursor(cursor) {
  if (cursor === undefined || cursor === null) return null;
  if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor) ||
      Object.keys(cursor).length !== 2 || typeof cursor.occurredAt !== 'string' || !AUDIT_ID.test(cursor.auditEventId || '') ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(cursor.occurredAt) ||
      Number.isNaN(Date.parse(cursor.occurredAt)) || new Date(cursor.occurredAt).toISOString() !== cursor.occurredAt) {
    throw new Error('Audit history cursor is invalid.');
  }
  return Object.freeze({ occurredAt: cursor.occurredAt, auditEventId: cursor.auditEventId });
}

function parseRedactedJson(value) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.getPrototypeOf(parsed) !== Object.prototype) return null;
    return cleanValue(parsed, '', new WeakSet());
  } catch {
    return null;
  }
}

function cleanValue(value, key, seen, depth = 0) {
  if (SENSITIVE_KEY.test(key)) return '[REDACTED]';
  if (depth > 6) return '[DEPTH_LIMIT]';
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : '[NON_FINITE]';
  if (typeof value === 'string') return value.slice(0, 2048);
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[CIRCULAR]';
    seen.add(value);
    const result = value.slice(0, 50).map((item) => cleanValue(item, '', seen, depth + 1));
    seen.delete(value);
    return result;
  }
  if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return '[UNSUPPORTED_VALUE]';
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);
  const result = {};
  for (const [entryKey, entryValue] of Object.entries(value).slice(0, 50)) {
    result[entryKey.slice(0, 100)] = cleanValue(entryValue, entryKey, seen, depth + 1);
  }
  seen.delete(value);
  return result;
}

function encodeDetail(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' must be an object.');
  const json = JSON.stringify(cleanValue(value, '', new WeakSet()));
  if (Buffer.byteLength(json, 'utf8') > MAX_DETAIL_BYTES) throw new Error(label + ' exceeds the audit detail size limit.');
  return json;
}

function validateAuditInput(input = {}) {
  const actorIdentity = typeof input.actor?.identity === 'string' ? input.actor.identity.trim() : '';
  const actorRole = typeof input.actor?.role === 'string' ? input.actor.role : '';
  const action = typeof input.action === 'string' ? input.action.trim() : '';
  const targetType = typeof input.targetType === 'string' ? input.targetType.trim() : '';
  const targetId = input.targetId == null ? null : String(input.targetId).trim();
    const auditEventId = input.auditEventId == null ? randomUUID() : String(input.auditEventId).trim();
    const traceId = input.traceId == null ? (getCurrentTraceId() || 'trace_' + auditEventId) : String(input.traceId).trim();
  const occurredAt = input.occurredAt == null ? new Date().toISOString() : input.occurredAt;
  if (!actorIdentity || actorIdentity.length > 100) throw new Error('Audit actor identity is required.');
  if (!AUDIT_ROLES.has(actorRole)) throw new Error('Audit actor role is not permitted.');
  if (!/^[a-z][a-z0-9._-]{0,99}$/.test(action)) throw new Error('Audit action code is invalid.');
  if (!/^[a-z][a-z0-9._-]{0,59}$/.test(targetType)) throw new Error('Audit target type is invalid.');
  if (targetId !== null && (!targetId || targetId.length > 100)) throw new Error('Audit target ID is invalid.');
  if (!AUDIT_ID.test(auditEventId)) throw new Error('Audit event ID is invalid.');
    if (!TRACE_ID.test(traceId)) throw new Error('Audit trace ID is invalid.');
  if (typeof occurredAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(occurredAt) ||
      Number.isNaN(Date.parse(occurredAt)) || new Date(occurredAt).toISOString() !== occurredAt) {
    throw new Error('Audit timestamp must be normalized UTC.');
  }
  return {
    auditEventId, traceId, actorIdentity, actorRole, action, targetType, targetId, occurredAt,
    beforeJson: encodeDetail(input.before, 'Audit before detail'),
    afterJson: encodeDetail(input.after, 'Audit after detail'),
  };
}

/** @param {{ db: { prepare: Function, exec: Function } }} opened */
export function createAdminAuditRepository(opened) {
  if (!opened?.db || typeof opened.db.prepare !== 'function' || typeof opened.db.exec !== 'function') {
    throw new Error('An open DWBOT persistence context is required.');
  }
  const db = opened.db;
  const insertStatement = db.prepare(
    'INSERT INTO admin_audit_events (audit_event_id, actor_identity, actor_role, action, target_type, target_id, occurred_at, redacted_before_json, redacted_after_json) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const insertTraceStatement = db.prepare(
    'INSERT INTO admin_audit_trace_context (audit_event_id, trace_id, created_at) VALUES (?, ?, ?)',
  );

  function listRecent({ limit = 25, actionPrefix, targetType, before } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new Error('Audit history limit must be between 1 and ' + MAX_LIMIT + '.');
    if (actionPrefix !== undefined && (typeof actionPrefix !== 'string' || !ACTION_FILTER.test(actionPrefix))) {
      throw new Error('Audit history action filter is invalid.');
    }
    if (targetType !== undefined && (typeof targetType !== 'string' || !TARGET_TYPE.test(targetType))) {
      throw new Error('Audit history target type filter is invalid.');
    }
    const cursor = validateCursor(before);
    const where = [];
    const values = [];
    if (actionPrefix !== undefined) { where.push('a.action LIKE ?'); values.push(actionPrefix + '%'); }
    if (targetType !== undefined) { where.push('a.target_type = ?'); values.push(targetType); }
    if (cursor) {
      where.push('(a.occurred_at < ? OR (a.occurred_at = ? AND a.audit_event_id < ?))');
      values.push(cursor.occurredAt, cursor.occurredAt, cursor.auditEventId);
    }
    const query = 'SELECT a.audit_event_id, a.actor_identity, a.actor_role, a.action, a.target_type, a.target_id, a.occurred_at, ' +
      'a.redacted_before_json, a.redacted_after_json, COALESCE(t.trace_id, \'trace_\' || a.audit_event_id) AS trace_id ' +
      'FROM admin_audit_events a LEFT JOIN admin_audit_trace_context t ON t.audit_event_id = a.audit_event_id' +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') +
      ' ORDER BY a.occurred_at DESC, a.audit_event_id DESC LIMIT ?';
    const rows = db.prepare(query).all(...values, limit + 1);
    const hasMore = rows.length > limit;
    const pageRows = rows.slice(0, limit);
    const items = pageRows.map((row) => Object.freeze({
      auditEventId: row.audit_event_id,
      traceId: row.trace_id,
      actorIdentity: row.actor_identity,
      actorRole: row.actor_role,
      action: row.action,
      targetType: row.target_type,
      targetId: /^\d{17,24}$/.test(row.target_id || '') || /discord/i.test(row.target_type) ? '[REDACTED]' : row.target_id,
      occurredAt: row.occurred_at,
      redactedBefore: parseRedactedJson(row.redacted_before_json),
      redactedAfter: parseRedactedJson(row.redacted_after_json),
    }));
    const last = pageRows.at(-1);
    return Object.freeze({
      items: Object.freeze(items),
      limit,
      hasMore,
      nextCursor: hasMore && last ? Object.freeze({ occurredAt: last.occurred_at, auditEventId: last.audit_event_id }) : null,
    });
  }

  function mapEvent(values) {
    return Object.freeze({
      auditEventId: values.auditEventId,
      traceId: values.traceId,
      actorIdentity: values.actorIdentity,
      actorRole: values.actorRole,
      action: values.action,
      targetType: values.targetType,
      targetId: values.targetId,
      occurredAt: values.occurredAt,
    });
  }

  function insertInTransaction(input) {
    const values = validateAuditInput(input);
    insertStatement.run(values.auditEventId, values.actorIdentity, values.actorRole, values.action,
      values.targetType, values.targetId, values.occurredAt, values.beforeJson, values.afterJson);
    insertTraceStatement.run(values.auditEventId, values.traceId, values.occurredAt);
    return mapEvent(values);
  }

  function append(input) {
    const values = validateAuditInput(input);
    db.exec('BEGIN IMMEDIATE');
    try {
      insertStatement.run(values.auditEventId, values.actorIdentity, values.actorRole, values.action,
        values.targetType, values.targetId, values.occurredAt, values.beforeJson, values.afterJson);
      insertTraceStatement.run(values.auditEventId, values.traceId, values.occurredAt);
      db.exec('COMMIT');
      return mapEvent(values);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return Object.freeze({ validate: validateAuditInput, insertInTransaction, append, listRecent });
}
