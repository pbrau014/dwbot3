import { PARTICIPANT_LIVE_GATEWAY_ENABLED } from '../config/runtime-feature-state.js';
import http from 'node:http';
import { openGameFileLocations } from './game-files.js';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { validateImageUpload } from '../domain/image-contract.js';
import { decodeReplaySubmissionPackage, encodeReplaySubmissionPackage, DEFAULT_MAX_BATTLE_LOG_BYTES } from '../domain/replay-submission-package.js';
import { encodeScreenshotEvidencePackage, MAX_SCREENSHOT_EVIDENCE_BYTES } from '../domain/screenshot-evidence-package.js';
import { validateParticipantOperationEnvelope } from '../feed/participant-operation-relay.js';
import { publicSnapshotSha256, validatePublicTournamentSnapshot } from '../feed/public-feed-contract.js';
import { verifySignedPublicSnapshot, decodeCompactPublicSnapshot, signedSnapshotLimits, expandSignedSnapshotTransfer } from '../feed/signed-public-snapshot.js';
import { recoveryLimit } from './reader-recovery.js';
import {matchRequest} from './match-request.js';
import { normalizeParticipantEventProfile, participantPublicKeyPem } from './event-profile.js';
import { createProtocolV1ReaderClient } from './protocol-v1-reader-client.js';
import { PARTICIPANT_DIAGNOSTIC_EVENT_TYPES, readParticipantDiagnosticHistory } from './diagnostics-log.js';
import { createParticipantReplayDiskOutbox, isScoreRejection } from './replay-upload-outbox.js';

const directory = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = new Map([
  ['/viewer', ['viewer.html', 'text/html; charset=utf-8']],
  ['/viewer.js', ['viewer.js', 'text/javascript; charset=utf-8']],
  ['/evidence-policy.js', ['evidence-policy.js', 'text/javascript; charset=utf-8']],
  ['/session-recovery.js', ['session-recovery.js', 'text/javascript; charset=utf-8']],
  ['/evidence-recovery.js', ['evidence-recovery.js', 'text/javascript; charset=utf-8']],
  ['/reader-values.js', ['reader-values.js', 'text/javascript; charset=utf-8']],
  ['/reader-match.js', ['reader-match.js', 'text/javascript; charset=utf-8']],
  ['/match-request.js', ['match-request.js', 'text/javascript; charset=utf-8']],
  ['/match-delivery.js', ['match-delivery.js', 'text/javascript; charset=utf-8']],
  ['/log-score-extract.js', ['log-score-extract.js', 'text/javascript; charset=utf-8']],
  ['/evidence-tab-sync.js', ['evidence-tab-sync.js', 'text/javascript; charset=utf-8']],
  ['/browser-diagnostics.js', ['browser-diagnostics.js', 'text/javascript; charset=utf-8']],
  ['/public-standings.js', ['public-standings.js', 'text/javascript; charset=utf-8']],
  ['/viewer.css', ['viewer.css', 'text/css; charset=utf-8']],
]);
const SLIDESHOW_CSP = "default-src 'none'; img-src 'self' data: https://wowsp-wows-eu.wgcdn.co https://wows-wowsp-global.gcdn.co https://wows-web-static.wgcdn.co https://shared.fastly.steamstatic.com https://www.4gamer.net; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'none'";
const PARTICIPANT_RESOURCES = new Map([
  ['/resources/yolo-slideshow', { file: 'There_Is_No_Team_It_Is_A_YOLO_Slideshow_7s_Rules_and_Tactics_Controls_Fixed.html', contentType: 'text/html; charset=utf-8', contentSecurityPolicy: SLIDESHOW_CSP, frameOptions: 'SAMEORIGIN' }],
  ['/resources/three-class-playbook.html', { file: 'Three-Class-Playbook.html', contentType: 'text/html; charset=utf-8', contentDisposition: 'attachment; filename="Three-Class-Playbook.html"', contentSecurityPolicy: "default-src 'none'; script-src 'none'; connect-src 'none'; sandbox; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'" }],
  ['/resources/yolo-novella.pdf', { file: 'The_YOLO_Novella.pdf', contentType: 'application/pdf', contentDisposition: 'attachment; filename="The_YOLO_Novella.pdf"', contentSecurityPolicy: "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" }],
  ['/resources/yolo-scenario-workbook.xlsm', { file: 'ExcelScoreCalculator.xlsm', contentType: 'application/vnd.ms-excel.sheet.macroEnabled.12', contentDisposition: 'attachment; filename="ExcelScoreCalculator.xlsm"', contentSecurityPolicy: "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" }],
  ['/resources/participant-materials.zip', { file: 'YOLO_Participant_Reading_Materials.zip', contentType: 'application/zip', contentDisposition: 'attachment; filename="YOLO_Participant_Reading_Materials.zip"', contentSecurityPolicy: "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" }],
]);

function secretMatches(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
  const left = Buffer.from(candidate); const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}
function send(response, status, body, type = 'application/json; charset=utf-8', stylesheetHash = null) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  response.writeHead(status, {
    'cache-control': 'no-store', 'content-type': type, 'content-length': bytes.length,
    'content-security-policy': type.startsWith('text/html') || type.startsWith('text/javascript') || type.startsWith('text/css')
      ? `default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'${stylesheetHash ? ` 'sha256-${stylesheetHash}'` : ''}; script-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`
      : "default-src 'none'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
  });
  response.end(bytes);
}
export async function loadParticipantResource(route) {
  const resource = PARTICIPANT_RESOURCES.get(route);
  if (!resource) return null;
  const bytes = await readFile(path.join(directory, 'resources', resource.file));
  if (resource.file.endsWith('.xlsm') || resource.file.endsWith('.pdf') || resource.file.endsWith('.zip') || resource.file.endsWith('.html')) {
    const manifest = JSON.parse(await readFile(path.join(directory, 'resources', 'manifest.json'), 'utf8'));
    const record = resource.file.endsWith('.zip') ? manifest.participantMaterialsArchive : manifest.resources.find((item) => item.file === resource.file);
    if (!record || typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(record.sha256) || record.bytes !== bytes.byteLength || record.sha256.toLowerCase() !== createHash('sha256').update(bytes).digest('hex')) {
      throw new Error('Participant resource failed its integrity check.');
    }
  }
  return Object.freeze({
    bytes, contentType: resource.contentType, contentDisposition: resource.contentDisposition || null,
    contentSecurityPolicy: resource.contentSecurityPolicy, frameOptions: resource.frameOptions || 'DENY',
  });
}
function sendParticipantResource(response, resource, method = 'GET') {
  response.writeHead(200, {
    'cache-control': 'no-store', 'content-type': resource.contentType, 'content-length': resource.bytes.length,
    'content-security-policy': resource.contentSecurityPolicy, 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff', 'x-frame-options': resource.frameOptions,
    ...(resource.contentDisposition ? { 'content-disposition': resource.contentDisposition } : {}),
  });
  response.end(method === 'HEAD' ? undefined : resource.bytes);
}
async function readBody(request, maxBytes = 4096) {
  if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw Object.assign(new Error(), { statusCode: 415 });
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > maxBytes) throw Object.assign(new Error(), { statusCode: 413 }); chunks.push(chunk); }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); } catch { throw Object.assign(new Error(), { statusCode: 400 }); }
}
async function readReplayBody(request, maxBytes) {
  if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/vnd.dwbot.replay-package') throw Object.assign(new Error(), { statusCode: 415 });
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > maxBytes + DEFAULT_MAX_BATTLE_LOG_BYTES + 8192) throw Object.assign(new Error(), { statusCode: 413 }); chunks.push(chunk); }
  return Buffer.concat(chunks, size);
}
async function boundedJson(response, maxBytes = 8192) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw new Error('feed_response_too_large');
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error('feed_response_invalid'); }
}
function exactKeys(value, keys) { return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',')); }
function safeEventCode(value) { return typeof value === 'string' && /^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(value); }
function isReadOnlyWriteRoute(pathname) {
  return pathname === '/api/replay-submissions' || pathname === '/api/screenshot-evidence' ||
    pathname === '/api/participant-operations' || pathname.startsWith('/api/participant-operations/');
}
function feedRoot(value, allowInsecureLocalhost) {
  const url = new URL(value);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(allowInsecureLocalhost && local && url.protocol === 'http:')) throw new Error('Participant feed must use HTTPS.');
  if (url.username || url.password || url.search || url.hash) throw new Error('Participant feed URL is invalid.');
  return url.toString().replace(/\/$/, '');
}

