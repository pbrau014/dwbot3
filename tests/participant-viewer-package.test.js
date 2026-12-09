import test from 'node:test';
import assert from 'node:assert/strict';
import { startParticipantViewer } from '../src/participant-viewer/server.js';

test('event package preconfigures the event code and refuses a different event code', async () => {
  const viewer = await startParticipantViewer({ gatewayUrl: 'https://feed.example.invalid/v1', eventCode: 'PILOT_1',
    fetchImpl: async () => { throw new Error('feed request should not be made for config or wrong event'); } });
  try {
    const config = await fetch(viewer.origin + '/api/config');
    assert.equal(config.status, 200);
    assert.deepEqual(await config.json(), {
      eventCode: 'PILOT_1', eventPreconfigured: true, signedUpdateAvailable: false,
      hasInitialSnapshot: false, liveGatewayAvailable: true, readOnlyGateway: true,
      liveFeedAvailable: false, eventLibraryEnabled: true, viewerSessionActive: false,
      protocolV1Enabled: false, protocolV1Connected: false, protocolV1State: 'DISABLED',
    });
    const launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const wrongEvent = await fetch(viewer.origin + '/api/exchange', { method: 'POST', headers: {
      origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: JSON.stringify({ eventCode: 'OTHER', code: 'synthetic-one-use-code-0123456789' }) });
    assert.equal(wrongEvent.status, 409, 'a signed event package refuses an exchange for a different event');
  } finally { await viewer.close(); }
});

test('event package rejects invalid preconfigured event codes before serving', async () => {
  await assert.rejects(startParticipantViewer({ gatewayUrl: 'https://feed.example.invalid/v1', eventCode: 'bad code' }), /event code is invalid/);
});
