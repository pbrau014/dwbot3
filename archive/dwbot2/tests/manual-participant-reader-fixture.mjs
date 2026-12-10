import { createHash, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
import { publicSnapshotSha256 } from '../src/feed/public-feed-contract.js';
import { createParticipantEventProfileStore } from '../src/participant-viewer/event-profile-store.js';
import { startParticipantViewer } from '../src/participant-viewer/server.js';

const eventCode = 'SYNTHETIC_REVIEW';
const pair = generateKeyPairSync('ed25519');
const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const keyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
const snapshot = {
  schemaVersion: 2,
  view: {
    pageIds: ['event_overview', 'event_schedule', 'standings', 'battle_scores'],
    publicFieldIds: ['event_name', 'event_status', 'event_timezone', 'scheduled_at', 'phase_name',
      'overall_standing', 'player_display_name', 'total_score', 'published_battle_score'],
  },
  event: { eventCode, name: 'Synthetic Reader Review', format: null, timezone: 'UTC', status: 'active',
    startsAt: '2026-12-02T12:00:00.000Z', endsAt: null },
  sourceVersion: 1,
  dataAsOf: '2026-12-02T12:00:00.000Z',
  publishedAt: '2026-12-02T12:00:00.000Z',
  standings: [{ rank: 1, displayName: 'Synthetic Captain', team: null, scoreTotalMicrounits: 1_250_000,
    battleScores: [{ scoreMicrounits: 625_000, calculatedAt: '2026-12-02T11:00:00.000Z' }] }],
  schedule: [{ title: 'Synthetic Round One', description: null, startsAt: '2026-12-02T13:00:00.000Z',
    endsAt: null, timezone: 'UTC', status: 'scheduled' }],
};
const signedSnapshot = createSignedPublicSnapshot(snapshot, { privateKey: pair.privateKey, keyId, updateSequence: 1 });
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reader-visual-'));
let viewer;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  try { await viewer?.close(); } finally { await fs.rm(root, { recursive: true, force: true }); }
}
try {
const eventProfileStore = createParticipantEventProfileStore({ dataDirectory: path.join(root, 'profiles') });
await eventProfileStore.add({ schemaVersion: 1, eventCode, displayName: 'Synthetic Reader Review', gatewayUrl: 'https://gateway.example',
  snapshotPublicKeyPem: publicKeyPem, snapshotKeyId: keyId, manifestVersion: 1, initialSnapshot: signedSnapshot });

const fetchImpl = async (url, options = {}) => {
  if (url.endsWith('/v1/viewer-sessions') && options.method === 'POST') {
    return Response.json({ eventCode, token: 'synthetic-session-token-0123456789', expiresAt: Date.now() + 3_600_000,
      replayUploadAvailable: false }, { status: 201 });
  }
  if (url.endsWith(`/v1/events/${eventCode}/snapshot`)) {
    return Response.json({ eventCode, snapshot, sha256: publicSnapshotSha256(snapshot), signedSnapshot,
      dataAsOf: snapshot.dataAsOf, replayUploadAvailable: false }, { status: 200 });
  }
  return Response.json({ error: 'synthetic_route_not_found' }, { status: 404 });
};

viewer = await startParticipantViewer({ eventProfileStore, fetchImpl, replayOutboxDirectory: path.join(root, 'outbox') });
process.once('SIGINT', async () => { try { await stop(); process.exit(0); } catch { process.exit(1); } });
process.once('SIGTERM', async () => { try { await stop(); process.exit(0); } catch { process.exit(1); } });
console.log(JSON.stringify({ url: viewer.launchUrl, eventCode, isolated: true, replayUploadAvailable: false }));
await new Promise(() => {});
} finally {
  await stop();
}
