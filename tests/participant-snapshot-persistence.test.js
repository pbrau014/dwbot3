import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
import { publicSnapshotSha256 } from '../src/feed/public-feed-contract.js';
import { createParticipantEventProfileStore } from '../src/participant-viewer/event-profile-store.js';
import { startParticipantViewer } from '../src/participant-viewer/server.js';

function snapshot(sourceVersion = 1) {
  return {
    schemaVersion: 2,
    view: { pageIds: ['standings'], publicFieldIds: ['overall_standing', 'total_score'] },
    event: { eventCode: 'EVENT_A', name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null },
    sourceVersion, dataAsOf: `2026-12-01T00:00:0${sourceVersion}.000Z`, publishedAt: `2026-12-01T00:00:0${sourceVersion}.000Z`,
    standings: [], schedule: [],
  };
}

test('newer owner-signed live snapshot survives Reader process restart and remains stale-safe', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-signed-reader-snapshot-'));
  const pair = generateKeyPairSync('ed25519');
  const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  const liveSnapshot = snapshot(2);
  const signedSnapshot = createSignedPublicSnapshot(liveSnapshot, { privateKey: pair.privateKey, keyId, updateSequence: 2 });
  const eventProfileStore = createParticipantEventProfileStore({ dataDirectory: directory });
  await eventProfileStore.add({ schemaVersion: 1, eventCode: 'EVENT_A', displayName: 'Synthetic Event', gatewayUrl: 'https://gateway.example',
    snapshotPublicKeyPem: publicKeyPem, snapshotKeyId: keyId, manifestVersion: 1 });
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/v1/viewer-sessions') && options.method === 'POST') {
      return Response.json({ eventCode: 'EVENT_A', token: 'synthetic-session-token-0123456789', expiresAt: Date.now() + 60_000 }, { status: 201 });
    }
    if (url.endsWith('/v1/events/EVENT_A/snapshot')) {
      return Response.json({ snapshot: liveSnapshot, sha256: publicSnapshotSha256(liveSnapshot), signedSnapshot,
        expiresAt: Date.now() + 60_000, sessionExpiresAt: Date.now() + 60_000 }, { status: 200 });
    }
    throw new Error('Unexpected synthetic gateway request.');
  };
  let viewer;
  try {
    viewer = await startParticipantViewer({ eventProfileStore, fetchImpl });
    const launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const connected = await fetch(viewer.origin + '/api/exchange', { method: 'POST', headers: {
      'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: JSON.stringify({ eventCode: 'EVENT_A', code: 'synthetic-viewer-code-000001' }) });
    assert.equal(connected.status, 201);
    const connectedBody = await connected.json();
    assert.equal(connectedBody.cachePersisted, true);
    assert.equal(connectedBody.snapshot.sourceVersion, 2);
    assert.equal((await eventProfileStore.list())[0].initialSnapshot.updateSequence, 2);
    await viewer.close();
    viewer = await startParticipantViewer({ eventProfileStore: createParticipantEventProfileStore({ dataDirectory: directory }), fetchImpl });
    const cached = await fetch(viewer.origin + '/api/snapshot').then((response) => response.json());
    assert.equal(cached.viewerSessionActive, false);
    assert.equal(cached.stale, true);
    assert.equal(cached.staleReason, 'viewer_not_connected');
    assert.equal(cached.snapshot.sourceVersion, 2);
    assert.equal(cached.source, 'signed_package_snapshot');
  } finally {
    await viewer?.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