export async function startParticipantViewer({ gatewayUrl = null, eventCode = null, snapshotPublicKeyPem = null, snapshotKeyId = null, initialSignedUpdateEnvelope = null, eventProfileStore = null, port = 0, allowInsecureLocalhost = false, fetchImpl = globalThis.fetch,
  maxReplayBytes = 64 * 1024 * 1024, maxBattleLogBytes = DEFAULT_MAX_BATTLE_LOG_BYTES, maxScreenshotBytes = MAX_SCREENSHOT_EVIDENCE_BYTES, diagnosticsLogWriter = null, includeTraceDiagnostics = false,
  replayOutboxDirectory = null, replayOutbox = null, loadDiscordHistory = null, openGameFolders = openGameFileLocations,
  protocolV1Enabled = false, protocolV1ClientFactory = createProtocolV1ReaderClient } = {}) {
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) throw new Error('Participant Viewer port is invalid.');
  if (typeof fetchImpl !== 'function') throw new Error('Fetch is unavailable for the participant viewer.');
  if (typeof protocolV1Enabled !== 'boolean' || typeof protocolV1ClientFactory !== 'function') throw new Error('Participant protocol-v1 configuration is invalid.');
  if (replayOutbox !== null && (typeof replayOutbox.enqueue !== 'function' || typeof replayOutbox.saveReceipt !== 'function' ||
      typeof replayOutbox.listPending !== 'function' || typeof replayOutbox.readPackage !== 'function' || typeof replayOutbox.lookup !== 'function' || typeof replayOutbox.clearPending !== 'function')) throw new Error('Participant replay outbox is invalid.');
  if (replayOutboxDirectory !== null) replayOutbox ||= createParticipantReplayDiskOutbox({ directory: path.join(replayOutboxDirectory, 'confirmed-evidence-v3') });
  if (!Number.isSafeInteger(maxReplayBytes) || maxReplayBytes < 5 || maxReplayBytes > 64 * 1024 * 1024) throw new Error('Participant replay upload limit is invalid.');
  if (!Number.isSafeInteger(maxScreenshotBytes) || maxScreenshotBytes < 1024 || maxScreenshotBytes > MAX_SCREENSHOT_EVIDENCE_BYTES) throw new Error('Participant screenshot upload limit is invalid.');
  const hasSignedUpdateTrust = typeof snapshotPublicKeyPem === 'string' && typeof snapshotKeyId === 'string';
  if ((snapshotPublicKeyPem === null) !== (snapshotKeyId === null)) throw new Error('Participant signed-update trust configuration is incomplete.');
  if (!eventProfileStore && gatewayUrl === null && !hasSignedUpdateTrust) throw new Error('Participant viewer needs an event profile store, owner-configured HTTPS gateway, or a pinned signed-update public key.');
  const root = gatewayUrl === null ? null : feedRoot(gatewayUrl, allowInsecureLocalhost);
  if (hasSignedUpdateTrust) {
    snapshotPublicKeyPem = participantPublicKeyPem(snapshotPublicKeyPem, snapshotKeyId);
  }
  if (eventCode !== null && !safeEventCode(eventCode)) throw new Error('Participant viewer event code is invalid.');
  let packageSnapshot = null;
  if (initialSignedUpdateEnvelope !== null) {
    if (!hasSignedUpdateTrust || !eventCode) throw new Error('An initial signed update requires a pinned event key and event code.');
    try {
      const snapshot = verifySignedPublicSnapshot(initialSignedUpdateEnvelope, { publicKey: snapshotPublicKeyPem, expectedEventCode: eventCode, expectedKeyId: snapshotKeyId });
      packageSnapshot = Object.freeze({ snapshot, sha256: createHash('sha256').update(JSON.stringify(initialSignedUpdateEnvelope)).digest('hex'),
        lastRefreshedAt: new Date().toISOString(), stale: false, source: 'signed_package_snapshot' });
    } catch { throw new Error('The participant package initial signed update failed its trust or event check.'); }
  }
  const profiles = new Map();
  if (eventProfileStore) {
    if (typeof eventProfileStore.list !== 'function' || typeof eventProfileStore.add !== 'function' || typeof eventProfileStore.remove !== 'function') throw new Error('Participant event profile store is invalid.');
    for (const profile of await eventProfileStore.list()) profiles.set(profile.eventCode, normalizeParticipantEventProfile(profile));
  }
  const hadRecords = profiles.size > 0;
  let startupRecovery = null;
  let recoveryRevision = 0;
  if (eventCode) {
    const legacyProfile = normalizeParticipantEventProfile({ schemaVersion: 1, eventCode, displayName: eventCode, gatewayUrl,
      ...(hasSignedUpdateTrust ? { snapshotPublicKeyPem, snapshotKeyId } : {}), manifestVersion: 1,
      ...(initialSignedUpdateEnvelope ? { initialSnapshot: initialSignedUpdateEnvelope } : {}) });
    if (!profiles.has(eventCode)) {
      if (eventProfileStore) await eventProfileStore.add(legacyProfile);
      profiles.set(eventCode, legacyProfile);
    }
  }
  if (!hadRecords && hasSignedUpdateTrust && eventCode && loadDiscordHistory && eventProfileStore?.importRecovery) {
    try {
      const history = await loadDiscordHistory();
      if (history) {
        await eventProfileStore.importRecovery(history, { historyOnly: true });
        for (const profile of await eventProfileStore.list()) profiles.set(profile.eventCode, normalizeParticipantEventProfile(profile));
        startupRecovery = 'restored';
      }
    } catch { startupRecovery = 'unavailable'; }
  }
  const initialSnapshots = new Map();
  for (const [code, profile] of profiles) {
    const configuredRoot = profile.gatewayUrl == null ? null : feedRoot(profile.gatewayUrl, allowInsecureLocalhost);
    const snapshot = profile.initialSnapshot ? verifySignedPublicSnapshot(profile.initialSnapshot, { publicKey: profile.snapshotPublicKeyPem, expectedEventCode: code, expectedKeyId: profile.snapshotKeyId }) : null;
    if (snapshot) initialSnapshots.set(code, Object.freeze({ snapshot, sha256: publicSnapshotSha256(snapshot),
      lastRefreshedAt: new Date().toISOString(), stale: false, source: 'signed_package_snapshot' }));
    if (configuredRoot === null && !profile.snapshotPublicKeyPem && !profile.feedUrl) throw new Error('Participant event profile is missing a gateway and signed-update trust.');
  }
  packageSnapshot = initialSnapshots.get(eventCode) || initialSnapshots.values().next().value || null;
  const configuredEventCode = eventCode;
  const launchToken = randomBytes(32).toString('hex');
  if (diagnosticsLogWriter !== null && typeof diagnosticsLogWriter.stream?.write !== 'function') throw new Error('Participant diagnostics log writer is invalid.');
  const diagnosticsRate = [];
  let session = null;
  let protocolV1Client = null;
  let protocolV1State = protocolV1Enabled ? 'DISCONNECTED' : 'DISABLED';
  const selected = await eventProfileStore?.selectedEvent?.();
  let activeProfileCode = configuredEventCode || (profiles.has(selected) ? selected : null) || packageSnapshot?.snapshot?.event?.eventCode || null;
  const lastSnapshots = new Map(initialSnapshots);
  let lastSnapshot = lastSnapshots.get(activeProfileCode) || null;
  let server;
  let connectionProbe;
  let nextProbeAt = 0;
  function checkDiscordConnection() {
    if (!connectionProbe || Date.now() >= nextProbeAt) {
      nextProbeAt = Date.now() + 30_000;
      connectionProbe = (async () => {
        try {
          const result = await fetchImpl('https://discord.com/api/v10/gateway', {
            redirect: 'error', signal: AbortSignal.timeout(4000), credentials: 'omit',
          });
          await result.body?.cancel();
          if (result.ok) return 'reachable';
          return result.status === 429 ? 'rate_limited' : 'service_unavailable';
        } catch { return 'unreachable'; }
      })();
    }
    return connectionProbe;
  }

  function getProfile(code = activeProfileCode) { return code ? profiles.get(code) || null : null; }
  function getRoot(code = activeProfileCode) { const endpoint = getProfile(code)?.gatewayUrl; return endpoint ? feedRoot(endpoint, allowInsecureLocalhost) : null; }
  function safeProfile(profile) { return { eventCode: profile.eventCode, displayName: profile.displayName, gatewayAvailable: Boolean(profile.gatewayUrl), readOnlyGateway: true, feedAvailable: false,
    signedUpdateAvailable: Boolean(profile.snapshotPublicKeyPem), hasInitialSnapshot: Boolean(profile.initialSnapshot),
    protocolV1Available: protocolV1Enabled && Boolean(profile.gatewayUrl && profile.snapshotPublicKeyPem),
    ...(profile.initialSnapshot?.updateSequence ? { updateSequence: profile.initialSnapshot.updateSequence } : {}) }; }
  function activeProfileIsReadOnlyGateway() { return Boolean(session); }
  async function closeProtocolV1Client() {
    const oldProtocolClient = protocolV1Client;
    protocolV1Client = null;
    if (!oldProtocolClient) return;
    try { await oldProtocolClient.close(); }
    finally { protocolV1State = protocolV1Enabled ? 'DISCONNECTED' : 'DISABLED'; }
  }
  async function clearActiveSession({ removeSnapshot = false } = {}) {
    const oldSession = session; const oldCode = oldSession?.eventCode || activeProfileCode;
    session = null;
    await closeProtocolV1Client();
    if (oldCode) { lastSnapshot = removeSnapshot ? null : lastSnapshots.get(oldCode) || null; }
    if (oldSession) {
      const oldProfile = profiles.get(oldSession.eventCode);
      const oldRoot = oldProfile?.gatewayUrl ? feedRoot(oldProfile.gatewayUrl, allowInsecureLocalhost) : null;
      if (oldRoot) try { await fetchImpl(oldRoot + '/v1/viewer-sessions', { method: 'DELETE', redirect: 'error', headers: { authorization: 'Bearer ' + oldSession.token } }); } catch {}
    }
  }

  async function feedRequest(url, options) {
    const response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(12000) });
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > 300 * 1024) throw new Error('feed_response_too_large');
    let body; try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error('feed_response_invalid'); }
    if (!response.ok) throw Object.assign(new Error(body.error || 'feed_request_failed'), { status: response.status, code: body.error || 'feed_request_failed' });
    return body;
  }
  async function recoverGatewayHistory(current) {
    if (!eventProfileStore?.importRecovery || !getProfile(current.eventCode)?.snapshotKeyId ||
        current.historyPending || current.historyAttemptAfter > Date.now()) return;
    current.historyPending = true;
    try {
      const saved = (await eventProfileStore.recoveryReport()).events.find(event => event.eventCode === current.eventCode);
      if (session !== current || current.expiresAt <= Date.now()) return;
      if (saved?.discord?.complete && !saved.discord.skipped && !saved.missingSequences.length) {
        current.historyAttemptAfter = Infinity;
        return;
      }
      const response = await fetchImpl(getRoot(current.eventCode) + '/v1/events/' + encodeURIComponent(current.eventCode) + '/reader-history', {
        headers: { authorization: 'Bearer ' + current.token }, redirect: 'error', signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) { await response.body?.cancel(); throw new Error('reader_history_unavailable'); }
      const chunks = [];
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.byteLength;
        if (length > recoveryLimit) throw new Error('reader_history_limit');
        chunks.push(chunk);
      }
      const archive = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (session !== current || current.expiresAt <= Date.now()) return;
      if (archive.events?.length !== 1 || archive.events[0]?.profile?.eventCode !== current.eventCode) throw new Error('reader_history_unrelated');
      const result = await eventProfileStore.importRecovery(archive, { historyOnly: true });
      const scan = result.events.find(event => event.eventCode === current.eventCode)?.discord;
      current.historyAttemptAfter = scan?.complete && !scan.skipped ? Infinity : Date.now() + 300_000;
      startupRecovery = 'restored';
    } catch {
      current.historyAttemptAfter = Date.now() + 60_000;
      startupRecovery = 'unavailable';
    } finally {
      current.historyPending = false;
      recoveryRevision++;
    }
  }
  async function refreshSnapshot() {
    if (!session || session.expiresAt <= Date.now()) { session = null; throw new Error('viewer_session_expired'); }
    const refreshSession = session;
    void recoverGatewayHistory(refreshSession);
    try {
      const activeRoot = getRoot(session.eventCode);
      if (!activeRoot) throw new Error('event_feed_unavailable');
      const profile = getProfile(refreshSession.eventCode);
      const base = profile?.initialSnapshot;
      const requestSnapshot = (withBase) => feedRequest(activeRoot + '/v1/events/' + encodeURIComponent(refreshSession.eventCode) + '/snapshot', {
        method: 'GET', headers: { authorization: 'Bearer ' + refreshSession.token,
          ...(profile?.snapshotPublicKeyPem ? { 'x-dwbot-snapshot-transfer': '1' } : {}),
          ...(withBase && base?.updateSequence ? { 'x-dwbot-base-sequence': String(base.updateSequence) } : {}) },
      });
      function decodeResponse(body, prior) {
        if (!body || (!Object.hasOwn(body, 'unchangedSignature') && !Object.hasOwn(body, 'signedTransfer'))) return body;
        const { signedTransfer, unchangedSignature, ...metadata } = body;
        const unchanged = Object.hasOwn(body, 'unchangedSignature');
        const fields = ['eventCode', 'dataAsOf', 'sha256', unchanged ? 'unchangedSignature' : 'signedTransfer'];
        if (Object.hasOwn(body, 'replayUploadAvailable')) fields.push('replayUploadAvailable');
        if (!exactKeys(body, fields)) throw new Error('feed_snapshot_invalid');
        if (unchanged && (!prior || prior.signature !== unchangedSignature || publicSnapshotSha256(prior.snapshot) !== metadata.sha256)) {
          throw Object.assign(new Error('signed_update_full_snapshot_required'), { status: 409 });
        }
        const envelope = unchanged ? prior : expandSignedSnapshotTransfer(signedTransfer, prior);
        return { ...metadata, signedSnapshot: envelope, snapshot: envelope.snapshot };
      }
      let body;
      try { body = decodeResponse(await requestSnapshot(true), base); }
      catch (error) {
        if (error.message !== 'signed_update_full_snapshot_required' || !base || session !== refreshSession) throw error;
        body = decodeResponse(await requestSnapshot(false), null);
      }
      if (session !== refreshSession) throw new Error('viewer_session_expired');
      const hasSignedSnapshot = Object.hasOwn(body || {}, 'signedSnapshot');
      const fields = ['snapshot', 'sha256', ...(hasSignedSnapshot ? ['signedSnapshot'] : [])];
      const hasReplayCapability = Object.hasOwn(body || {}, 'replayUploadAvailable');
      const ownerResponse = exactKeys(body, [...fields, 'eventCode', 'dataAsOf', ...(hasReplayCapability ? ['replayUploadAvailable'] : [])]) &&
        body.eventCode === refreshSession.eventCode && body.dataAsOf === body.snapshot?.dataAsOf &&
        (!hasReplayCapability || typeof body.replayUploadAvailable === 'boolean');
      const legacyResponse = exactKeys(body, [...fields, 'expiresAt', 'sessionExpiresAt']) &&
        Number.isSafeInteger(body.expiresAt) && Number.isSafeInteger(body.sessionExpiresAt);
      if (!ownerResponse && !legacyResponse) {
        throw Object.assign(new Error('feed_snapshot_invalid'), { code: 'feed_snapshot_invalid' });
      }
      let snapshot;
      try { snapshot = validatePublicTournamentSnapshot(body.snapshot, { expectedEventCode: session.eventCode }); }
      catch { throw Object.assign(new Error('feed_snapshot_invalid'), { code: 'feed_snapshot_invalid' }); }
      if (typeof body.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(body.sha256) || publicSnapshotSha256(snapshot) !== body.sha256) {
        throw Object.assign(new Error('feed_snapshot_integrity_invalid'), { code: 'feed_snapshot_integrity_invalid' });
      }
      const cached = lastSnapshots.get(session.eventCode);
      if (cached && snapshot.sourceVersion < cached.snapshot.sourceVersion) {
        throw Object.assign(new Error('feed_snapshot_rollback'), { code: 'feed_snapshot_rollback' });
      }
      if (profile?.snapshotPublicKeyPem && !hasSignedSnapshot) {
        throw Object.assign(new Error('feed_snapshot_unsigned'), { code: 'feed_snapshot_unsigned' });
      }
      if (cached && !hasSignedSnapshot && snapshot.sourceVersion === cached.snapshot.sourceVersion && body.sha256 !== cached.sha256) {
        throw Object.assign(new Error('feed_snapshot_version_conflict'), { code: 'feed_snapshot_version_conflict' });
      }
      let cachePersisted = false;
      if (hasSignedSnapshot) {
        const profile = getProfile(session.eventCode);
        if (!profile?.snapshotPublicKeyPem) throw Object.assign(new Error('feed_snapshot_invalid'), { code: 'feed_snapshot_invalid' });
        let signedSnapshot;
        try {
          signedSnapshot = verifySignedPublicSnapshot(body.signedSnapshot, { publicKey: profile.snapshotPublicKeyPem,
            expectedEventCode: session.eventCode, expectedKeyId: profile.snapshotKeyId });
        } catch { throw Object.assign(new Error('feed_snapshot_integrity_invalid'), { code: 'feed_snapshot_integrity_invalid' }); }
        if (JSON.stringify(signedSnapshot) !== JSON.stringify(snapshot) || publicSnapshotSha256(signedSnapshot) !== body.sha256) {
          throw Object.assign(new Error('feed_snapshot_integrity_invalid'), { code: 'feed_snapshot_integrity_invalid' });
        }
        const previous = profile.initialSnapshot;
        const previousSequence = Number.isSafeInteger(previous?.updateSequence) ? previous.updateSequence : null;
        const incomingSequence = Number.isSafeInteger(body.signedSnapshot.updateSequence) ? body.signedSnapshot.updateSequence : null;
        if (previous && ((incomingSequence === null && previous.signature !== body.signedSnapshot.signature) || (previousSequence !== null && incomingSequence < previousSequence) ||
            signedSnapshot.sourceVersion < previous.snapshot.sourceVersion)) {
          throw Object.assign(new Error('feed_snapshot_rollback'), { code: 'feed_snapshot_rollback' });
        }
        if (previousSequence !== null && incomingSequence === previousSequence &&
            previous.signature !== body.signedSnapshot.signature) {
          throw Object.assign(new Error('feed_snapshot_version_conflict'), { code: 'feed_snapshot_version_conflict' });
        }
        if (previous && previous.signature === body.signedSnapshot.signature) {
          cachePersisted = Boolean(eventProfileStore);
        } else if (typeof eventProfileStore?.setInitialSnapshot === 'function') {
          try {
            const updatedProfile = await eventProfileStore.setInitialSnapshot(session.eventCode, body.signedSnapshot);
            profiles.set(session.eventCode, updatedProfile);
            cachePersisted = true;
          } catch {
            throw Object.assign(new Error('snapshot_cache_write_failed'), { code: 'snapshot_cache_write_failed' });
          }
        } else profiles.set(session.eventCode, normalizeParticipantEventProfile({ ...profile, initialSnapshot: body.signedSnapshot }));
      }
      const source = 'owner_local_gateway';
      if (session !== refreshSession) throw new Error('viewer_session_expired');
      if (ownerResponse) refreshSession.replayUploadAvailable = body.replayUploadAvailable === true;
      lastSnapshot = Object.freeze({ snapshot, sha256: body.sha256, lastRefreshedAt: new Date().toISOString(), stale: false, source, cachePersisted });
      lastSnapshots.set(session.eventCode, lastSnapshot);
      return lastSnapshot;
    } catch (error) {
      const cached = lastSnapshots.get(session?.eventCode) || lastSnapshot;
      if (cached) return Object.freeze({ ...cached, stale: true, staleReason: error?.code || 'feed_unavailable' });
      throw error;
    }
  }
  function protocolV1Status() {
    const clientState = protocolV1Client?.getStatus?.().state;
    return {
      protocolV1Enabled,
      protocolV1Connected: clientState === 'CONNECTED',
      protocolV1State: clientState || protocolV1State,
    };
  }
  async function refreshProtocolV1Snapshot() {
    const client = protocolV1Client;
    const profile = getProfile();
    if (!protocolV1Enabled || !client || client.getStatus?.().state !== 'CONNECTED' ||
        !profile?.snapshotPublicKeyPem) throw new Error('protocol_v1_disconnected');
    const result = await client.requestSnapshot();
    if (client !== protocolV1Client || client.getStatus?.().state !== 'CONNECTED') {
      throw new Error('protocol_v1_disconnected');
    }
    let snapshot;
    try {
      snapshot = verifySignedPublicSnapshot(result?.signedSnapshot, {
        publicKey: profile.snapshotPublicKeyPem,
        expectedEventCode: profile.eventCode,
        expectedKeyId: profile.snapshotKeyId,
      });
      validatePublicTournamentSnapshot(snapshot, { expectedEventCode: profile.eventCode });
    } catch {
      throw new Error('protocol_v1_snapshot_untrusted');
    }
    const cached = lastSnapshots.get(profile.eventCode);
    if (cached && snapshot.sourceVersion < cached.snapshot.sourceVersion) {
      throw new Error('protocol_v1_snapshot_rollback');
    }
    const refreshed = Object.freeze({
      snapshot,
      sha256: publicSnapshotSha256(snapshot),
      lastRefreshedAt: new Date().toISOString(),
      stale: false,
      source: 'protocol_v1_signed_snapshot',
    });
    lastSnapshots.set(profile.eventCode, refreshed);
    lastSnapshot = refreshed;
    return refreshed;
  }
  async function forwardReplay({ retry, replay, battleLog, submissionId, gameId = null, scoreMetrics, arenaId }) {
    if (!session || session.expiresAt <= Date.now()) { session = null; throw new Error('viewer_session_expired'); }
    if (replay && !battleLog && !scoreMetrics) {
      const root = getRoot(session.eventCode);
      const active = session;
      const payload = encodeReplaySubmissionPackage({replay:{filename:'battle.wowsreplay',bytes:replay.bytes},gameId});
      let response;
      if (retry) {
        const lookup = await fetchImpl(root+'/v1/receipt-status',{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
          headers:{authorization:'Bearer '+active.token,'content-type':'application/json'},
          body:JSON.stringify({eventCode:active.eventCode,submissionId,requestSha256:createHash('sha256').update(payload).digest('hex')})
        });
        if (session !== active || active.expiresAt <= Date.now()) throw Error('viewer_session_expired');
        if (lookup.ok) {
          const outcome = await boundedJson(lookup,8192);
          if (outcome.status !== 'pending') {
            validateReceipt(outcome);
            return outcome;
          }
        } else if (lookup.status !== 404) throw Error('receipt_lookup_failed');
      }
      response = await fetchImpl(root + '/v1/events/' + session.eventCode + '/replay-submissions',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(135000),
        headers:{authorization:'Bearer '+session.token,'content-type':'application/vnd.dwbot.replay-package',
          'x-dwbot-confirm-replay':'yes','x-dwbot-idempotency-key':submissionId,...(gameId?{'x-dwbot-occurrence-id':gameId}:{})},
        body:payload,
      });
      const result = await boundedJson(response,8192);
      if (!response.ok) throw Error('invalid_replay_receipt');
      validateReceipt(result);
      return result;
      function validateReceipt(result) {
        if (result.status !== 'replay_received' || result.submissionId !== submissionId ||
          result.gameId !== gameId || result.sha256 !== replay.sha256 || result.battleLogSha256 !== null ||
          !/^[a-f0-9-]{36}$/.test(result.recordId) || !Number.isFinite(Date.parse(result.receivedAt))) throw Error('invalid_replay_receipt');
      }
    }
    if (replay || battleLog || !scoreMetrics || Object.keys(scoreMetrics).length !== 1) throw Error('files_not_allowed');
    const [metric] = Object.keys(scoreMetrics);
    const activeRoot = getRoot(session.eventCode);
    if (!activeRoot) throw Error('event_feed_unavailable');
    const response = await fetchImpl(activeRoot + '/v1/measurements', {
      method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{authorization:'Bearer '+session.token,'content-type':'application/json'},
      body:JSON.stringify({eventCode:session.eventCode,submissionId,gameId,arenaId,metric,value:scoreMetrics[metric]}),
    });
    const result = await boundedJson(response, 8192);
    if (!response.ok) throw Object.assign(new Error(result.error || 'replay_upload_failed'), {
      status: response.status, retryAfter: response.headers.get('retry-after'),
      ...(response.status === 403 && scoreMetrics && isScoreRejection(result, submissionId, gameId) ? {
        scoreRejection: { status: result.status, error: result.error, submissionId, gameId },
      } : {}),
    });
    const receivedAt = typeof result.receivedAt === 'string' ? Date.parse(result.receivedAt) : NaN;
    if (result.submissionId !== submissionId || result.status !== 'score_received' || result.gameId !== gameId ||
        result.sha256 != null || result.battleLogSha256 != null || JSON.stringify(result.scoreMetrics) !== JSON.stringify(scoreMetrics) ||
        !Number.isFinite(receivedAt) || new Date(receivedAt).toISOString() !== result.receivedAt) throw new Error('replay_upload_receipt_invalid');
    return result;
  }
  async function forwardScreenshot({ bytes, filename, declaredMediaType, screenshotKind, privacyAcknowledged, uploadId, gameId = null, relatedSubmissionId }) {
    if (!session || session.expiresAt <= Date.now()) { session = null; throw new Error('viewer_session_expired'); }
    const policy = lastSnapshot?.snapshot?.view?.evidenceRequirements;
    const items = policy?.scope === 'per_occurrence_override' ? policy.occurrences?.find(g=>g.gameId===gameId)?.items : policy?.items;
    if (!privacyAcknowledged || !items?.some(item=>item.id===screenshotKind && item.status==='required')) throw Error('Required screenshot only');
    const activeRoot = getRoot(session.eventCode); if (!activeRoot) throw new Error('event_feed_unavailable');
    const response = await fetchImpl(activeRoot + '/v1/events/' + encodeURIComponent(session.eventCode) + '/screenshot-evidence', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45_000),
      headers: { authorization: 'Bearer ' + session.token, 'content-type':declaredMediaType,'x-dwbot-private-evidence-ack':'true',
        'x-dwbot-screenshot-kind': screenshotKind, 'x-dwbot-idempotency-key': uploadId,
        'x-dwbot-related-submission-id': relatedSubmissionId, ...(gameId?{'x-dwbot-occurrence-id':gameId}:{}) }, body: bytes,
    });
    const result = await boundedJson(response, 8192);
    if (!response.ok) throw Object.assign(new Error(result.error || 'screenshot_upload_failed'), { status: response.status });
    if (result.uploadId !== uploadId || result.status !== 'review_required' || result.sha256 !== createHash('sha256').update(bytes).digest('hex')) throw new Error('screenshot_upload_receipt_invalid');
    return result;
  }
  server = http.createServer({ headersTimeout: 15000, requestTimeout: 120000 }, async (request, response) => {
    response.setHeader('X-DWBOT-Trace-ID', randomUUID());
    const address = server.address(); const expectedHost = '127.0.0.1:' + address.port;
    const origin = 'http://' + expectedHost;
    const requestOrigin = request.headers.origin;
    if (String(request.headers.host || '').toLowerCase() !== expectedHost || (requestOrigin && requestOrigin !== origin)) { send(response, 421, { error: 'unexpected_host_or_origin' }); return; }
    let url;
    try { url = new URL(request.url || '/', origin); }
    catch { send(response, 400, { error: 'invalid_request_target' }); return; }
    if (url.origin !== origin || request.headers['sec-fetch-site'] === 'cross-site') { send(response, 403, { error: 'unexpected_host_or_origin' }); return; }
    const publicRead = url.pathname === '/api/config' || (url.pathname === '/api/snapshot' && !url.search);
    if (request.method === 'GET' && url.pathname.startsWith('/api/') && !publicRead &&
        !secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) {
      send(response, 403, { error: 'invalid_launch_session' }); return;
    }
    if (request.method==='POST' && url.pathname==='/api/open-game-file-locations') {
      if(requestOrigin!==origin || !secretMatches(request.headers['x-dwbot-viewer-launch-token'],launchToken)) {
        send(response,403,{error:'invalid_launch_session'});return;
      }
      try {
        const body=await readBody(request,64);
        if(url.search || !body || body.confirmed!==true || Object.keys(body).length!==1) {
          send(response,400,{error:'invalid_request'});return;
        }
        const result=await openGameFolders();
        send(response,200,{replays:result.replays===true,profile:result.profile===true});
      } catch(error){send(response,error.statusCode||503,{error:'game_folders_unavailable'});}
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/connection-check') {
      send(response, 200, { discord: await checkDiscordConnection() }); return;
    }
    if (request.method === 'GET' && (url.pathname === '/api/heartbeat' || (url.pathname === '/api/snapshot' && url.searchParams.get('cached') === '1'))) {
      const code = activeProfileCode;
      const previous = getProfile(code);
      if (previous && eventProfileStore?.readProfileChange) {
        try {
          const changed = await eventProfileStore.readProfileChange(code, previous.initialSnapshot?.signature);
          if (changed !== undefined && activeProfileCode === code && getProfile(code) === previous) {
            await closeProtocolV1Client();
            if (changed) profiles.set(code, changed);
            else { profiles.delete(code); activeProfileCode = null; session = null; }
            const snapshot = changed?.initialSnapshot?.snapshot;
            lastSnapshot = snapshot ? { snapshot, sha256: publicSnapshotSha256(snapshot), lastRefreshedAt: new Date().toISOString(), source: 'signed_discord_update', stale: true } : null;
            if (lastSnapshot) lastSnapshots.set(code, lastSnapshot);
            else lastSnapshots.delete(code);
          }
        } catch { send(response, 503, { error: 'reader_saved_snapshot_unavailable' }); return; }
      }
      const cached = lastSnapshots.get(activeProfileCode);
      const connected = Boolean(session && session.expiresAt > Date.now());
      const directStatus = protocolV1Status();
      const anyConnected = connected || directStatus.protocolV1Connected;
      const state = { viewerSessionActive: connected, replayUploadAvailable: connected && session.replayUploadAvailable === true, ...directStatus };
      if (url.pathname === '/api/heartbeat') send(response, 200, { ...state, ...(recoveryRevision ? { recoveryRevision } : {}), eventCode: activeProfileCode,
        sourceVersion: cached?.snapshot?.sourceVersion ?? null, lastRefreshedAt: cached?.lastRefreshedAt ?? null });
      else if (cached) send(response, 200, { ...cached, ...state, stale: !anyConnected || cached.stale,
        ...(!anyConnected ? { staleReason: directStatus.protocolV1State === 'REVOKED'
          ? 'protocol_v1_revoked' : directStatus.protocolV1Enabled && protocolV1Client
            ? 'protocol_v1_disconnected' : 'viewer_not_connected' } : {}) });
      else send(response, 404, { error: 'no_cached_snapshot' });
      return;
    }
    if (!PARTICIPANT_LIVE_GATEWAY_ENABLED && (url.pathname === '/api/exchange' || url.pathname === '/api/logout')) {
      send(response, 409, { error: 'participant_live_route_on_hold_use_discord_and_signed_updates' }); return;
    }
    const optedInReplayUpload = request.method === 'POST' && url.pathname === '/api/replay-submissions' &&
      session?.replayUploadAvailable === true;
    const optedInScreenshot = request.method === 'POST' && url.pathname === '/api/screenshot-evidence' &&
      session?.replayUploadAvailable && request.headers['x-dwbot-private-evidence-ack'] === 'true';
    if (isReadOnlyWriteRoute(url.pathname) && !optedInReplayUpload && !optedInScreenshot) {
      send(response, 409, { error: 'participant_write_operations_use_discord' }); return;
    }
    if (url.pathname === '/api/diagnostics/export' && request.method === 'GET') {
      try {
        if (!diagnosticsLogWriter?.directory) throw new Error('Reader diagnostics unavailable.');
        const events = await readParticipantDiagnosticHistory(diagnosticsLogWriter.directory);
        send(response, 200, { schemaVersion: 1, createdAt: new Date().toISOString(), participantViewerEvents: events });
      } catch { send(response, 503, { error: 'diagnostics_unavailable' }); }
      return;
    }
    if (url.pathname === '/api/diagnostics' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      const now = Date.now();
      while (diagnosticsRate.length && diagnosticsRate[0] <= now - 60_000) diagnosticsRate.shift();
      if (diagnosticsRate.length >= 30) { send(response, 429, { error: 'diagnostics_rate_limited' }); return; }
      try {
        const body = await readBody(request, 12 * 1024);
        if (!exactKeys(body, ['events']) || !Array.isArray(body.events) || body.events.length < 1 || body.events.length > 16) throw new Error('diagnostics_invalid');
        const records = body.events.map((event) => {
          if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('diagnostics_invalid');
          const keys = Object.keys(event).filter(key => key !== 'trace_id').sort().join(',');
          if (Object.hasOwn(event, 'trace_id') && (typeof event.trace_id !== 'string' ||
              !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(event.trace_id))) throw new Error('diagnostics_invalid');
          const hasError = keys === 'errorName,occurredAt,type';
          if ((!hasError && keys !== 'occurredAt,type') || !PARTICIPANT_DIAGNOSTIC_EVENT_TYPES.includes(event.type) ||
              (hasError && !['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AbortError', 'NetworkError', 'SecurityError', 'QuotaExceededError', 'NotFoundError'].includes(event.errorName))) throw new Error('diagnostics_invalid');
          const parsed = Date.parse(event.occurredAt);
          if (!Number.isFinite(parsed) || parsed > now + 60_000 || now - parsed > 7 * 24 * 60 * 60 * 1000) throw new Error('diagnostics_invalid');
          return { timestamp: new Date(parsed).toISOString(), event: event.type,
            ...(event.trace_id ? {trace_id: event.trace_id} : {}), ...(hasError ? { errorName: event.errorName } : {}) };
        });
        if (!diagnosticsLogWriter) { send(response, 503, { error: 'diagnostics_unavailable' }); return; }
        try {
          for (const record of records) {
            if (includeTraceDiagnostics) {
              record.trace_id ??= response.getHeader('X-DWBOT-Trace-ID');
              record.severity = /error|rejection|failed/.test(record.event) ? 'error' : record.event === 'offline' ? 'warn' : 'info';
            }
            await new Promise((resolve, reject) => diagnosticsLogWriter.stream.write(JSON.stringify(record) + '\n', (error) => error ? reject(error) : resolve()));
          }
        } catch {
          send(response, 503, { error: 'diagnostics_unavailable' }); return;
        }
        diagnosticsRate.push(now);
        send(response, 200, { accepted: records.length });
      } catch (error) {
        const statusCode = error?.statusCode || 400;
        send(response, statusCode, { error: statusCode === 413 ? 'diagnostics_too_large' : statusCode === 415 ? 'diagnostics_content_type_invalid' : 'diagnostics_invalid' });
      }
      return;
    }
    if (url.pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) { response.writeHead(302, { location: '/viewer', 'cache-control': 'no-store' }); response.end(); return; }
    if (url.pathname === '/api/config' && request.method === 'GET') { send(response, 200, { eventCode: activeProfileCode, eventPreconfigured: profiles.size === 1, signedUpdateAvailable: Boolean(getProfile()?.snapshotPublicKeyPem), hasInitialSnapshot: Boolean(lastSnapshots.get(activeProfileCode)), liveGatewayAvailable: PARTICIPANT_LIVE_GATEWAY_ENABLED && Boolean(getRoot()), viewerSessionActive: Boolean(session && session.expiresAt > Date.now()), readOnlyGateway: true, liveFeedAvailable: false, eventLibraryEnabled: true, ...protocolV1Status() }); return; }
    if (url.pathname === '/api/protocol-v1/pair' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      if (!protocolV1Enabled) { send(response, 409, { error: 'protocol_v1_disabled' }); return; }
      let candidate = null;
      let pairingAborted = false;
      let cleanupPromise = null;
      let cleanupFailed = false;
      const onResponseClose = () => {
        if (response.writableEnded) return;
        pairingAborted = true;
        if (candidate && protocolV1Client === candidate) {
          protocolV1Client = null;
          protocolV1State = 'DISCONNECTED';
          cleanupPromise = candidate.close();
          cleanupPromise.catch(() => { cleanupFailed = true; });
        }
      };
      response.once('close', onResponseClose);
      try {
        const body = await readBody(request, 12 * 1024);
        const safeIdentity = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
        const safePairValue = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{40,64}$/.test(value);
        if (!exactKeys(body, ['eventId', 'participantId', 'code', 'challenge']) ||
            !safeIdentity(body.eventId) || !safeIdentity(body.participantId) ||
            !safePairValue(body.code) || !safePairValue(body.challenge)) {
          send(response, 400, { error: 'protocol_v1_pairing_invalid' }); return;
        }
        const profile = getProfile();
        if (!profile?.gatewayUrl || !profile.snapshotPublicKeyPem || !profile.snapshotKeyId) {
          send(response, 409, { error: 'protocol_v1_profile_unavailable' }); return;
        }
        await clearActiveSession();
        if (pairingAborted) return;
        let nextClient;
        nextClient = protocolV1ClientFactory({
          gatewayUrl: profile.gatewayUrl,
          eventCode: profile.eventCode,
          eventId: body.eventId,
          participantId: body.participantId,
          inviteCode: body.code,
          challenge: body.challenge,
          snapshotPublicKeyPem: profile.snapshotPublicKeyPem,
          snapshotKeyId: profile.snapshotKeyId,
          fetchImpl,
          onState: (update) => {
            if (protocolV1Client === nextClient && update && typeof update.state === 'string') {
              protocolV1State = update.state;
            }
          },
        });
        if (!nextClient || typeof nextClient.connect !== 'function' ||
            typeof nextClient.sendHeartbeatPing !== 'function' ||
            typeof nextClient.requestSnapshot !== 'function' ||
            typeof nextClient.getStatus !== 'function' || typeof nextClient.close !== 'function') {
          throw new Error('protocol_v1_client_invalid');
        }
        candidate = nextClient;
        protocolV1Client = candidate;
        protocolV1State = 'CONNECTING';
        await candidate.connect();
        if (pairingAborted) throw new Error('protocol_v1_pair_aborted');
        const pairingState = candidate.getStatus().state;
        if (['PENDING_APPROVAL', 'SUSPENDED', 'RECONNECTING', 'CONNECTING', 'ROTATING'].includes(pairingState)) {
          send(response, 202, { eventCode: profile.eventCode, viewerSessionActive: false, ...protocolV1Status() });
          return;
        }
        await candidate.sendHeartbeatPing();
        if (pairingAborted) throw new Error('protocol_v1_pair_aborted');
        const refreshed = await refreshProtocolV1Snapshot();
        if (pairingAborted) throw new Error('protocol_v1_pair_aborted');
        send(response, 201, { eventCode: profile.eventCode, viewerSessionActive: false,
          ...protocolV1Status(), snapshot: refreshed.snapshot, sha256: refreshed.sha256,
          lastRefreshedAt: refreshed.lastRefreshedAt, stale: false, source: refreshed.source });
      } catch {
        if (pairingAborted) {
          if (cleanupPromise) {
            try { await cleanupPromise; } catch { cleanupFailed = true; }
          }
          if (cleanupFailed) protocolV1State = 'ERROR';
          return;
        }
        if (protocolV1Client === candidate) protocolV1Client = null;
        const failedState = candidate?.getStatus?.().state;
        try { await candidate?.close(); } catch { cleanupFailed = true; }
        protocolV1State = failedState === 'REVOKED' ? 'REVOKED' : 'ERROR';
        if (!response.destroyed) send(response, 502, { error: 'protocol_v1_pair_failed', ...protocolV1Status(),
          ...(cleanupFailed ? { cleanupFailed: true } : {}) });
      } finally {
        response.removeListener('close', onResponseClose);
      }
      return;
    }
    if (url.pathname === '/api/protocol-v1/disconnect' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      if (!protocolV1Enabled) { send(response, 409, { error: 'protocol_v1_disabled' }); return; }
      await clearActiveSession();
      send(response, 200, { disconnected: true, ...protocolV1Status() });
      return;
    }
    if (url.pathname === '/api/event-profiles' && request.method === 'GET') {
      send(response, 200, { activeEventCode: activeProfileCode, profiles: [...profiles.values()].map(safeProfile) }); return;
    }
    if (['/api/reader-recovery','/api/reader-recovery/export'].includes(url.pathname) && ['GET','POST'].includes(request.method)) {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      if (!eventProfileStore?.importRecovery) { send(response, 503, { error: 'reader_recovery_unavailable' }); return; }
      try {
        if (request.method === 'GET') {
          const result = url.pathname.endsWith('/export') ? await eventProfileStore.exportRecovery() : { ...await eventProfileStore.recoveryReport(), startupRecovery };
          send(response, 200, result); return;
        }
        if (url.pathname.endsWith('/export')) { send(response, 405, { error: 'method_not_allowed' }); return; }
        const body = await readBody(request, recoveryLimit + 128);
        if (!exactKeys(body, ['backup','trustNewProfiles']) || typeof body.trustNewProfiles !== 'boolean') throw new Error('reader_recovery_incompatible');
        const result = await eventProfileStore.importRecovery(body.backup, { trustNewProfiles: body.trustNewProfiles });
        for (const profile of await eventProfileStore.list()) {
          profiles.set(profile.eventCode, profile);
          if (profile.initialSnapshot) {
            const snapshot = profile.initialSnapshot.snapshot;
            const cached = lastSnapshots.get(profile.eventCode);
            const sha256 = publicSnapshotSha256(snapshot);
            if (cached && (cached.sha256 === sha256 || cached.snapshot.sourceVersion > snapshot.sourceVersion)) continue;
            lastSnapshots.set(profile.eventCode, Object.freeze({ snapshot, sha256,
              lastRefreshedAt: new Date().toISOString(), stale: true, source: 'signed_package_snapshot' }));
          }
        }
        activeProfileCode ||= profiles.keys().next().value || null;
        lastSnapshot = lastSnapshots.get(activeProfileCode) || null;
        send(response, 200, { ...result, activeEventCode: activeProfileCode });
      } catch (error) {
        const reason = /^reader_recovery_[a-z_]+$/.test(error.message) ? error.message : 'reader_recovery_invalid_or_conflicting';
        send(response, error.statusCode || 409, { error: reason });
      }
      return;
    }
    if (url.pathname === '/api/reader-backup-status' && request.method === 'GET') {
      try { send(response, 200, await eventProfileStore?.backupStatus?.() || { profileCount: profiles.size, lastGoodExists: false, lastGoodProfileCount: 0, lastGoodSavedAt: null }); }
      catch { send(response, 503, { error: 'reader_backup_status_unavailable' }); }
      return;
    }
    if (url.pathname === '/api/reader-save' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      try {
        if (typeof eventProfileStore?.saveCurrent !== 'function') throw new Error('reader_save_unavailable');
        const saved = await eventProfileStore.saveCurrent();
        send(response, 200, { saved: true, ...saved, savedAt: new Date().toISOString() });
      } catch { send(response, 409, { error: 'reader_settings_not_saved' }); }
      return;
    }
    if (url.pathname === '/api/reader-restore-last-good' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      try {
        if (typeof eventProfileStore?.restoreLastGood !== 'function') throw new Error('reader_restore_unavailable');
        const restored = await eventProfileStore.restoreLastGood();
        const saved = await eventProfileStore.list();
        profiles.clear();
        lastSnapshots.clear();
        for (const profile of saved) {
          const normalized = normalizeParticipantEventProfile(profile);
          profiles.set(normalized.eventCode, normalized);
          if (normalized.initialSnapshot) {
            const snapshot = verifySignedPublicSnapshot(normalized.initialSnapshot, { publicKey: normalized.snapshotPublicKeyPem, expectedEventCode: normalized.eventCode, expectedKeyId: normalized.snapshotKeyId });
            lastSnapshots.set(normalized.eventCode, Object.freeze({ snapshot, sha256: publicSnapshotSha256(snapshot), lastRefreshedAt: new Date().toISOString(), stale: true, source: 'signed_package_snapshot' }));
          }
        }
        await clearActiveSession();
        if (!profiles.has(activeProfileCode)) activeProfileCode = [...profiles.keys()][0] || null;
        lastSnapshot = activeProfileCode ? lastSnapshots.get(activeProfileCode) || null : null;
        send(response, 200, { restored: true, ...restored, activeEventCode: activeProfileCode, snapshot: lastSnapshot ? { ...lastSnapshot, stale: true, staleReason: 'viewer_not_connected' } : null });
      } catch { send(response, 409, { error: 'reader_last_good_unavailable' }); }
      return;
    }
    if (url.pathname === '/api/event-profiles' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      try {
        const body = await readBody(request, 340 * 1024);
        if (!exactKeys(body, ['profile', 'trustConfirmed']) || body.trustConfirmed !== true) throw new Error('profile_import_requires_trust_confirmation');
        const profile = normalizeParticipantEventProfile(body.profile);
        const prior = profiles.get(profile.eventCode);
        if (prior && JSON.stringify(prior) !== JSON.stringify(profile)) throw new Error('event_profile_conflict');
        if (!prior) {
          if (eventProfileStore) await eventProfileStore.add(profile);
          profiles.set(profile.eventCode, profile);
        }
        send(response, 201, { profile: safeProfile(profiles.get(profile.eventCode)) });
      } catch { send(response, 400, { error: 'event_profile_invalid_or_conflicting' }); }
      return;
    }
    if (url.pathname === '/api/select-event' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      try {
        const body = await readBody(request);
        if (!exactKeys(body, ['eventCode']) || !safeEventCode(body.eventCode) || !profiles.has(body.eventCode)) throw new Error('event_profile_not_found');
        await eventProfileStore?.selectEvent?.(body.eventCode);
        await clearActiveSession();
        activeProfileCode = body.eventCode;
        lastSnapshot = lastSnapshots.get(activeProfileCode) || null;
        send(response, 200, { activeEventCode: activeProfileCode, profile: safeProfile(getProfile()), snapshot: lastSnapshot ? { ...lastSnapshot, stale: true, staleReason: 'viewer_not_connected' } : null });
      } catch { send(response, 404, { error: 'event_profile_not_found' }); }
      return;
    }
    const profileDeleteMatch = /^\/api\/event-profiles\/([A-Z0-9][A-Z0-9_-]{0,39})$/.exec(url.pathname);
    if (profileDeleteMatch && request.method === 'DELETE') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      const code = profileDeleteMatch[1];
      if (!profiles.has(code)) { send(response, 404, { error: 'event_profile_not_found' }); return; }
      if (session?.eventCode === code || activeProfileCode === code) await clearActiveSession({ removeSnapshot: true });
      if (eventProfileStore) await eventProfileStore.remove(code);
      profiles.delete(code); lastSnapshots.delete(code);
      if (activeProfileCode === code) { activeProfileCode = [...profiles.keys()][0] || null; lastSnapshot = activeProfileCode ? lastSnapshots.get(activeProfileCode) || null : null; }
      send(response, 200, { removed: true, activeEventCode: activeProfileCode }); return;
    }
    const asset = ASSETS.get(url.pathname);
    if (asset && (request.method === 'GET' || request.method === 'HEAD')) {
      try {
        const content = await readFile(path.join(directory, asset[0]));
        let stylesheetHash = null;
        if (asset[0] === 'viewer.html' && content.includes('<style id="reader-package-style">')) {
          const css = (await readFile(path.join(directory, 'viewer.css'), 'utf8')).replace(/\r\n?/g, '\n');
          stylesheetHash = createHash('sha256').update(css).digest('base64');
        }
        send(response, 200, content, asset[1], stylesheetHash);
      }
      catch { send(response, 503, { error: 'viewer_asset_unavailable' }); }
      return;
    }
    if (PARTICIPANT_RESOURCES.has(url.pathname) && (request.method === 'GET' || request.method === 'HEAD')) {
      try { sendParticipantResource(response, await loadParticipantResource(url.pathname), request.method); }
      catch { send(response, 503, { error: 'participant_resource_unavailable' }); }
      return;
    }
    if (url.pathname === '/api/import-signed-update' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      try {
        const body = await readBody(request, signedSnapshotLimits().maxCompactChars + 64);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !['envelope', 'compactText'].includes(Object.keys(body)[0])) throw new Error('signed_update_invalid');
        const transfer = typeof body.compactText === 'string' ? decodeCompactPublicSnapshot(body.compactText) : body.envelope;
        const incomingCode = transfer?.schemaVersion === 3 ? transfer.eventCode : transfer?.snapshot?.event?.eventCode;
        const profile = getProfile(incomingCode);
        if (!profile?.snapshotPublicKeyPem) throw new Error('signed_update_not_configured');
        const priorEnvelope = profile.initialSnapshot || null;
        const envelope = expandSignedSnapshotTransfer(transfer, priorEnvelope);
        const snapshot = verifySignedPublicSnapshot(envelope, { publicKey: profile.snapshotPublicKeyPem, expectedEventCode: incomingCode, expectedKeyId: profile.snapshotKeyId });
        if (priorEnvelope && snapshot.sourceVersion < priorEnvelope.snapshot.sourceVersion) throw Object.assign(new Error('signed_update_stale'), { status: 409 });
        const priorSequence = Number.isSafeInteger(priorEnvelope?.updateSequence) ? priorEnvelope.updateSequence : null;
        const incomingSequence = Number.isSafeInteger(envelope?.updateSequence) ? envelope.updateSequence : null;
        const sameUpdate = priorEnvelope?.signature === envelope.signature;
        if (priorEnvelope && incomingSequence === null && !sameUpdate) throw Object.assign(new Error('signed_update_stale'), { status: 409 });
        if (priorSequence !== null && (incomingSequence === null || incomingSequence < priorSequence)) throw Object.assign(new Error('signed_update_stale'), { status: 409 });
        if (priorSequence !== null && incomingSequence === priorSequence && !sameUpdate) throw Object.assign(new Error('signed_update_sequence_conflict'), { status: 409 });
        if (priorSequence === null && priorEnvelope && incomingSequence !== null) {
          const previousTime = Date.parse(priorEnvelope.snapshot?.dataAsOf || '');
          const incomingTime = Date.parse(snapshot.dataAsOf || '');
          if (!Number.isFinite(previousTime) || !Number.isFinite(incomingTime) ||
              (incomingTime < previousTime && snapshot.sourceVersion <= priorEnvelope.snapshot.sourceVersion)) {
            throw Object.assign(new Error('signed_update_stale'), { status: 409 });
          }
        }
        if (sameUpdate) {
          await clearActiveSession();
          activeProfileCode = incomingCode;
          lastSnapshot = lastSnapshots.get(incomingCode) || Object.freeze({ snapshot, sha256: publicSnapshotSha256(snapshot), lastRefreshedAt: new Date().toISOString(), stale: false, source: 'signed_discord_update' });
          lastSnapshots.set(incomingCode, lastSnapshot);
          send(response, 200, { snapshot: lastSnapshot.snapshot, updateSequence: incomingSequence, lastRefreshedAt: lastSnapshot.lastRefreshedAt, source: lastSnapshot.source || 'signed_discord_update', reused: true });
          return;
        }
        const updatedProfile = typeof eventProfileStore?.setInitialSnapshot === 'function'
          ? await eventProfileStore.setInitialSnapshot(incomingCode, envelope)
          : normalizeParticipantEventProfile({ ...profile, initialSnapshot: envelope });
        profiles.set(incomingCode, updatedProfile);
        await clearActiveSession();
        activeProfileCode = incomingCode;
        const importedAt = new Date().toISOString();
        lastSnapshot = Object.freeze({ snapshot, sha256: publicSnapshotSha256(snapshot), lastRefreshedAt: importedAt, stale: false, source: 'signed_discord_update' });
        lastSnapshots.set(activeProfileCode, lastSnapshot);
        send(response, 200, { snapshot, updateSequence: incomingSequence, lastRefreshedAt: importedAt, source: 'signed_discord_update' });
      } catch (error) { send(response, error?.status === 409 ? 409 : 400, { error: error?.status === 409 ? error.message : 'signed_update_invalid_or_untrusted' }); }
      return;
    }
    if (url.pathname === '/api/registration-requests' && request.method === 'POST') {
      if (!PARTICIPANT_LIVE_GATEWAY_ENABLED || !secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) {
        send(response,403,{error:'registration_disabled'}); return;
      }
      try {
        const body = await readBody(request);
        if (!exactKeys(body,['eventCode','name','realm']) || !safeEventCode(body.eventCode) ||
            typeof body.name !== 'string' || !/^[a-zA-Z0-9_]{1,40}$/.test(body.name) ||
            !['NA','EU','ASIA'].includes(body.realm)) {
          send(response,400,{error:'invalid_registration'}); return;
        }
        const target = getRoot(body.eventCode);
        if (!target) { send(response,404,{error:'event_gateway_not_configured'}); return; }
        const reply = await feedRequest(target + '/v1/registration-requests', {
          method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)});
        if (reply.status !== 'received') throw new Error('Registration unavailable');
        send(response,202,{status:'received'});
      } catch { send(response,502,{error:'registration_unavailable'}); }
      return;
    }
    if (url.pathname === '/api/exchange' && request.method === 'POST') {
      if (!PARTICIPANT_LIVE_GATEWAY_ENABLED) { send(response, 409, { error: 'live_gateway_on_hold_use_signed_discord_update' }); return; }
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      try {
        const body = await readBody(request);
        if (!exactKeys(body, ['eventCode', 'code']) || !safeEventCode(body.eventCode) || typeof body.code !== 'string' || !/^[A-Za-z0-9_-]{20,64}$/.test(body.code)) { send(response, 400, { error: 'invalid_viewer_code' }); return; }
        let profile = getProfile(body.eventCode);
        // A standalone package without a preselected event binds its configured gateway
        // to the first accepted event for this process.
        if (!profile && profiles.size === 0 && root) {
          profile = eventProfileStore
            ? normalizeParticipantEventProfile({ schemaVersion: 1, eventCode: body.eventCode, displayName: body.eventCode, gatewayUrl: root, manifestVersion: 1 })
            : Object.freeze({ schemaVersion: 1, eventCode: body.eventCode, displayName: body.eventCode, gatewayUrl: root, manifestVersion: 1 });
          if (eventProfileStore) await eventProfileStore.add(profile);
          profiles.set(body.eventCode, profile);
        }
        if (!profile && configuredEventCode && body.eventCode !== configuredEventCode) { send(response, 409, { error: 'event_code_mismatch' }); return; }
        if (!profile?.gatewayUrl) { send(response, 404, { error: 'event_gateway_not_configured' }); return; }
        const selectedRoot = getRoot(body.eventCode);
        const exchanged = await feedRequest(selectedRoot + '/v1/viewer-sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        if (exchanged.eventCode !== body.eventCode || typeof exchanged.token !== 'string' || exchanged.token.length < 32 || !Number.isSafeInteger(exchanged.expiresAt)) { send(response, 502, { error: 'feed_session_invalid' }); return; }
        await clearActiveSession();
        activeProfileCode = body.eventCode;
        session = { eventCode: exchanged.eventCode, token: exchanged.token, expiresAt: exchanged.expiresAt,
          replayUploadAvailable: exchanged.replayUploadAvailable === true };
        lastSnapshot = null;
        let initial = null;
        try { initial = await refreshSnapshot(); } catch {}
        send(response, 201, { eventCode: session.eventCode, expiresAt: session.expiresAt, viewerSessionActive: Boolean(session && session.expiresAt > Date.now()), replayUploadAvailable: session.replayUploadAvailable, snapshot: initial?.snapshot || null, sha256: initial?.sha256 || null,
          lastRefreshedAt: initial?.lastRefreshedAt || null, stale: Boolean(initial?.stale), source: initial?.source || null, staleReason: initial?.staleReason || null, cachePersisted: initial?.cachePersisted === true });
      } catch (error) { send(response, error.status || error.statusCode || 502, { error: error.status === 403 ? 'viewer_code_invalid_or_expired' : 'feed_unavailable' }); }
      return;
    }
    if (url.pathname === '/api/snapshot' && request.method === 'GET') {
      if (session && session.expiresAt <= Date.now()) session = null;
      if (protocolV1Client) {
        const directStatus = protocolV1Status();
        if (directStatus.protocolV1Connected) {
          try {
            const refreshed = await refreshProtocolV1Snapshot();
            send(response, 200, { ...refreshed, viewerSessionActive: false, replayUploadAvailable: false,
              ...protocolV1Status() });
          } catch {
            const cached = lastSnapshots.get(activeProfileCode);
            if (cached) send(response, 200, { ...cached, viewerSessionActive: false, replayUploadAvailable: false,
              stale: true, staleReason: protocolV1Status().protocolV1State === 'REVOKED'
                ? 'protocol_v1_revoked' : 'protocol_v1_disconnected', ...protocolV1Status() });
            else send(response, 502, { error: 'protocol_v1_snapshot_unavailable', ...protocolV1Status() });
          }
          return;
        }
        const cached = lastSnapshots.get(activeProfileCode);
        if (cached) {
          send(response, 200, { ...cached, viewerSessionActive: false, replayUploadAvailable: false, stale: true,
            staleReason: directStatus.protocolV1State === 'REVOKED' ? 'protocol_v1_revoked' : 'protocol_v1_disconnected',
            ...directStatus });
          return;
        }
        send(response, 502, { error: 'protocol_v1_disconnected', ...directStatus });
        return;
      }
      lastSnapshot = lastSnapshots.get(activeProfileCode) || null;
      if (!session && lastSnapshot) { send(response, 200, { ...lastSnapshot, viewerSessionActive: false, stale: true, staleReason: 'viewer_not_connected' }); return; }
      if (!session) { send(response, 401, { error: 'viewer_sign_in_required' }); return; }
      try { const snapshot = await refreshSnapshot(); send(response, 200, { ...snapshot, viewerSessionActive: Boolean(session && session.expiresAt > Date.now()), replayUploadAvailable: session?.replayUploadAvailable === true }); }
      catch (error) {
        const expired = !session || session.expiresAt <= Date.now() || error?.message === 'viewer_session_expired' || [401, 403].includes(error?.status);
        send(response, expired ? 401 : 502, { error: expired ? 'viewer_session_expired' : 'feed_snapshot_unavailable' });
      }
      return;
    }
    if (['/api/reader-manual-metrics','/api/reader-corrections'].includes(url.pathname) && request.method==='POST') {
      if(!secretMatches(request.headers['x-dwbot-viewer-launch-token'],launchToken)){
        send(response,403,{error:'invalid_launch_session'});return;
      }
      const active=session;
      if(!active||active.expiresAt<=Date.now()){send(response,401,{error:'viewer_session_expired'});return;}
      if(!active.replayUploadAvailable){send(response,409,{error:'read_only_gateway'});return;}
      try{
        const data=await readBody(request,8192);
        const correction=url.pathname.endsWith('corrections');
        const keys=['eventCode','submissionId','retryKey'];
        const numeric=v=>Number.isFinite(v)&&Math.abs(v)<=Number.MAX_SAFE_INTEGER;
        const valid=correction ?
          exactKeys(data,[...keys,'fieldName','correctedValue','confirmed'])&&data.confirmed===true&&
          ['credits','freeXp','xp','damage','kills'].includes(data.fieldName)&&Number.isSafeInteger(data.correctedValue)&&data.correctedValue>=0 :
          exactKeys(data,keys)||(exactKeys(data,[...keys,'values','confirmed'])&&data.confirmed===true&&
            data.values&&typeof data.values==='object'&&!Array.isArray(data.values)&&Object.keys(data.values).length>0&&
            Object.entries(data.values).every(([k,v])=>/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(k)&&
              (numeric(v)||(exactKeys(v,['earned','total'])&&numeric(v.earned)&&numeric(v.total)&&v.earned>=0&&v.earned<=v.total))));
        if(!valid||active!==session||active.eventCode!==data.eventCode||
          typeof data.submissionId!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(data.submissionId)||
          typeof data.retryKey!=='string'||!/^[a-zA-Z0-9_-]{16,100}$/.test(data.retryKey)){
          send(response,400,{error:'invalid_measurement'});return;
        }
        const result=await feedRequest(getRoot(active.eventCode)+(correction?'/v1/corrections':'/v1/manual-metrics'),{
          method:'POST',headers:{authorization:'Bearer '+active.token,'content-type':'application/json'},body:JSON.stringify(data)});
        if(session!==active||active.expiresAt<=Date.now()){send(response,401,{error:'viewer_session_expired'});return;}
        send(response,200,result);
      }catch(error){send(response,[400,401,403,409].includes(error.status)?error.status:502,{error:'measurement_unavailable'});}
      return;
    }
    if (url.pathname==='/api/reader-match-reports' && request.method==='POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'],launchToken)) {
        send(response,403,{error:'invalid_launch_session'});return;
      }
      const active=session;
      if (!active || active.expiresAt<=Date.now()) {send(response,401,{error:'viewer_session_expired'});return;}
      try {
        const data=matchRequest(await readBody(request,8192));
        if (!data || session!==active || active.eventCode!==data.eventCode || active.expiresAt<=Date.now()) {
          send(response,400,{error:'invalid_match_request'});return;
        }
        const result=await feedRequest(getRoot(active.eventCode)+'/v1/match-reports',{method:'POST',
          headers:{authorization:'Bearer '+active.token,'content-type':'application/json'},body:JSON.stringify(data)});
        if (session!==active || active.expiresAt<=Date.now()) {send(response,401,{error:'viewer_session_expired'});return;}
        send(response,200,result);
      }catch{send(response,502,{error:'match_reports_unavailable'});}
      return;
    }
    if (['/api/reader-messages','/api/reader-submissions'].includes(url.pathname) && request.method === 'POST') {
      const history=url.pathname==='/api/reader-submissions';
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'],launchToken)) {
        send(response,403,{error:'invalid_launch_session'}); return;
      }
      const active=session;
      if(!active || active.expiresAt<=Date.now()){send(response,401,{error:'viewer_session_expired'});return;}
      try {
        const data=await readBody(request,8192);
        const fields=['eventCode','kind','content','retryKey'];
        if(data?.kind==='appeal')fields.push('reference');
        const validRead=exactKeys(data,['eventCode']) || (exactKeys(data,['eventCode','before']) &&
          (history ? typeof data.before==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(data.before) :
          Array.isArray(data.before)&&data.before.length===2&&data.before.every(n=>Number.isSafeInteger(n)&&n>=0)));
        const validWrite=!history&&exactKeys(data,fields)&&['support','chat','discord','appeal'].includes(data.kind)&&
          typeof data.content==='string'&&data.content.trim()&&data.content.length<=1200&&
          typeof data.retryKey==='string'&&/^[a-zA-Z0-9_-]{16,80}$/.test(data.retryKey)&&
          (data.kind!=='appeal'||(typeof data.reference==='string'&&data.reference.length<=100))&&
          !/\[SysMessagesFactory\]|\[BattleReplay\]|['"]arenaUniqueID['"]\s*:|['"]type['"]\s*:\s*['"]BattleResults['"]/i.test(data.content+' '+(data.reference||''));
        if(session!==active||active.eventCode!==data?.eventCode||(!validRead&&!validWrite)){
          send(response,400,{error:'invalid_message'});return;
        }
        const result=await feedRequest(getRoot(active.eventCode)+(history?'/v1/my-submissions':'/v1/messages'),{method:'POST',
          headers:{authorization:'Bearer '+active.token,'content-type':'application/json'},body:JSON.stringify(data)});
        if(session!==active||active.expiresAt<=Date.now()){send(response,401,{error:'viewer_session_expired'});return;}
        send(response,200,result);
      }catch{send(response,502,{error:'messages_unavailable'});}
      return;
    }
    if (url.pathname === '/api/participant-operations/capabilities' && request.method === 'GET') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      if (!session || session.expiresAt <= Date.now()) { session = null; send(response, 401, { error: 'viewer_session_expired' }); return; }
      if (activeProfileIsReadOnlyGateway()) { send(response, 200, { operations: [], readOnlyGateway: true }); return; }
      try {
        const body = await feedRequest(getRoot(session.eventCode) + '/v1/events/' + encodeURIComponent(session.eventCode) + '/participant-operations/capabilities', {
          method: 'GET', headers: { authorization: 'Bearer ' + session.token },
        });
        if (!Array.isArray(body.operations) || body.operations.length > 10 || body.operations.some((item) => !['send-tournament-chat', 'submit-support-request', 'correct-own-submission-field', 'submit-manual-reward-values', 'get-my-submission-status'].includes(item)) || new Set(body.operations).size !== body.operations.length) { send(response, 502, { error: 'participant_operation_manifest_invalid' }); return; }
        send(response, 200, { operations: body.operations });
      } catch { send(response, 200, { operations: [] }); }
      return;
    }
    if (url.pathname === '/api/participant-operations' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      if (!session || session.expiresAt <= Date.now()) { session = null; send(response, 401, { error: 'viewer_session_expired' }); return; }
      if (activeProfileIsReadOnlyGateway()) { send(response, 409, { error: 'read_only_gateway' }); return; }
      try {
        const envelope = validateParticipantOperationEnvelope(await readBody(request, 8192));
        const body = await feedRequest(getRoot(session.eventCode) + '/v1/events/' + encodeURIComponent(session.eventCode) + '/participant-operations', {
          method: 'POST', headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' }, body: JSON.stringify(envelope),
        });
        if (typeof body.requestId !== 'string' || !/^act_[A-Fa-f0-9]{32}$/.test(body.requestId) ||
            !['waiting_for_owner', 'processing', 'completed', 'declined', 'cancelled'].includes(body.status) || !Number.isSafeInteger(body.expiresAt)) {
          send(response, 502, { error: 'participant_operation_receipt_invalid' }); return;
        }
        send(response, 202, { requestId: body.requestId, status: body.status, expiresAt: body.expiresAt });
      } catch (error) {
        const status = error.status || error.statusCode || 400;
        const code = status === 401 || status === 403 ? 'participant_action_not_authorized' : status === 429 ? 'participant_operation_rate_limited' :
          status === 503 ? 'participant_operations_unavailable' : status === 409 ? 'participant_operation_conflict' : 'participant_operation_failed';
        send(response, status, { error: code });
      }
      return;
    }
    const participantOperationStatusMatch = /^\/api\/participant-operations\/(act_[A-Fa-f0-9]{32})$/.exec(url.pathname);
    if (participantOperationStatusMatch && request.method === 'GET') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      if (!session || session.expiresAt <= Date.now()) { session = null; send(response, 401, { error: 'viewer_session_expired' }); return; }
      if (activeProfileIsReadOnlyGateway()) { send(response, 409, { error: 'read_only_gateway' }); return; }
      try {
        const body = await feedRequest(getRoot(session.eventCode) + '/v1/events/' + encodeURIComponent(session.eventCode) + '/participant-operations/' + encodeURIComponent(participantOperationStatusMatch[1]), {
          method: 'GET', headers: { authorization: 'Bearer ' + session.token },
        });
        if (body.requestId !== participantOperationStatusMatch[1] || !['waiting_for_owner', 'processing', 'completed', 'declined', 'cancelled'].includes(body.status) || !Number.isSafeInteger(body.expiresAt) ||
            (body.result !== null && (typeof body.result !== 'object' || Array.isArray(body.result)))) { send(response, 502, { error: 'participant_operation_receipt_invalid' }); return; }
        send(response, 200, { requestId: body.requestId, status: body.status, result: body.result, expiresAt: body.expiresAt });
      } catch (error) {
        const status = error.status || 502;
        send(response, status === 404 ? 404 : status === 403 ? 403 : 503, { error: status === 404 ? 'participant_operation_not_found' : 'participant_operation_status_unavailable' });
      }
      return;
    }
    const participantOperationCancelMatch = /^\/api\/participant-operations\/(act_[A-Fa-f0-9]{32})\/cancel$/.exec(url.pathname);
    if (participantOperationCancelMatch && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      if (!session || session.expiresAt <= Date.now()) { session = null; send(response, 401, { error: 'viewer_session_expired' }); return; }
      if (activeProfileIsReadOnlyGateway()) { send(response, 409, { error: 'read_only_gateway' }); return; }
      try {
        const result = await feedRequest(getRoot(session.eventCode) + '/v1/events/' + encodeURIComponent(session.eventCode) + '/participant-operations/' + encodeURIComponent(participantOperationCancelMatch[1]) + '/cancel', {
          method: 'POST', headers: { authorization: 'Bearer ' + session.token },
        });
        if (typeof result.cancelled !== 'boolean' || !['cancelled', 'processing', 'completed', 'declined', 'not_found'].includes(result.status)) { send(response, 502, { error: 'participant_operation_cancel_invalid' }); return; }
        send(response, 200, result);
      } catch (error) {
        const status = error.status || 502;
        send(response, status === 404 ? 404 : status === 403 ? 403 : 503, { error: status === 404 ? 'participant_operation_not_found' : 'participant_operation_cancel_unavailable' });
      }
      return;
    }
    const replayCancellationMatch = /^\/api\/replay-submissions\/([A-Za-z0-9_-]{16,100})$/.exec(url.pathname);
    const pendingReplayList = url.pathname === '/api/replay-submissions/pending';
    if (request.method === 'GET' && (pendingReplayList || replayCancellationMatch)) {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      const recoverySession = session;
      if (!recoverySession || recoverySession.expiresAt <= Date.now()) { send(response, 401, { error: 'viewer_session_expired' }); return; }
      if (request.headers['x-dwbot-event-code'] !== recoverySession.eventCode) { send(response, 409, { error: 'event_code_mismatch' }); return; }
      if (!replayOutbox) { send(response, 404, { error: 'replay_outbox_unavailable' }); return; }
      try {
        const eventCode = recoverySession.eventCode;
        const result = pendingReplayList
          ? { items: await replayOutbox.listPending({ eventCode }) }
          : await replayOutbox.readPackage({ eventCode, submissionId: replayCancellationMatch[1] });
        if (session !== recoverySession || recoverySession.expiresAt <= Date.now()) { send(response, 401, { error: 'viewer_session_expired' }); return; }
        if (!result) send(response, 404, { error: 'replay_outbox_item_not_found' });
        else send(response, 200, result, pendingReplayList ? undefined : 'application/vnd.dwbot.replay-package');
      } catch (error) {
        send(response, error?.statusCode === 409 ? 409 : 503,
          { error: error?.statusCode === 409 ? 'raw_battle_log_disallowed' : 'replay_outbox_unavailable' });
      }
      return;
    }
    if (replayCancellationMatch && request.method === 'DELETE') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      if (!session || session.expiresAt <= Date.now()) { session = null; send(response, 401, { error: 'viewer_session_expired' }); return; }
      if (!replayOutbox) { send(response, 404, { error: 'replay_outbox_item_not_found' }); return; }
      try {
        const result = await replayOutbox.clearPending({ eventCode: session.eventCode, submissionId: replayCancellationMatch[1] });
        if (result.state === 'confirmed') { send(response, 409, { error: 'replay_already_confirmed', receipt: result.receipt }); return; }
        send(response, result.state === 'missing' ? 404 : 200, { state: result.state });
      } catch (error) { send(response, error.statusCode || 503, { error: error.message || 'replay_outbox_unavailable' }); }
      return;
    }
    if (url.pathname === '/api/replay-submissions' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      if (!session || session.expiresAt <= Date.now()) { session = null; send(response, 401, { error: 'viewer_session_expired' }); return; }
      const uploadSession = session;
      if (!uploadSession.replayUploadAvailable) { send(response, 409, { error: 'read_only_gateway' }); return; }
      if (request.headers['x-dwbot-event-code'] !== uploadSession.eventCode) { send(response, 409, { error: 'event_code_mismatch' }); return; }
      const submissionId = request.headers['x-dwbot-idempotency-key'];
      if (typeof submissionId !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(submissionId)) { send(response, 400, { error: 'invalid_submission_id' }); return; }
      let forwarding = false;
      try {
        const bytes = await readReplayBody(request, maxReplayBytes);
        const { replay, battleLog, gameId, scoreMetrics, arenaId } = decodeReplaySubmissionPackage({ bytes, maxReplayBytes, maxBattleLogBytes, rejectRawLog: true, allowScoreMetrics: true });
        if (battleLog || (replay ? scoreMetrics || request.headers['x-dwbot-confirm-replay'] !== 'yes' : !scoreMetrics || !arenaId)) { send(response,415,{error:'files_not_allowed'}); return; }
        const requestedGameId=String(request.headers['x-dwbot-occurrence-id']||'')||null;
        if(gameId!==requestedGameId)throw Object.assign(new Error('occurrence_mismatch'),{statusCode:400});
        if (session !== uploadSession) { send(response, 401, { error: 'viewer_session_expired' }); return; }
        const outboxKey = { eventCode: uploadSession.eventCode, submissionId };
        const existingOutboxItem = replayOutbox ? await replayOutbox.lookup(outboxKey) : null;
        const recoveryConsented = request.headers['x-dwbot-recovery-consent'] === 'true';
        const diskOutbox = replayOutbox && (recoveryConsented || existingOutboxItem) ? replayOutbox : null;
        const queued = diskOutbox ? await diskOutbox.enqueue({ ...outboxKey, bytes }) : null;
        if (queued?.state === 'cancelled') { send(response, 409, { error: 'replay_submission_cancelled' }); return; }
        if (queued?.state === 'rejected') {
          if (!scoreMetrics || !isScoreRejection(queued.rejection, submissionId, gameId)) throw Object.assign(new Error('replay_outbox_corrupt'), { statusCode: 503 });
          send(response, 403, queued.rejection); return;
        }
        if (queued?.state === 'confirmed') {
          await eventProfileStore?.recordRecoveryReceipt?.(uploadSession.eventCode, queued.receipt);
          send(response, 202, { ...queued.receipt, duplicate: true }); return;
        }
        const pendingQueue = replayOutbox ? await replayOutbox.listPending({ eventCode: uploadSession.eventCode }) : [];
        if (pendingQueue.length && pendingQueue[0].submissionId !== submissionId) {
          response.setHeader('retry-after', '2');
          send(response, 429, { error: 'replay_upload_queued' });
          return;
        }
        if (diskOutbox && !pendingQueue.length) throw Object.assign(new Error('replay_outbox_claim_missing'), { statusCode: 503 });
        forwarding = true;
        let receipt;
        try { receipt = await forwardReplay({ retry:Boolean(existingOutboxItem) || request.headers['x-dwbot-retry'] === 'yes', replay, battleLog, submissionId, gameId, scoreMetrics, arenaId }); }
        catch (error) {
          if (!error.scoreRejection) throw error;
          if (diskOutbox) {
            try { await diskOutbox.saveRejection({ ...outboxKey, sha256: queued.sha256, rejection: error.scoreRejection }); }
            catch { send(response, 409, { error: 'replay_delivery_unconfirmed' }); return; }
          }
          send(response, 403, error.scoreRejection); return;
        }
        if (diskOutbox) await diskOutbox.saveReceipt({ eventCode: uploadSession.eventCode, submissionId, sha256: queued.sha256, receipt });
        await eventProfileStore?.recordRecoveryReceipt?.(uploadSession.eventCode, receipt);
        send(response, 202, receipt);
      } catch (error) {
        const status = error.status || error.statusCode || (error.message === 'viewer_session_expired' ? 401 : forwarding ? 502 : 400);
        const code = status === 400 && error.code === 'raw_battle_log_disallowed' ? error.code :
          status === 413 ? 'request_too_large' : status === 415 ? 'unsupported_media_type' :
          status === 429 && error.message === 'replay_outbox_full' ? 'replay_outbox_full' :
          status === 429 ? 'replay_upload_rate_limited' : status === 503 ? 'replay_upload_unavailable' :
            status === 401 ? 'viewer_session_expired' :
          status === 409 && ['submission_id_conflict', 'replay_delivery_unconfirmed', 'replay_submission_cancelled'].includes(error.message) ? error.message : 'replay_upload_failed';
        if (status === 429) response.setHeader('retry-after', /^\d{1,9}$/.test(error.retryAfter || '') ? error.retryAfter : '30');
        send(response, status, { error: code });
      }
      return;
    }
    if (url.pathname === '/api/screenshot-evidence' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      if (!session || session.expiresAt <= Date.now()) { session = null; send(response, 401, { error: 'viewer_session_expired' }); return; }
      if (!optedInScreenshot) { send(response,409,{error:'read_only_gateway'}); return; }
      try {
        const kind = String(request.headers['x-dwbot-screenshot-kind'] || '');
        const gameId=String(request.headers['x-dwbot-occurrence-id']||'')||null;
        const relatedSubmissionId=String(request.headers['x-dwbot-related-submission-id']||'');
        const uploadId = String(request.headers['x-dwbot-idempotency-key'] || '');
        if (!/^[A-Za-z0-9_-]{16,100}$/.test(uploadId)) throw Object.assign(new Error(), { statusCode: 400 });
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/octet-stream') throw Object.assign(new Error(), { statusCode: 415 });
        const chunks = []; let total = 0;
        for await (const chunk of request) { total += chunk.length; if (total > maxScreenshotBytes) throw Object.assign(new Error(), { statusCode: 413 }); chunks.push(chunk); }
        const bytes = Buffer.concat(chunks, total);
        let filename = '';
        try { filename = decodeURIComponent(String(request.headers['x-dwbot-filename'] || '')); } catch { throw Object.assign(new Error(), { statusCode: 400 }); }
        const mediaType = String(request.headers['x-dwbot-media-type'] || '').toLowerCase();
        const privacyAcknowledged = request.headers['x-dwbot-private-evidence-ack'] === 'true';
        const image = validateImageUpload({ bytes, filename, declaredMediaType: mediaType, maxBytes: maxScreenshotBytes });
        const receipt = await forwardScreenshot({ bytes: image.bytes, filename: image.filename, declaredMediaType: mediaType,
          screenshotKind: kind, privacyAcknowledged, uploadId, gameId, relatedSubmissionId });
        send(response, 202, { ...receipt, filename: image.filename, byteLength: image.byteLength, screenshotKind: kind });
      } catch (error) {
        const status = error.status || error.statusCode || 400;
        const code = status === 413 ? 'request_too_large' : status === 415 ? 'unsupported_media_type' : status === 401 ? 'viewer_session_expired' :
          status === 403 ? 'screenshot_not_allowed' : status === 429 ? 'screenshot_upload_rate_limited' : 'screenshot_upload_failed';
        send(response, status, { error: code });
      }
      return;
    }
    if (url.pathname === '/api/logout' && request.method === 'POST') {
      if (!secretMatches(request.headers['x-dwbot-viewer-launch-token'], launchToken)) { send(response, 403, { error: 'invalid_launch_session' }); return; }
      await clearActiveSession({ removeSnapshot: true });
      send(response, 200, { signedOut: true, viewerSessionActive: false }); return;
    }
    send(response, 404, { error: 'not_found' });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); }); });
  const address = server.address(); const origin = `http://127.0.0.1:${address.port}`;
  let closed = false;
  return Object.freeze({ address, origin, url: origin + '/viewer', launchUrl: origin + '/viewer#launch=' + launchToken,
    close: async () => {
      if (closed) return;
      closed = true;
      try { await closeProtocolV1Client(); }
      finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        await diagnosticsLogWriter?.close?.();
      }
    } });
}
