import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBundledShipCatalogs } from '../src/replay/bundled-ship-catalogs.js';
test('bundled exact-build ship catalog verifies its pinned manifest hash',async()=>{const catalogs=await loadBundledShipCatalogs();assert.equal(catalogs.get('13533378').size,1246);assert.equal(catalogs.has('unknown'),false);});
