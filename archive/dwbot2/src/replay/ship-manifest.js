import { createHash } from 'node:crypto';
const HASH=/^[a-f0-9]{64}$/;
const CLASSES=new Set(['Destroyer','Cruiser','Battleship','AirCarrier','Submarine','Auxiliary']);
/** Load a bounded JSON manifest; never execute serialized game objects. */
export function loadShipManifest({bytes,expectedSha256,gameBuild}={}) {
 if(!Buffer.isBuffer(bytes) || bytes.length===0 || bytes.length>8*1024*1024 || !HASH.test(expectedSha256||'') || typeof gameBuild!=='string' || !/^[0-9]{1,16}$/.test(gameBuild)) throw new Error('Invalid ship manifest input.');
 if(createHash('sha256').update(bytes).digest('hex')!==expectedSha256) throw new Error('Ship manifest hash mismatch.');
 let manifest;try{manifest=JSON.parse(bytes.toString('utf8'));}catch{throw new Error('Ship manifest must be JSON.');}
 if(manifest?.schemaVersion!==1 || manifest.gameBuild!==gameBuild || !HASH.test(manifest.sourceSha256||'') || !Array.isArray(manifest.ships) || !manifest.ships.length || manifest.ships.length>20000) throw new Error('Ship manifest schema or client build mismatch.');
 for(const key of ['name','version','license']) if(typeof manifest.extractor?.[key]!=='string' || !manifest.extractor[key].trim() || manifest.extractor[key].length>200) throw new Error('Ship extractor provenance is required.');
 const entries=new Map();
 for(const ship of manifest.ships){
  if(typeof ship?.shipId!=='string' || !/^[1-9]\d{0,23}$/.test(ship.shipId) || entries.has(ship.shipId) || !CLASSES.has(ship.shipClass) || !Number.isSafeInteger(ship.tier) || ship.tier<1 || ship.tier>11) throw new Error('Ship manifest entry is invalid or duplicated.');
  entries.set(ship.shipId,Object.freeze({shipId:ship.shipId,shipClass:ship.shipClass,tier:ship.tier}));
 }
 const provenance=Object.freeze({gameBuild,manifestSha256:expectedSha256,sourceSha256:manifest.sourceSha256,extractor:Object.freeze({...manifest.extractor})});
 return Object.freeze({provenance,size:entries.size,resolve(shipId){
  const entry=entries.get(String(shipId));
  return entry?Object.freeze({status:'mapped',...entry,provenance}):Object.freeze({status:'unmapped',shipId:String(shipId),provenance});
 }});
}

/** Resolve replay ship metadata only against its exact client build. */
export function resolveReplayShip({replayMetadata,catalog}={}) {
 const version=replayMetadata?.gameVersion;
 const match=typeof version==='string'?/^(\d+)[,.](\d+)[,.](\d+)[,.](\d+)$/.exec(version):null;
 if(!match || !catalog?.provenance || catalog.provenance.gameBuild!==match[4]) return Object.freeze({status:'unmapped',reason:'ship_manifest_build_mismatch'});
 const shipId=replayMetadata?.ownVehicleTypeId;
 if(typeof shipId!=='string' || !/^[1-9]\d{0,23}$/.test(shipId)) return Object.freeze({status:'unmapped',reason:'replay_ship_identifier_unavailable'});
 return catalog.resolve(shipId);
}

