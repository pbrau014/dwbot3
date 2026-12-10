import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startParticipantViewer } from '../src/participant-viewer/server.js';
import { startParticipantViewerWithReplay } from '../src/runtime/participant-viewer-host.js';

test('runtime starts the Reader on loopback with its durable replay outbox under user data', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-reader-runtime-'));
  const dataDirectory = path.join(root, 'LocalAppData', 'DWBOT3', 'ParticipantViewer');
  let forwardedOptions;
  let app;
  t.after(async () => {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  });

  app = await startParticipantViewerWithReplay({
    preferredPort: 0,
    config: { gatewayUrl: null, eventCode: null },
    eventProfileStore: { async list() { return []; }, async add() {}, async remove() {} },
    dataDirectory,
    startViewer: (options) => {
      forwardedOptions = options;
      return startParticipantViewer(options);
    },
  });

  assert.equal(forwardedOptions.replayOutboxDirectory, path.join(dataDirectory, 'replay-outbox'));
  assert.equal(new URL(app.origin).hostname, '127.0.0.1');
  const page = await fetch(app.origin + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /DWBOT3 Participant Reader/i);
});

test('runtime refuses relative replay outbox paths before opening a listener', async () => {
  await assert.rejects(startParticipantViewerWithReplay({ preferredPort: 0, config: {},
    eventProfileStore: { async list() { return []; } }, dataDirectory: 'relative-reader-data' }), /data directory must be absolute/);
});
