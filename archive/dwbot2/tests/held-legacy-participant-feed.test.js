import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('held standalone participant feed and relays cannot be launched', () => {
  const packageJson = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  assert.equal(Object.hasOwn(packageJson.scripts, 'start-participant-feed'), false);

  const result = spawnSync(process.execPath, [path.join(projectRoot, 'src/runtime/public-feed-server.js')], {
    cwd: projectRoot,
    encoding: 'utf8',
    timeout: 5000,
    env: {
      ...process.env,
      DWBOT_FEED_PUBLISHER_TOKEN: 'synthetic-publisher-token-that-is-long-enough',
      DWBOT_FEED_OWNER_OPERATION_TOKEN: 'synthetic-operation-token-that-is-long-enough',
      DWBOT_ENABLE_PARTICIPANT_OPERATION_RELAY: '1',
      DWBOT_FEED_DATA_DIR: path.join(projectRoot, '.dwbot-test-tmp', 'held-feed'),
      DWBOT_FEED_PORT: '0',
    },
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /standalone participant feed.*are held/i);
  assert.doesNotMatch(result.stderr, /listening on/i);
});
