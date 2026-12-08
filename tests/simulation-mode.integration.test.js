import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startLocalServer } from '../src/runtime/http-server.js';

test('simulation mode isolates its data and disables network-backed update checks', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-simulation-test-'));
  const dataDir = path.join(root, 'data');
  const localAppData = path.join(root, 'profile', 'AppData', 'Local');
  await fs.mkdir(dataDir, { recursive: true });
  let outboundCalls = 0;
  let app;
  try {
    app = await startLocalServer({
      dataDir,
      port: 0,
      env: {
        ...process.env,
        LOCALAPPDATA: localAppData,
        DWBOT_DATA_DIR: dataDir,
        DWBOT_TEST_MODE: '1',
        DWBOT_SIMULATION_MODE: '1',
      },
      updateFetchImpl: async () => { outboundCalls += 1; throw new Error('outbound request must be blocked'); },
    });

    const healthResponse = await fetch(app.origin + '/api/health');
    assert.equal(healthResponse.status, 200);
    assert.equal((await healthResponse.json()).simulationMode, true);

    const updateResponse = await fetch(app.origin + '/api/admin/update-check');
    assert.equal(updateResponse.status, 409);
    assert.equal((await updateResponse.json()).error, 'disabled_in_simulation');
    assert.equal(outboundCalls, 0);

    const pageResponse = await fetch(app.origin + '/');
    const page = await pageResponse.text();
    assert.match(page, /class="simulation-mode-banner"/);
    assert.match(page, /Simulation mode\./);
    const styles = await (await fetch(app.origin + '/assets/app.css')).text();
    assert.match(styles, /\.simulation-mode-banner\s*\{/);
  } finally {
    await app?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('simulation mode refuses injected credential stores before opening production services', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-simulation-credentials-'));
  const dataDir = path.join(root, 'data');
  await fs.mkdir(dataDir);
  try {
    await assert.rejects(startLocalServer({
      dataDir,
      env: {
        ...process.env,
        DWBOT_DATA_DIR: dataDir,
        DWBOT_TEST_MODE: '1',
        DWBOT_SIMULATION_MODE: '1',
      },
      credentialStore: { get: async () => 'must-not-be-read' },
    }), /cannot start with Discord credentials/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

