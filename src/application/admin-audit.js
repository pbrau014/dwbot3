import { createWriteQueue } from '../persistence/write-queue.js';

const MAX_READ_LIMIT = 50;
const ACTION_FILTER = /^[a-z][a-z0-9._-]{0,99}$/;
const TARGET_TYPE = /^[a-z][a-z0-9._-]{0,59}$/;

function validateReadInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some((key) => !['limit', 'actionPrefix', 'targetType', 'before'].includes(key))) {
    throw new Error('Audit history filters are invalid.');
  }
  const limit = input.limit === undefined ? 25 : input.limit;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_READ_LIMIT) throw new Error('Audit history limit must be between 1 and ' + MAX_READ_LIMIT + '.');
  if (input.actionPrefix !== undefined && (typeof input.actionPrefix !== 'string' || !ACTION_FILTER.test(input.actionPrefix))) {
    throw new Error('Audit history action filter is invalid.');
  }
  if (input.targetType !== undefined && (typeof input.targetType !== 'string' || !TARGET_TYPE.test(input.targetType))) {
    throw new Error('Audit history target type filter is invalid.');
  }
  if (input.before !== undefined && input.before !== null &&
      (!input.before || typeof input.before !== 'object' || Array.isArray(input.before) ||
       Object.keys(input.before).length !== 2 || typeof input.before.occurredAt !== 'string' || typeof input.before.auditEventId !== 'string')) {
    throw new Error('Audit history cursor is invalid.');
  }
  return Object.freeze({
    limit,
    ...(input.actionPrefix === undefined ? {} : { actionPrefix: input.actionPrefix }),
    ...(input.targetType === undefined ? {} : { targetType: input.targetType }),
    ...(input.before === undefined ? {} : { before: input.before }),
  });
}

export function createAdminAuditService({
  opened,
  authorizeAudit,
  authorizeRead = () => false,
  writeQueue = opened?.writeQueue ?? createWriteQueue(),
  now = () => new Date().toISOString(),
} = {}) {
  const repository = opened?.repositories?.adminAudit;
  if (!repository || typeof repository.validate !== 'function' || typeof repository.append !== 'function') {
    throw new Error('An open DWBOT persistence context with an audit repository is required.');
  }
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Audit services must share the database write queue.');
  if (typeof authorizeAudit !== 'function') throw new Error('An audit authorization callback is required.');
  if (typeof authorizeRead !== 'function') throw new Error('An audit read authorization callback is required.');
  if (typeof now !== 'function') throw new Error('A UTC clock function is required.');

  async function append(input = {}) {
    const requested = repository.validate({ ...input, occurredAt: now() });
    const actor = input.actor;
    if (await authorizeAudit(actor, Object.freeze({
      action: requested.action,
      targetType: requested.targetType,
      targetId: requested.targetId,
    })) !== true) throw new Error('Audit operation is not authorized.');

    return writeQueue.run(() => repository.append({
      ...input,
      auditEventId: requested.auditEventId,
      occurredAt: requested.occurredAt,
    }));
  }

  async function listRecent(input = {}, actor) {
    const requested = validateReadInput(input);
    if (!actor || typeof actor !== 'object' || Array.isArray(actor) || !['administrator', 'technical_operator'].includes(actor.role)) {
      throw new Error('An authorized administrator is required to read audit history.');
    }
    const scope = Object.freeze({ operation: 'read-admin-audit-history' });
    if (await authorizeRead(Object.freeze({ ...actor }), scope) !== true) throw new Error('Audit history read is not authorized.');
    return repository.listRecent(requested);
  }

  return Object.freeze({ append, listRecent, get pendingWrites() { return writeQueue.pending; } });
}
