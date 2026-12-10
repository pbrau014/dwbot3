import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { startParticipantViewer } from '../src/participant-viewer/server.js';
import { publicSnapshotSha256, validatePublicTournamentSnapshot } from '../src/feed/public-feed-contract.js';
import { createSignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
import { decodeReplaySubmissionPackage } from '../src/domain/replay-submission-package.js';
import { createParticipantEventProfileStore } from '../src/participant-viewer/event-profile-store.js';
import { createParticipantReplayDiskOutbox } from '../src/participant-viewer/replay-upload-outbox.js';
import { buildReplayUpload } from '../src/participant-viewer/evidence-recovery.js';

const eventCode = 'UIREPLAY_TEST';
const viewerCode = 'synthetic-viewer-code-000001';
const scoreOnlyMode = process.argv.includes('--score-only');
const unrelatedLogMarker = 'PRIVATE_UNRELATED_LOG_CONTENT';
const redirectPort = Number(process.env.DWBOT_MANUAL_READER_TEST_PORT || 47831);
const snapshot = {
  schemaVersion: 4,
  view: { pageIds: ['event_overview', 'standings'], publicFieldIds: ['event_name', 'event_status', 'overall_standing', 'player_display_name', 'total_score'],
    evidenceRequirements: { scope: 'tournament_wide', items: [
      { id: 'personal_score', status: 'optional' }, { id: 'team_score', status: 'optional' },
      { id: 'detailed_report', status: 'optional' }, { id: 'credits_xp', status: 'optional' },
      { id: 'replay', status: scoreOnlyMode ? 'not_collected' : 'required' },
      { id: 'python_log', status: scoreOnlyMode ? 'required' : 'optional' },
    ], ...(scoreOnlyMode ? { scoreGames: [{ gameId: 'synthetic-game-1', roundNumber: 1, gameNumber: 1, logScoreMetric: 'damage' }] } : {}) } },
  event: { eventCode, name: 'Synthetic Reader Replay Check', format: null, timezone: null, status: 'active', startsAt: null, endsAt: null },
  sourceVersion: 1, dataAsOf: new Date().toISOString(), publishedAt: new Date().toISOString(),
  standings: [{ rank: 1, displayName: 'Synthetic Participant', team: null, scoreTotalMicrounits: 1250000, battleScores: [], roundScores: [] }],
  schedule: [],
};
validatePublicTournamentSnapshot(snapshot, { expectedEventCode: eventCode });
const signingKeys = generateKeyPairSync('ed25519');
const snapshotPublicKeyPem = signingKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const snapshotKeyId = createHash('sha256').update(signingKeys.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
const signedSnapshot = createSignedPublicSnapshot(snapshot, { privateKey: signingKeys.privateKey, keyId: snapshotKeyId, updateSequence: 2 });

const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'dwbot-reader-replay-browser-'));
const gameRoot = path.join(fixtureRoot, 'synthetic-game');
await mkdir(path.join(gameRoot, 'replays'), { recursive: true });
await mkdir(path.join(gameRoot, 'profile'), { recursive: true });
await writeFile(path.join(gameRoot, 'replays', 'synthetic-battle.wowsreplay'), Buffer.from([0x12, 0x32, 0x34, 0x11, 0x99, 0x01]));
await writeFile(path.join(gameRoot, 'profile', 'python.log'), scoreOnlyMode
  ? `${unrelatedLogMarker}\n[SysMessagesFactory] Got message: {'type': 'BattleResults', 'data': {'arenaUniqueID': 42L, 'damage': 123, 'shipsKilled': 0}}\n`
  : 'Synthetic browser recovery test. No participant data.\n', 'utf8');

