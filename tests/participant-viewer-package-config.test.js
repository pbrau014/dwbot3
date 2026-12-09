import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { loadParticipantViewerPackageConfig, resolveParticipantViewerConfigPath } from '../src/participant-viewer/package-config.js';

test('participant package configuration resolves from the package root, independent of working directory', () => {
  const bundle = path.join(os.tmpdir(), 'synthetic-bundle');
  const runtimeDirectory = path.join(bundle, 'src', 'runtime');
  const override = path.join(os.tmpdir(), 'custom', 'config.json');
  assert.equal(resolveParticipantViewerConfigPath({ runtimeDirectory }), path.join(bundle, 'participant-config.json'));
  assert.equal(resolveParticipantViewerConfigPath({ runtimeDirectory, override }), override);
  assert.throws(() => resolveParticipantViewerConfigPath({ runtimeDirectory: '' }), /runtime directory/);
});

test('participant package ignores legacy feed URLs and accepts owner-configured gateway URLs', async () => {
  const pair = generateKeyPairSync('ed25519');
  const snapshotPublicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const snapshotKeyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  const legacy = await loadParticipantViewerPackageConfig({
    configPath: 'participant-config.json', readConfig: async () => JSON.stringify({ feedUrl: 'https://feed.example/v1', eventCode: 'PILOT_1', snapshotPublicKeyPem, snapshotKeyId }),
    env: { DWBOT_PARTICIPANT_FEED_URL: 'https://legacy-feed.example/v1' },
  });
  assert.equal(legacy.gatewayUrl, null, 'legacy route settings cannot enable network access');
  const configured = await loadParticipantViewerPackageConfig({
    configPath: 'participant-config.json', readConfig: async () => JSON.stringify({ gatewayUrl: 'https://owner-gateway.example/v1', eventCode: 'PILOT_1' }), env: {},
  });
  assert.equal(configured.gatewayUrl, 'https://owner-gateway.example/v1');
});

test('participant package refuses bot tokens and unknown configuration fields', async () => {
  await assert.rejects(loadParticipantViewerPackageConfig({
    configPath: 'participant-config.json', readConfig: async () => JSON.stringify({ feedUrl: 'https://feed.example/v1', eventCode: 'PILOT_1', botToken: 'never-allowed' }), env: {},
  }), /unsupported fields/);
  assert.deepEqual(await loadParticipantViewerPackageConfig({ configPath: 'participant-config.json',
    readConfig: async () => '{"standalone":true}', env: { DWBOT_PARTICIPANT_GATEWAY_URL: 'https://untrusted.example' } }),
  { gatewayUrl: null, eventCode: null });
  await assert.rejects(loadParticipantViewerPackageConfig({ configPath: 'participant-config.json',
    readConfig: async () => '{"standalone":true,"gatewayUrl":"https://untrusted.example"}', env: {} }), /must not contain/);
});

test('participant package preserves launcher event code and ignores legacy feed settings', async () => {
  const pair = generateKeyPairSync('ed25519');
  const snapshotPublicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const snapshotKeyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  const config = await loadParticipantViewerPackageConfig({ configPath: 'participant-config.json',
    env: { DWBOT_PARTICIPANT_FEED_URL: 'https://feed.example/v1', DWBOT_PARTICIPANT_EVENT_CODE: 'PILOT_1' },
    readConfig: async () => JSON.stringify({ snapshotPublicKeyPem, snapshotKeyId }) });
  assert.equal(config.gatewayUrl, null);
  assert.equal(config.eventCode, 'PILOT_1');
});

test('participant package supports signed attachment fallback with a pinned public verification key and no feed', async () => {
  const pair = generateKeyPairSync('ed25519');
  const snapshotPublicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const snapshotKeyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  const config = await loadParticipantViewerPackageConfig({
    configPath: 'participant-config.json',
    readConfig: async () => JSON.stringify({ eventCode: 'PILOT_1', feedUrl: null, snapshotPublicKeyPem, snapshotKeyId }),
    env: {},
  });
  assert.equal(config.gatewayUrl, null);
  assert.equal(config.eventCode, 'PILOT_1');
  assert.equal(config.snapshotKeyId, snapshotKeyId);
});
