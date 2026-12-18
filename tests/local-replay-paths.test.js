import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveLocalReplayPaths } from '../src/replay/local-replay-paths.js';

test('detects provisioned replay resources and honors explicit overrides', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'dwbot-replay-paths-'));
  try {
    const options = { dataDir, env: {}, platform: 'win32' };
    assert.equal((await resolveLocalReplayPaths(options)).executable, undefined);
    const executable = path.join(dataDir, 'tools', 'replayshark', 'replayshark.exe');
    const gameDataRoot = path.join(dataDir, 'game-data');
    await mkdir(path.dirname(executable), { recursive: true });
    await mkdir(gameDataRoot);
    await writeFile(executable, 'synthetic file used only for path discovery');
    assert.deepEqual(await resolveLocalReplayPaths(options), { gameDirectory: undefined, executable, gameDataRoot });
    const override = path.join(dataDir, 'explicit.exe');
    assert.equal((await resolveLocalReplayPaths({
      ...options, env: { DWBOT_REPLAYSHARK_EXECUTABLE: override },
    })).executable, override);
  } finally {
    await rm(dataDir, { recursive: true });
  }
});
