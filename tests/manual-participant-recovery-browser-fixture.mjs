import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startParticipantViewer } from '../src/participant-viewer/server.js';
import { publicSnapshotSha256, validatePublicTournamentSnapshot } from '../src/feed/public-feed-contract.js';
import { createParticipantEventProfileStore } from '../src/participant-viewer/event-profile-store.js';

const eventCode = 'UIRECOVERY_TEST';
const viewerCode = 'synthetic-viewer-code-000001';
const snapshot = {
  schemaVersion: 4,
  view: {
    pageIds: ['event_overview', 'standings'],
    publicFieldIds: ['event_name', 'event_status', 'overall_standing', 'player_display_name', 'total_score'],
    evidenceRequirements: { scope: 'tournament_wide', items: [
      { id: 'personal_score', status: 'optional' }, { id: 'team_score', status: 'optional' },
      { id: 'detailed_report', status: 'optional' }, { id: 'credits_xp', status: 'optional' },
      { id: 'replay', status: 'required' }, { id: 'python_log', status: 'optional' },
    ] },
  },
  event: { eventCode, name: 'Synthetic Reader Recovery Check', format: null, timezone: null, status: 'active', startsAt: null, endsAt: null },
  sourceVersion: 1, dataAsOf: '2026-12-01T00:00:00.000Z', publishedAt: '2026-12-01T00:00:00.000Z',
  standings: [{ rank: 1, displayName: 'Synthetic Participant', team: null, scoreTotalMicrounits: 1250000,
    battleScores: [], roundScores: [] }],
  schedule: [],
};
validatePublicTournamentSnapshot(snapshot, { expectedEventCode: eventCode });

const expiresAt = () => Date.now() + 60 * 60 * 1000;
const fetchImpl = async (url, options = {}) => {
  const route = new URL(url).pathname;
  console.log(`[synthetic fixture] ${options.method || 'GET'} ${route}`);
  if (route.endsWith('/v1/viewer-sessions') && options.method === 'POST') {
    return Response.json({ eventCode, token: 'synthetic-feed-token-only-0123456789abcde', expiresAt: expiresAt() }, { status: 201 });
  }
  if (route.endsWith(`/v1/events/${eventCode}/snapshot`)) {
    return Response.json({ snapshot, sha256: publicSnapshotSha256(snapshot), expiresAt: expiresAt(), sessionExpiresAt: expiresAt() });
  }
  if (options.method === 'DELETE') return new Response(null, { status: 204 });
  throw new Error(`Unexpected synthetic feed request: ${route}`);
};

const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'dwbot-reader-recovery-browser-'));
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let app;
let browserTargetPath;
let stopped = false;
async function stop() {
  if (stopped) return;
  stopped = true;
  try { await app?.close(); } finally {
    await Promise.all([
      rm(fixtureRoot, { recursive: true, force: true }),
      browserTargetPath ? rm(browserTargetPath, { force: true }) : Promise.resolve(),
    ]);
  }
}
try {
  const eventProfileStore = createParticipantEventProfileStore({ dataDirectory: path.join(fixtureRoot, 'profiles') });
  await eventProfileStore.add({ schemaVersion: 1, eventCode, displayName: 'Synthetic Reader Recovery Check',
    gatewayUrl: 'https://synthetic-feed.invalid', manifestVersion: 1 });
  app = await startParticipantViewer({ eventProfileStore, allowInsecureLocalhost: true, fetchImpl });
  browserTargetPath = path.join(projectRoot, '.dwbot-test-tmp', `reader-recovery-browser-target-${process.pid}.txt`);
  await mkdir(path.dirname(browserTargetPath), { recursive: true });
  await writeFile(browserTargetPath, app.launchUrl, { flag: 'wx' });
  console.log(`Synthetic-only Reader server is running at ${app.url}`);
  console.log(`The per-run browser target is saved temporarily at ${path.relative(projectRoot, browserTargetPath)}.`);
  console.log(`Synthetic event profile and temporary data are isolated under: ${fixtureRoot}`);
  console.log(`Use event ${eventCode} and one-use code ${viewerCode} to test Connect, refresh, hard refresh, sign-out, and expired-session cached display. File uploads are intentionally rejected by the read-only fixture.`);
  console.log('This fixture does not connect to Discord or any real tournament. Press Ctrl+C here when the check is complete.');
  process.once('SIGINT', async () => { await stop(); process.exit(0); });
  process.once('SIGTERM', async () => { await stop(); process.exit(0); });
  await new Promise(() => {});
} finally {
  await stop();
}
