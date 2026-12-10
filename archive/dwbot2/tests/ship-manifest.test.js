import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadShipManifest, resolveReplayShip } from '../src/replay/ship-manifest.js';
function fixture(change={}){const value={schemaVersion:1,gameBuild:'13533378',sourceSha256:'a'.repeat(64),extractor:{name:'synthetic',version:'1',license:'synthetic-fixture'},ships:[{shipId:'123',shipClass:'Cruiser',tier:8}],...change};const bytes=Buffer.from(JSON.stringify(value));return {bytes,expectedSha256:createHash('sha256').update(bytes).digest('hex'),gameBuild:'13533378'};}
test('ship manifest resolves explicit class/tier with hash and extractor provenance',()=>{const catalog=loadShipManifest(fixture());assert.equal(catalog.resolve('123').tier,8);assert.equal(catalog.resolve('123').shipClass,'Cruiser');assert.equal(catalog.resolve('missing').status,'unmapped');assert.equal(catalog.provenance.extractor.name,'synthetic');assert.ok(Object.isFrozen(catalog.resolve('123')));});
test('ship manifest rejects hash drift, wrong builds, duplicates and invalid tiers',()=>{
 assert.throws(()=>loadShipManifest({...fixture(),expectedSha256:'b'.repeat(64)}),/hash/);
 assert.throws(()=>loadShipManifest({...fixture(),gameBuild:'1'}),/build/);
 assert.throws(()=>loadShipManifest(fixture({ships:[{shipId:'123',shipClass:'Cruiser',tier:8},{shipId:'123',shipClass:'Cruiser',tier:8}]})),/duplicated/);
 assert.throws(()=>loadShipManifest(fixture({ships:[{shipId:'123',shipClass:'Cruiser',tier:0}]})),/invalid/);
});


test('replay ship lookup requires matching client build and explicit ship identifier',()=>{
 const catalog=loadShipManifest(fixture());
 assert.equal(resolveReplayShip({catalog,replayMetadata:{gameVersion:'15,10,0,13533378',ownVehicleTypeId:'123'}}).status,'mapped');
 assert.equal(resolveReplayShip({catalog,replayMetadata:{gameVersion:'15.10.0.1',ownVehicleTypeId:'123'}}).reason,'ship_manifest_build_mismatch');
 assert.equal(resolveReplayShip({catalog,replayMetadata:{gameVersion:'15.10.0.13533378'}}).reason,'replay_ship_identifier_unavailable');
});
