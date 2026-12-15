import { randomBytes } from 'node:crypto';
import { publicSnapshotSha256, validatePublicTournamentSnapshot, publicSnapshotLimits } from './public-feed-contract.js';
import { validateParticipantOperationEnvelope } from './participant-operation-relay.js';

function normalizeBaseUrl(value, allowInsecureLocalhost = false) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Participant feed URL is invalid.'); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(allowInsecureLocalhost && local && url.protocol === 'http:')) throw new Error('Participant feed must use HTTPS.');
  if (url.username || url.password || url.search || url.hash) throw new Error('Participant feed URL contains unsupported components.');
  return url.toString().replace(/\/$/, '');
}
async function boundedJson(response, maxBytes = 8192) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw new Error('Participant feed response exceeded its limit.');
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error('Participant feed returned invalid JSON.'); }
}

export function createPublicFeedClient({ baseUrl, ownerPublisherToken, ownerOperationToken = null, fetchImpl = globalThis.fetch, allowInsecureLocalhost = false, clock = () => Date.now() } = {}) {
  const root = normalizeBaseUrl(baseUrl, allowInsecureLocalhost);
  let publisherToken = ownerPublisherToken;
  if (typeof publisherToken !== 'string' || publisherToken.length < 32) throw new Error('A protected participant feed publishing token is required.');
  if (ownerOperationToken !== null && (typeof ownerOperationToken !== 'string' || ownerOperationToken.length < 32 || ownerOperationToken === publisherToken)) throw new Error('A separate participant operation relay credential is required.');
  if (typeof fetchImpl !== 'function') throw new Error('Fetch is unavailable for participant feed publishing.');
  async function ownerPost(path, body) {
    const response = await fetchImpl(root + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { authorization: 'Bearer ' + publisherToken, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await boundedJson(response);
    if (!response.ok) throw Object.assign(new Error('Participant feed rejected the operation.'), { code: result.error || 'feed_rejected', status: response.status });
    return result;
  }
  let operationToken = ownerOperationToken;
  async function operationPost(path, body) {
    if (typeof operationToken !== 'string' || operationToken.length < 32) throw new Error('Participant operation relay is not configured.');
    const response = await fetchImpl(root + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { authorization: 'Bearer ' + operationToken, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await boundedJson(response);
    if (!response.ok) throw Object.assign(new Error('Participant operation relay rejected the operation.'), { code: result.error || 'participant_operation_rejected', status: response.status });
    return result;
  }
  async function operationGet(path) {
    if (typeof operationToken !== 'string' || operationToken.length < 32) throw new Error('Participant operation relay is not configured.');
    const response = await fetchImpl(root + path, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { authorization: 'Bearer ' + operationToken },
    });
    const result = await boundedJson(response);
    if (!response.ok) throw Object.assign(new Error('Participant operation relay rejected the status request.'), { code: result.error || 'participant_operation_rejected', status: response.status });
    return result;
  }
  async function claimParticipantOperations({ limit = 10 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) throw new Error('Participant operation claim limit is invalid.');
    const result = await operationPost('/v1/owner/participant-operations/claim', { limit });
    if (!result || !Array.isArray(result.operations) || result.operations.length > limit) throw new Error('Participant operation claim response is invalid.');
    const operations = result.operations.map((value) => {
      const required = ['attempt','createdAt','eventCode','expiresAt','idempotencyKey','operationId','participantId','payload','requestId','schemaVersion'];
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== required.sort().join(',') ||
          !/^act_[A-Fa-f0-9]{32}$/.test(value.requestId || '') || !/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(value.eventCode || '') ||
          !/^[A-Za-z0-9_-]{1,100}$/.test(value.participantId || '') || !Number.isSafeInteger(value.createdAt) || !Number.isSafeInteger(value.expiresAt) ||
          !Number.isSafeInteger(value.attempt) || value.attempt < 1) throw new Error('Participant operation claim response is invalid.');
      const envelope = validateParticipantOperationEnvelope({
        operationId: value.operationId, schemaVersion: value.schemaVersion,
        idempotencyKey: value.idempotencyKey, payload: value.payload,
      });
      return Object.freeze({ ...value, ...envelope });
    });
    return Object.freeze({ operations: Object.freeze(operations) });
  }
  async function completeParticipantOperation({ requestId, status, result } = {}) {
    if (!/^act_[A-Fa-f0-9]{32}$/.test(requestId || '') || !['completed', 'declined'].includes(status) ||
        !result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Participant operation result is invalid.');
    return operationPost('/v1/owner/participant-operations/' + encodeURIComponent(requestId) + '/result', { status, result });
  }
  async function readParticipantOperationHealth({ eventCode } = {}) {
    if (!/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(eventCode || '')) throw new Error('Event code is invalid.');
    const result = await operationGet('/v1/owner/events/' + encodeURIComponent(eventCode) + '/participant-operations/health');
    const numeric = ['retainedRequestCount','waitingCount','processingCount','leaseExpiredCount','expiredTotal','rateLimitRejectsTotal','queueFullRejectsTotal','acceptedTotal'];
    const validRejectCodes = new Set([null, 'rate_limited', 'queue_full']);
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.eventCode !== eventCode ||
        numeric.some((key) => !Number.isSafeInteger(result[key]) || result[key] < 0) ||
        !validRejectCodes.has(result.lastRejectCode) ||
        (result.lastRejectAt !== null && (!Number.isSafeInteger(result.lastRejectAt) || result.lastRejectAt < 0))) {
      throw new Error('Participant operation relay returned invalid health information.');
    }
    return Object.freeze({
      eventCode: result.eventCode, retainedRequestCount: result.retainedRequestCount, waitingCount: result.waitingCount,
      processingCount: result.processingCount, leaseExpiredCount: result.leaseExpiredCount, expiredTotal: result.expiredTotal,
      rateLimitRejectsTotal: result.rateLimitRejectsTotal, queueFullRejectsTotal: result.queueFullRejectsTotal,
      acceptedTotal: result.acceptedTotal, lastRejectCode: result.lastRejectCode, lastRejectAt: result.lastRejectAt,
    });
  }
  async function publishSnapshot({ snapshot, expiresAt }) {
    validatePublicTournamentSnapshot(snapshot);
    const encoded = JSON.stringify(snapshot);
    if (Buffer.byteLength(encoded, 'utf8') > publicSnapshotLimits().maxBytes) throw new Error('Snapshot exceeds its size limit.');
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= clock()) throw new Error('Snapshot expiry must be in the future.');
    const sha256 = publicSnapshotSha256(snapshot);
    const receipt = await ownerPost('/v1/events/' + encodeURIComponent(snapshot.event.eventCode) + '/snapshot', {
      snapshot, sha256, expiresAt,
      idempotencyKey: snapshot.event.eventCode + ':' + snapshot.sourceVersion,
    });
    if (!receipt || !['published', 'reused'].includes(receipt.status) ||
        receipt.sourceVersion !== snapshot.sourceVersion || receipt.sha256 !== sha256) {
      throw Object.assign(new Error('Participant feed returned an invalid publication acknowledgement.'), { code: 'feed_publication_acknowledgement_invalid' });
    }
    return Object.freeze({ status: receipt.status, sourceVersion: receipt.sourceVersion, sha256: receipt.sha256 });
  }
  async function createViewerCode({ eventCode, participantId, lifetimeMs = 10 * 60 * 1000 } = {}) {
    if (!/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(eventCode || '')) throw new Error('Event code is invalid.');
    if (typeof participantId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(participantId)) throw new Error('Participant identity is invalid.');
    if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs < 60000 || lifetimeMs > 20 * 60000) throw new Error('Viewer code lifetime is invalid.');
    const code = randomBytes(24).toString('base64url');
    const expiresAt = clock() + lifetimeMs;
    const issued = await ownerPost('/v1/events/' + encodeURIComponent(eventCode) + '/viewer-codes', { code, participantId, expiresAt });
    if (issued.eventCode !== eventCode || issued.expiresAt !== expiresAt) throw new Error('Participant feed returned an invalid viewer-code acknowledgement.');
    return Object.freeze({ eventCode, code, expiresAt });
  }
  return Object.freeze({ publishSnapshot, createViewerCode, claimParticipantOperations, completeParticipantOperation, readParticipantOperationHealth, baseUrl: root, clear() { publisherToken = ''; operationToken = ''; } });
}
