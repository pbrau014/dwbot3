import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createParticipantEventProfileStore, resolveLegacyParticipantEventProfileDataDirectory, resolveParticipantEventProfileDataDirectory } from '../src/participant-viewer/event-profile-store.js';
import { migrateParticipantViewerDataDirectory } from '../src/participant-viewer/data-migration.js';

const profile = { schemaVersion: 1, eventCode: 'MIGRATION_TEST', displayName: 'Migration test', gatewayUrl: 'https://feed.example.invalid/v1', manifestVersion: 1 };

test('Reader data resolves under DWBot3 without selecting the legacy source', () => {
  const localAppData = path.join(os.tmpdir(), 'synthetic-local-appdata');
  const env = { LOCALAPPDATA: localAppData };
  assert.equal(resolveParticipantEventProfileDataDirectory({ env }), path.join(localAppData, 'DWBOT3', 'ParticipantViewer'));
  assert.equal(resolveLegacyParticipantEventProfileDataDirectory({ env }), path.join(localAppData, 'DWBOT', 'ParticipantViewer'));
  assert.equal(resolveParticipantEventProfileDataDirectory({ env: { XDG_DATA_HOME: localAppData } }), path.join(localAppData, 'dwbot3', 'participant-viewer'));
});

test('legacy Reader profiles and stable origin are atomically copied and the source remains untouched', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reader-migration-'));
  const source = path.join(root, 'DWBOT', 'ParticipantViewer');
  const target = path.join(root, 'isolated-migration-target', 'ParticipantViewer');
  try {
    const legacy = createParticipantEventProfileStore({ dataDirectory: source });
    await legacy.add(profile);
    await fs.writeFile(path.join(source, 'participant-viewer-origin.json'), JSON.stringify({ schemaVersion: 1, port: 35_456 }));
    const before = await fs.readFile(path.join(source, 'event-profiles.json'));
    assert.deepEqual(await migrateParticipantViewerDataDirectory({ sourceDirectory: source, targetDirectory: target }), { migrated: true, profileCount: 1, restoredFromLastGood: false });
    assert.deepEqual((await createParticipantEventProfileStore({ dataDirectory: target }).list()).map((item) => item.eventCode), ['MIGRATION_TEST']);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(target, 'participant-viewer-origin.json'), 'utf8')), { schemaVersion: 1, port: 35_456 });
    assert.deepEqual(await fs.readFile(path.join(source, 'event-profiles.json')), before);
    assert.equal(await fs.stat(path.join(source, 'event-profiles.json')).then((value) => value.isFile()), true);
    assert.equal((await migrateParticipantViewerDataDirectory({ sourceDirectory: source, targetDirectory: target })).reason, 'target_exists');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('Reader migration recovers a corrupt current index from its verified last-good profile file', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reader-migration-recovery-'));
  const source = path.join(root, 'legacy'); const target = path.join(root, 'new');
  try {
    const legacy = createParticipantEventProfileStore({ dataDirectory: source });
    await legacy.add(profile);
    await fs.writeFile(path.join(source, 'event-profiles.json'), '{corrupt');
    const result = await migrateParticipantViewerDataDirectory({ sourceDirectory: source, targetDirectory: target });
    assert.equal(result.restoredFromLastGood, true);
    assert.deepEqual((await createParticipantEventProfileStore({ dataDirectory: target }).list()).map((item) => item.eventCode), ['MIGRATION_TEST']);
    assert.equal(await fs.readFile(path.join(source, 'event-profiles.json'), 'utf8'), '{corrupt', 'migration keeps the old source byte-for-byte for manual recovery');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
