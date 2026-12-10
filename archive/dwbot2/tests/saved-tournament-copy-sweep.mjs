import assert from 'node:assert/strict';
import { DatabaseSync, backup } from 'node:sqlite';
import { createHash, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startLocalServer } from '../src/runtime/http-server.js';
import { createMemoryCredentialStore } from '../src/runtime/memory-credential-store.js';
import { startParticipantViewer } from '../src/participant-viewer/server.js';
import { createSignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';

const sourcePath = process.argv[2];
if (!sourcePath || !path.isAbsolute(sourcePath)) throw new Error('Pass an absolute path to a saved DWBOT SQLite database.');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-saved-tournament-copy-'));
const dataDir = path.join(root, 'data');
const copyPath = path.join(dataDir, 'db', 'dwbot.sqlite3');
let app;
try {
  await fs.mkdir(path.join(dataDir, 'db'), { recursive: true });
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try { await backup(source, copyPath); }
  finally { source.close(); }
  async function start() {
    app = await startLocalServer({ dataDir, port: 0, backupDestinationDirectory: path.join(root, 'backups'),
      credentialStore: createMemoryCredentialStore() });
    const session = await fetch(app.origin + '/api/session', {
      method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ launchToken: app.launchToken }),
    });
    assert.equal(session.status, 201);
    const { sessionToken } = await session.json();
    return async (route, body, expectedStatus = 200) => {
      const response = await fetch(app.origin + route, {
        method: body ? 'POST' : 'GET',
        headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      const value = await response.json();
      const allowed = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
      assert.ok(allowed.includes(response.status), route.replace(/\/events\/[^/]+/, '/events/:id') + ': ' + (value.error || 'unexpected status'));
      return value;
    };
  }
  let request = await start();
  const { savedEvents } = await request('/api/setup/pilot');
  const active = savedEvents.filter((event) => event.status === 'active');
  const evidenceIds = ['personal_score', 'team_score', 'detailed_report', 'credits_xp', 'replay', 'python_log'];
  const policyVersions = new Map();
  assert.ok(active.length, 'Expected an active saved tournament');
  for (const event of active) {
    const route = '/api/events/' + encodeURIComponent(event.eventId);
    assert.ok(Array.isArray((await request(route)).participants));
    const { games } = await request(route + '/games');
    for (const game of games) {
      const gameId = game.gameId ?? game.game_id;
      assert.ok(gameId);
      const policyRoute = '/api/games/' + encodeURIComponent(gameId) + '/evidence-policy';
      let previousVersion;
      for (const status of ['required', 'optional', 'not_collected']) {
        const items = evidenceIds.map((id) => ({ id, status }));
        const result = await request(policyRoute, { items, reason: 'Disposable saved tournament test' });
        assert.deepEqual(result.items, items);
        if (previousVersion !== undefined) assert.equal(result.policyVersion, previousVersion + 1);
        previousVersion = result.policyVersion;
      }
      policyVersions.set(gameId, previousVersion);
    }
    const pause = () => request(route + '/status', { nextStatus: 'paused', reason: 'Disposable saved tournament test' }, [200, 409]);
    const responses = await Promise.all([pause(), pause()]);
    assert.equal(responses.filter((result) => result.error === 'event_status_transition_rejected').length, 1);
    assert.equal(responses.filter((result) => !result.error).length, 1);
  }
  await app.close();
  app = null;
  request = await start();
  const copy = new DatabaseSync(copyPath, { readOnly: true });
  try {
    const readPolicy = copy.prepare('SELECT policy_version, statuses_json FROM event_game_evidence_policies WHERE game_id = ?');
    for (const [gameId, version] of policyVersions) {
      const policy = readPolicy.get(gameId);
      assert.equal(policy?.policy_version, version);
      assert.deepEqual(JSON.parse(policy.statuses_json), evidenceIds.map((id) => ({ id, status: 'not_collected' })));
    }
  } finally { copy.close(); }
  const reopened = await request('/api/setup/pilot');
  const pausedSnapshots = new Map();
  for (const event of active) {
    assert.equal(reopened.savedEvents.find((row) => row.eventId === event.eventId)?.status, 'paused');
    const route = '/api/events/' + encodeURIComponent(event.eventId);
    assert.ok(Array.isArray((await request(route)).participants));
    pausedSnapshots.set(event.eventId, (await request(route + '/publication-preview')).snapshot);
    await request(route + '/status', { nextStatus: 'active', reason: 'Disposable saved tournament test' });
  }
  const restored = await request('/api/setup/pilot');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const snapshotPublicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const snapshotKeyId = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  const readerPolicyScopes = {};
  for (const event of active) {
    assert.equal(restored.savedEvents.find((row) => row.eventId === event.eventId)?.status, 'active');
    const { snapshot } = await request('/api/events/' + encodeURIComponent(event.eventId) + '/publication-preview');
    const policy = snapshot.view.evidenceRequirements;
    const scope = policy?.scope ?? 'not_published';
    readerPolicyScopes[scope] = (readerPolicyScopes[scope] ?? 0) + 1;
    if (scope === 'per_occurrence_override') {
      for (const occurrence of policy.occurrences ?? []) {
        if (policyVersions.has(occurrence.gameId)) {
          assert.deepEqual(occurrence.items, evidenceIds.map((id) => ({ id, status: 'not_collected' })));
        }
      }
    }
    const paused = pausedSnapshots.get(event.eventId);
    if (scope === 'tournament_wide') {
      assert.equal(policy.occurrences, undefined);
      assert.deepEqual(policy, paused.view.evidenceRequirements);
    }
    if (snapshot.view.publicFieldIds.includes('event_status')) {
      assert.equal(paused.event.status, 'paused');
      assert.equal(snapshot.event.status, 'active');
    }
    const initialSignedUpdateEnvelope = createSignedPublicSnapshot(paused, { privateKey, keyId: snapshotKeyId, updateSequence: 1 });
    const envelope = createSignedPublicSnapshot(snapshot, { privateKey, keyId: snapshotKeyId, updateSequence: 2 });
    const viewer = await startParticipantViewer({ eventCode: snapshot.event.eventCode, snapshotPublicKeyPem, snapshotKeyId,
      initialSignedUpdateEnvelope });
    try {
      const before = await fetch(viewer.origin + '/api/snapshot');
      assert.equal(before.status, 200);
      assert.deepEqual((await before.json()).snapshot, paused);
      const launch = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
      const importUpdate = (candidate) => fetch(viewer.origin + '/api/import-signed-update', { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launch },
        body: JSON.stringify({ envelope: candidate }),
      });
      const update = await importUpdate(envelope);
      assert.equal(update.status, 200, 'Reader rejected the signed resume update');
      await update.json();
      const stale = await importUpdate(initialSignedUpdateEnvelope);
      assert.equal(stale.status, 409);
      assert.equal((await stale.json()).error, 'signed_update_stale');
      const response = await fetch(viewer.origin + '/api/snapshot');
      assert.equal(response.status, 200);
      const loaded = await response.json();
      assert.deepEqual(loaded.snapshot, snapshot);
      assert.notEqual(loaded.viewerSessionActive, true);
    } finally { await viewer.close(); }
  }
  console.log(JSON.stringify({ copiedActiveTournaments: active.length, occurrencePoliciesEdited: policyVersions.size, duplicatePausesRejected: active.length, pausedAcrossRestart: active.length, resumed: active.length, readerSnapshots: active.length, readerPolicyScopes, staleUpdatesRejected: active.length }));
} finally {
  try { await app?.close(); }
  finally { await fs.rm(root, { recursive: true, force: true }); }
}