const receipts = new Map();
let uploadedCount = 0;
let nextMessageId = 22345678901234560n;
const holdUploadsPending = process.argv.includes('--hold-uploads-pending');
const fetchImpl = async (url, options = {}) => {
  const parsed = new URL(url);
  const route = parsed.pathname;
  if (route.endsWith('/v1/viewer-sessions') && options.method === 'POST') {
    return Response.json({ eventCode, token: 'synthetic-feed-token-only-0123456789abcde', expiresAt: Date.now() + 60 * 60 * 1000, replayUploadAvailable: true }, { status: 201 });
  }
  if (route.endsWith(`/v1/events/${eventCode}/snapshot`)) {
    return Response.json({ eventCode, dataAsOf: snapshot.dataAsOf, snapshot, sha256: publicSnapshotSha256(snapshot), signedSnapshot,
      replayUploadAvailable: true });
  }
  if (route.endsWith(`/v1/events/${eventCode}/replay-submissions`) && options.method === 'POST') {
    const submissionId = options.headers?.['x-dwbot-idempotency-key'];
    if (typeof submissionId !== 'string') return Response.json({ error: 'invalid_submission_id' }, { status: 400 });
    if (holdUploadsPending) return Response.json({ error: 'synthetic_delivery_unavailable' }, { status: 503 });
    const bytes = Buffer.from(options.body || []);
    const fingerprint = createHash('sha256').update(bytes).digest('hex');
    const previous = receipts.get(submissionId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) return Response.json({ error: 'submission_id_conflict' }, { status: 409 });
      return Response.json({ ...previous.receipt, duplicate: true }, { status: 202 });
    }
    const evidence = decodeReplaySubmissionPackage({ bytes, ...(scoreOnlyMode ? { allowScoreMetrics: true, rejectRawLog: true } : {}) });
    if (scoreOnlyMode) {
      if (!evidence.scoreMetrics || evidence.replay || evidence.battleLog ||
          bytes.includes(Buffer.from(unrelatedLogMarker)) || bytes.includes(Buffer.from('python.log'))) {
        return Response.json({ error: 'raw_log_or_missing_score' }, { status: 400 });
      }
      const receipt = { submissionId, gameId: evidence.gameId, scoreMetrics: evidence.scoreMetrics,
        status: 'score_received', receivedAt: new Date().toISOString(), sha256: null, battleLogSha256: null, duplicate: false };
      receipts.set(submissionId, { fingerprint, receipt });
      uploadedCount++;
      return Response.json(receipt, { status: 202 });
    }
    if (!evidence.replay && !evidence.battleLog) return Response.json({ error: 'invalid_replay_package' }, { status: 400 });
    const receipt = {
      submissionId,
      status: 'forwarded',
      sha256: evidence.replay?.sha256 ?? null,
      battleLogSha256: evidence.battleLog?.sha256 ?? null,
      discordMessageId: String(nextMessageId++),
      receivedAt: new Date().toISOString(),
      duplicate: false,
    };
    receipts.set(submissionId, { fingerprint, receipt });
    uploadedCount++;
    return Response.json(receipt, { status: 202 });
  }
  if (options.method === 'DELETE') return new Response(null, { status: 204 });
  throw new Error(`Unexpected synthetic feed route: ${route}`);
};

const profileStore = createParticipantEventProfileStore({ dataDirectory: path.join(fixtureRoot, 'profiles') });
const eventProfileStore = await profileStore;
await eventProfileStore.add({ schemaVersion: 1, eventCode, displayName: 'Synthetic Reader Replay Check',
  gatewayUrl: 'https://synthetic-feed.invalid', snapshotPublicKeyPem, snapshotKeyId, manifestVersion: 1 });
let app;
let redirectServer;
let stopped = false;

async function stop() {
  if (stopped) return;
  stopped = true;
  try {
    if (redirectServer?.listening) await new Promise((resolve) => redirectServer.close(resolve));
    await app?.close();
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
}

try {
  const replayOutbox = createParticipantReplayDiskOutbox({ directory: path.join(fixtureRoot, 'replay-outbox') });
  if (process.argv.includes('--seed-disk-recovery')) {
    for (const sequence of [1, 2]) {
      const replay = new File([Uint8Array.of(0x12, 0x32, 0x34, 0x11, sequence)], `synthetic-${sequence}.wowsreplay`);
      const bytes = Buffer.from(await buildReplayUpload(replay, null, null, null).arrayBuffer());
      await replayOutbox.enqueue({ eventCode, submissionId: `synthetic-disk-recovery-000${sequence}`, bytes });
    }
  }
  app = await startParticipantViewer({ eventProfileStore, eventCode, gatewayUrl: 'https://synthetic-feed.invalid',
    snapshotPublicKeyPem, snapshotKeyId, allowInsecureLocalhost: true, fetchImpl, replayOutbox });
  redirectServer = http.createServer((request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${redirectPort}`);
    if (url.pathname === '/__status') {
      const body = Buffer.from(JSON.stringify({ eventCode, receivedCount: uploadedCount, receiptCount: receipts.size }));
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length, 'cache-control': 'no-store' });
      response.end(body);
      return;
    }
    if (url.pathname !== '/') { response.writeHead(404); response.end(); return; }
    response.writeHead(302, { location: app.launchUrl, 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' });
    response.end();
  });
  await new Promise((resolve, reject) => {
    redirectServer.once('error', reject);
    redirectServer.listen(redirectPort, '127.0.0.1', () => { redirectServer.removeListener('error', reject); resolve(); });
  });
  console.log(`Synthetic Reader UI: http://127.0.0.1:${redirectServer.address().port}/`);
  console.log(`Synthetic-only test details: connect with ${eventCode} and code ${viewerCode}; choose ${gameRoot} when prompted.`);
  console.log(scoreOnlyMode
    ? 'Score-only mode: select the 1–1 game and synthetic local python.log; the endpoint rejects raw log content and records only damage. Ctrl+C stops the fixture.'
    : 'Refresh, hard-refresh, browser storage, retries, receipts, and tab synchronization are isolated from Discord and real tournament records. Ctrl+C stops the fixture and removes its temporary data.');
  if (holdUploadsPending) console.log('Synthetic delivery is held at HTTP 503; disk recovery files remain pending for browser-storage reset checks.');
  process.once('SIGINT', async () => { await stop(); process.exit(0); });
  process.once('SIGTERM', async () => { await stop(); process.exit(0); });
  await new Promise(() => {});
} finally {
  await stop();
}
