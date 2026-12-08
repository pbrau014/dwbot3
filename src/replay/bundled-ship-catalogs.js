import { readFile } from 'node:fs/promises';
import { loadShipManifest } from './ship-manifest.js';
export async function loadBundledShipCatalogs() {
 const bytes=await readFile(new URL('../../data/reference/game-data/13533378/ships.manifest.json',import.meta.url));
 const catalog=loadShipManifest({bytes,expectedSha256:'c0475c9cfbe83464993d0692b7c6f8ff112f3468b83c660b115a294a5733c625',gameBuild:'13533378'});
 return new Map([['13533378',catalog]]);
}
