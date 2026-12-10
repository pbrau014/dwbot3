import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { publicSnapshotSha256, validatePublicTournamentSnapshot, publicSnapshotLimits } from './public-feed-contract.js';
import { decodeReplaySubmissionPackage, DEFAULT_MAX_BATTLE_LOG_BYTES } from '../domain/replay-submission-package.js';
import { decodeScreenshotEvidencePackage, MAX_SCREENSHOT_EVIDENCE_BYTES } from '../domain/screenshot-evidence-package.js';
import { participantOperationIds, validateParticipantOperationEnvelope } from './participant-operation-relay.js';

const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const MAX_BODY_BYTES = publicSnapshotLimits().maxBytes + 4096;
const DEFAULT_MAX_REPLAY_BYTES = 64 * 1024 * 1024;

function secretMatches(value, expected) {
  if (typeof value !== 'string' || typeof expected !== 'string') return false;
  const left = Buffer.from(value, 'utf8'); const right = Buffer.from(expected, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}
function headers() {
  return { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin' };
}
function reply(response, status, body) {
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  response.writeHead(status, { ...headers(), 'content-length': bytes.length });
  response.end(bytes);
}
async function readJson(request) {
  if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw Object.assign(new Error('unsupported_media_type'), { statusCode: 415 });
  const declaredLength = Number(request.headers['content-length'] || 0);
  if (declaredLength > MAX_BODY_BYTES) throw Object.assign(new Error('request_too_large'), { statusCode: 413 });
  const chunks = []; let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('request_too_large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('invalid_json'), { statusCode: 400 }); }
}
async function readRaw(request, maximumBytes) {
  const declaredLength = Number(request.headers['content-length'] || 0);
  if (declaredLength > maximumBytes) throw Object.assign(new Error('request_too_large'), { statusCode: 413 });
  const chunks = []; let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximumBytes) throw Object.assign(new Error('request_too_large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
function exactKeys(body, keys) {
  return Boolean(body && typeof body === 'object' && !Array.isArray(body) &&
    Object.keys(body).sort().join('\n') === [...keys].sort().join('\n'));
}

export async function startPublicFeedServer({ store, ownerPublisherToken, ownerOperationToken = null, operationRelay = null, replayRelay = null, screenshotRelay = null, maxReplayBytes = DEFAULT_MAX_REPLAY_BYTES, maxBattleLogBytes = DEFAULT_MAX_BATTLE_LOG_BYTES,
  host = '127.0.0.1', port = 0, clock = () => Date.now() } = {}) {
  if (!store || typeof store.publishSnapshot !== 'function' || typeof store.issueViewerCode !== 'function' || typeof store.exchangeViewerCode !== 'function' || typeof store.readForViewer !== 'function') throw new Error('A public feed store is required.');
  if (typeof ownerPublisherToken !== 'string' || ownerPublisherToken.length < 32) throw new Error('A strong owner publishing token is required.');
  if (replayRelay !== null && typeof replayRelay.forwardReplay !== 'function') throw new Error('Replay relay adapter is invalid.');
  if (screenshotRelay !== null && typeof screenshotRelay.forwardScreenshot !== 'function') throw new Error('Screenshot evidence relay adapter is invalid.');
  if (ownerOperationToken !== null && (typeof ownerOperationToken !== 'string' || ownerOperationToken.length < 32 || ownerOperationToken === ownerPublisherToken)) throw new Error('A separate participant operation relay token is required.');
  if (operationRelay !== null && (!['enqueue', 'claim', 'complete', 'cancel', 'read', 'getHealthSnapshot'].every((name) => typeof operationRelay[name] === 'function') || typeof store.authorizeParticipantSession !== 'function' || typeof store.authorizeParticipantOperation !== 'function')) throw new Error('Participant operation relay adapters are invalid.');
  if (Boolean(ownerOperationToken) !== Boolean(operationRelay)) throw new Error('The participant operation relay token and store must be configured together.');
  if (!Number.isSafeInteger(maxReplayBytes) || maxReplayBytes < 5 || maxReplayBytes > DEFAULT_MAX_REPLAY_BYTES) throw new Error('Replay upload limit is invalid.');
  let cleanupTimer;
  let maintenancePromise = null;
  let closed = false;
  const runMaintenance = () => {
    if (maintenancePromise) return maintenancePromise;
    maintenancePromise = Promise.resolve().then(async () => {
      try {
        store.cleanupExpired?.();
        operationRelay?.cleanupExpired?.();
        await store.purgeExpiredSnapshots?.();
      } catch (error) {
        console.error('Public feed maintenance failed.', error?.code || 'feed_maintenance_error');
      } finally {
        maintenancePromise = null;
      }
    });
    return maintenancePromise;
  };
  const participantUploadTimes = new Map();
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://localhost');
    if (url.pathname === '/healthz' && request.method === 'GET') { reply(response, 200, { status: 'ok' }); return; }
    const publishMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/snapshot$/.exec(url.pathname);
    const codeMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/viewer-codes$/.exec(url.pathname);
    const readMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/snapshot$/.exec(url.pathname);
    const replayMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/replay-submissions$/.exec(url.pathname);
    const screenshotMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/screenshot-evidence$/.exec(url.pathname);
    const participantOperationsMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/participant-operations$/.exec(url.pathname);
    const participantOperationCapabilitiesMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/participant-operations\/capabilities$/.exec(url.pathname);
    const participantOperationStatusMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/participant-operations\/(act_[A-Fa-f0-9]{32})$/.exec(url.pathname);
    const participantOperationCancelMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/participant-operations\/(act_[A-Fa-f0-9]{32})\/cancel$/.exec(url.pathname);
    const ownerOperationResultMatch = /^\/v1\/owner\/participant-operations\/(act_[A-Fa-f0-9]{32})\/result$/.exec(url.pathname);
    const ownerOperationHealthMatch = /^\/v1\/owner\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/participant-operations\/health$/.exec(url.pathname);
    try {
      if (publishMatch && request.method === 'POST') {
        const supplied = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        if (!secretMatches(supplied, ownerPublisherToken)) { reply(response, 401, { error: 'unauthorized' }); return; }
        const body = await readJson(request);
        if (!exactKeys(body, ['snapshot', 'sha256', 'expiresAt', 'idempotencyKey'])) { reply(response, 400, { error: 'invalid_snapshot_request' }); return; }
        const eventCode = publishMatch[1];
        validatePublicTournamentSnapshot(body.snapshot, { expectedEventCode: eventCode });
        if (typeof body.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(body.sha256) || publicSnapshotSha256(body.snapshot) !== body.sha256 ||
            typeof body.idempotencyKey !== 'string' || body.idempotencyKey !== eventCode + ':' + body.snapshot.sourceVersion) {
          reply(response, 400, { error: 'invalid_snapshot_integrity' }); return;
        }
        const result = await store.publishSnapshot({ eventCode, snapshot: body.snapshot, expiresAt: body.expiresAt });
        reply(response, result.status === 'stale' ? 409 : 200, result); return;
      }
      if (codeMatch && request.method === 'POST') {
        const supplied = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        if (!secretMatches(supplied, ownerPublisherToken)) { reply(response, 401, { error: 'unauthorized' }); return; }
        const body = await readJson(request);
        if (!exactKeys(body, ['code', 'participantId', 'expiresAt'])) { reply(response, 400, { error: 'invalid_code_request' }); return; }
        const result = await store.issueViewerCode({ eventCode: codeMatch[1], code: body.code, participantId: body.participantId, expiresAt: body.expiresAt });
        reply(response, 201, { eventCode: result.eventCode, expiresAt: result.expiresAt }); return;
      }
      if (participantOperationCapabilitiesMatch && request.method === 'GET') {
        if (!operationRelay) { reply(response, 200, { operations: [] }); return; }
        const token = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        const access = await store.authorizeParticipantSession({ eventCode: participantOperationCapabilitiesMatch[1], token });
        if (!access || access.eventStatus !== 'active') { reply(response, 403, { error: 'viewer_session_invalid_or_expired' }); return; }
        reply(response, 200, { operations: participantOperationIds() }); return;
      }
      if (participantOperationsMatch && request.method === 'POST') {
        if (!operationRelay) { reply(response, 503, { error: 'participant_operations_unavailable' }); return; }
        const token = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        const body = await readJson(request);
        const envelope = validateParticipantOperationEnvelope(body);
        const access = await store.authorizeParticipantOperation({ eventCode: participantOperationsMatch[1], token, operationId: envelope.operationId });
        if (!access) { reply(response, 403, { error: 'participant_operation_not_authorized' }); return; }
        const result = operationRelay.enqueue({ eventCode: access.eventCode, participantId: access.participantId, envelope });
        reply(response, result.reused ? 200 : 202, { requestId: result.requestId, status: result.status, expiresAt: result.expiresAt }); return;
      }
      if (participantOperationStatusMatch && request.method === 'GET') {
        if (!operationRelay) { reply(response, 503, { error: 'participant_operations_unavailable' }); return; }
        const token = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        const access = await store.authorizeParticipantSession({ eventCode: participantOperationStatusMatch[1], token });
        if (!access) { reply(response, 403, { error: 'viewer_session_invalid_or_expired' }); return; }
        const result = operationRelay.read({ eventCode: access.eventCode, participantId: access.participantId, requestId: participantOperationStatusMatch[2] });
        if (!result) { reply(response, 404, { error: 'participant_operation_not_found' }); return; }
        reply(response, 200, result); return;
      }
      if (participantOperationCancelMatch && request.method === 'POST') {
        if (!operationRelay) { reply(response, 503, { error: 'participant_operations_unavailable' }); return; }
        const token = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        const access = await store.authorizeParticipantSession({ eventCode: participantOperationCancelMatch[1], token });
        if (!access || access.eventStatus !== 'active') { reply(response, 403, { error: 'participant_operation_not_authorized' }); return; }
        const result = operationRelay.cancel({ eventCode: access.eventCode, participantId: access.participantId, requestId: participantOperationCancelMatch[2] });
        reply(response, result.status === 'not_found' ? 404 : 200, result); return;
      }
      if (url.pathname === '/v1/owner/participant-operations/claim' && request.method === 'POST') {
        const supplied = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        if (!operationRelay || !secretMatches(supplied, ownerOperationToken)) { reply(response, 401, { error: 'unauthorized' }); return; }
        const body = await readJson(request);
        if (!exactKeys(body, ['limit'])) { reply(response, 400, { error: 'invalid_participant_operation_claim' }); return; }
        reply(response, 200, operationRelay.claim({ limit: body.limit })); return;
      }
      if (ownerOperationHealthMatch && request.method === 'GET') {
        const supplied = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        if (!operationRelay || !secretMatches(supplied, ownerOperationToken)) { reply(response, 401, { error: 'unauthorized' }); return; }
        reply(response, 200, operationRelay.getHealthSnapshot({ eventCode: ownerOperationHealthMatch[1] })); return;
      }
      if (ownerOperationResultMatch && request.method === 'POST') {
        const supplied = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        if (!operationRelay || !secretMatches(supplied, ownerOperationToken)) { reply(response, 401, { error: 'unauthorized' }); return; }
        const body = await readJson(request);
        if (!exactKeys(body, ['status', 'result'])) { reply(response, 400, { error: 'invalid_participant_operation_result' }); return; }
        reply(response, 200, operationRelay.complete({ requestId: ownerOperationResultMatch[1], status: body.status, result: body.result })); return;
      }
      if (replayMatch && request.method === 'POST') {
        if (!replayRelay) { reply(response, 503, { error: 'replay_upload_unavailable' }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/vnd.dwbot.replay-package') { reply(response, 415, { error: 'unsupported_media_type' }); return; }
        const token = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        const gameId=String(request.headers['x-dwbot-occurrence-id']||'')||null;
        const access = await store.authorizeReplaySubmission?.({ eventCode: replayMatch[1], token, gameId });
        if (!access) { reply(response, 403, { error: 'replay_submission_not_authorized' }); return; }
        const submissionId = String(request.headers['x-dwbot-idempotency-key'] || '');
        if (!/^[A-Za-z0-9_-]{16,100}$/.test(submissionId)) { reply(response, 400, { error: 'invalid_submission_id' }); return; }
        const recent = (participantUploadTimes.get(access.participantId) || []).filter((time) => time > clock() - 60 * 60 * 1000);
        if (recent.length >= 10) { participantUploadTimes.set(access.participantId, recent); reply(response, 429, { error: 'replay_upload_rate_limited' }); return; }
        const bytes = await readRaw(request, maxReplayBytes + maxBattleLogBytes + 8192);
        const { replay, battleLog, gameId:packageGameId } = decodeReplaySubmissionPackage({ bytes, maxReplayBytes, maxBattleLogBytes, rejectRawLog: true });
        if(packageGameId!==gameId){reply(response,400,{error:'occurrence_mismatch'});return;}
        recent.push(clock()); participantUploadTimes.set(access.participantId, recent);
        const receipt = await replayRelay.forwardReplay({
          eventCode: access.eventCode, participantId: access.participantId, submissionId,
          replay, battleLog, gameId:access.gameId,
        });
        reply(response, 202, receipt); return;
      }
      if (screenshotMatch && request.method === 'POST') {
        if (!screenshotRelay) { reply(response, 503, { error: 'screenshot_upload_unavailable' }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/vnd.dwbot.screenshot-package') { reply(response, 415, { error: 'unsupported_media_type' }); return; }
        const token = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        const kind = String(request.headers['x-dwbot-screenshot-kind'] || '');
        const gameId=String(request.headers['x-dwbot-occurrence-id']||'')||null;
        const relatedSubmissionId=String(request.headers['x-dwbot-related-submission-id']||'');
        const access = await store.authorizeScreenshotSubmission?.({ eventCode: screenshotMatch[1], token, screenshotKind: kind, gameId });
        if (!access) { reply(response, 403, { error: 'screenshot_submission_not_authorized' }); return; }
        const uploadId = String(request.headers['x-dwbot-idempotency-key'] || '');
        if (!/^[A-Za-z0-9_-]{16,100}$/.test(uploadId)) { reply(response, 400, { error: 'invalid_upload_id' }); return; }
        const recent = (participantUploadTimes.get(access.participantId) || []).filter((time) => time > clock() - 60 * 60 * 1000);
        if (recent.length >= 10) { participantUploadTimes.set(access.participantId, recent); reply(response, 429, { error: 'screenshot_upload_rate_limited' }); return; }
        const bytes = await readRaw(request, MAX_SCREENSHOT_EVIDENCE_BYTES + 8192);
        const screenshot = decodeScreenshotEvidencePackage({ bytes });
        if (screenshot.screenshotKind !== kind) { reply(response, 400, { error: 'screenshot_kind_mismatch' }); return; }
        recent.push(clock()); participantUploadTimes.set(access.participantId, recent);
        const receipt = await screenshotRelay.forwardScreenshot({ eventCode: access.eventCode, participantId: access.participantId,
          uploadId, screenshotKind: kind, filename: screenshot.filename, bytes: screenshot.bytes,
          declaredMediaType: screenshot.mediaType, privacyAcknowledged: screenshot.privacyAcknowledged, gameId: access.gameId, relatedSubmissionId });
        reply(response, 202, receipt); return;
      }
      if (url.pathname === '/v1/viewer-sessions' && request.method === 'POST') {
        const body = await readJson(request);
        if (!exactKeys(body, ['eventCode', 'code']) || typeof body.eventCode !== 'string' || !EVENT_CODE.test(body.eventCode) || typeof body.code !== 'string') {
          reply(response, 400, { error: 'invalid_viewer_code' }); return;
        }
        const result = await store.exchangeViewerCode(body);
        if (!result) { reply(response, 403, { error: 'viewer_code_invalid_or_expired' }); return; }
        reply(response, 201, result); return;
      }
      if (url.pathname === '/v1/viewer-sessions' && request.method === 'DELETE') {
        const token = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        if (!token) { reply(response, 403, { error: 'viewer_session_invalid_or_expired' }); return; }
        reply(response, 200, { signedOut: store.revokeViewerToken(token) }); return;
      }
      if (readMatch && request.method === 'GET') {
        const token = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(request.headers.authorization || ''))?.[1];
        const result = await store.readForViewer({ eventCode: readMatch[1], token });
        if (!result) { reply(response, 403, { error: 'viewer_session_invalid_or_expired' }); return; }
        reply(response, 200, { snapshot: result.snapshot, sha256: result.sha256, expiresAt: result.expiresAt, sessionExpiresAt: result.sessionExpiresAt }); return;
      }
      if (request.method !== 'GET' && request.method !== 'POST') { reply(response, 405, { error: 'method_not_allowed' }); return; }
      reply(response, 404, { error: 'not_found' });
    } catch (error) {
      const status = error.statusCode || (String(error.message).includes('not found') ? 404 : 400);
      const code = status === 413 ? 'request_too_large' : status === 415 ? 'unsupported_media_type' : status === 404 ? 'not_found' :
        status === 409 ? 'participant_operation_conflict' : status === 429 ? 'participant_operation_rate_limited' : status === 503 ? 'participant_operations_unavailable' : 'invalid_request';
      reply(response, status, { error: code });
    }
  });
  server.requestTimeout = 120000;
  server.headersTimeout = 10000;
  server.maxHeadersCount = 50;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.removeListener('error', reject); resolve(); });
  });
  cleanupTimer = setInterval(() => { void runMaintenance(); }, 60000);
  cleanupTimer.unref?.();
  const address = server.address();
  return Object.freeze({ address, baseUrl: `http://${host}:${address.port}`, close: async () => {
    if (closed) return;
    closed = true;
    clearInterval(cleanupTimer);
    await maintenancePromise;
    if (!server.listening) return;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  } });
}
