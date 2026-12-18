import { readFile } from 'node:fs/promises';
import { loadShipManifest } from './ship-manifest.js';
import { isAbsolute, join } from 'node:path';

export async function loadBundledShipCatalogs(gameDataRoot) {
 if (gameDataRoot !== undefined && !isAbsolute(gameDataRoot)) throw new Error('Game data root must be absolute.');
 const manifest = gameDataRoot === undefined
   ? new URL('../../data/reference/game-data/13533378/ships.manifest.json', import.meta.url)
   : join(gameDataRoot, '13533378', 'ships.manifest.json');
 const bytes = await readFile(manifest);
 const catalog=loadShipManifest({bytes,expectedSha256:'c0475c9cfbe83464993d0692b7c6f8ff112f3468b83c660b115a294a5733c625',gameBuild:'13533378'});
 return new Map([['13533378',catalog]]);
}
