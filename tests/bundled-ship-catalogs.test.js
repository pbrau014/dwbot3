import test from 'node:test';
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadBundledShipCatalogs } from '../src/replay/bundled-ship-catalogs.js';
test('bundled exact-build ship catalog verifies its pinned manifest hash',async (t) => {
  try { await stat(new URL('../data/reference/game-data/13533378/', import.meta.url)); }
  catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    t.skip('Authorized exact-build ship catalog directory is absent; manifest hash verification was not executed.');
    return;
  }
  const catalogs = await loadBundledShipCatalogs();
  assert.equal(catalogs.get('13533378').size, 1246);
  assert.equal(catalogs.has('unknown'), false);
  const configured = await loadBundledShipCatalogs(fileURLToPath(new URL('../data/reference/game-data/', import.meta.url)));
  assert.equal(configured.get('13533378').size, 1246);
});

test('an explicit game data directory cannot silently use bundled ships', async () => {
  await assert.rejects(loadBundledShipCatalogs('relative'), /absolute/);
  await assert.rejects(loadBundledShipCatalogs(fileURLToPath(new URL('./absent-game-data/', import.meta.url))), {code:'ENOENT'});
});
