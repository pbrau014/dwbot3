import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

const TRACE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const traceContext = new AsyncLocalStorage();

export function createTraceId() {
  return randomUUID();
}

export function runWithTraceId(traceId, callback) {
  if (typeof traceId !== 'string' || !TRACE_ID.test(traceId) || typeof callback !== 'function') {
    throw new TypeError('A valid trace ID and callback are required.');
  }
  return traceContext.run(traceId, callback);
}

export function getCurrentTraceId() {
  return traceContext.getStore() ?? null;
}
