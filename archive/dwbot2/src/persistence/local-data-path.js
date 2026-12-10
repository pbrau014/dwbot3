import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));

function isPathWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function physicalPath(candidate) {
  try { return fs.realpathSync.native(candidate); }
  catch (error) {
    if (error.code !== 'ENOENT' || path.dirname(candidate) === candidate) throw error;
    return path.join(physicalPath(path.dirname(candidate)), path.basename(candidate));
  }
}

export function assertLocalDataPath(dataDir, env = process.env) {
  const resolved = path.resolve(dataDir);
  const physical = physicalPath(resolved);
  const synchronizedRoots = ['OneDrive', 'OneDriveCommercial', 'OneDriveConsumer']
    .map((key) => env[key])
    .filter(Boolean)
    .map((root) => path.resolve(root));
  const hasOneDriveSegment = resolved.split(/[\\/]+/).some((segment) => /^OneDrive(?:Commercial|Consumer)?$/i.test(segment));
  if (hasOneDriveSegment || /(?:^|[\\/])OneDrive(?:[ -][^\\/]*)?(?:[\\/]|$)/i.test(physical) ||
      synchronizedRoots.some((root) => isPathWithin(resolved, root) || isPathWithin(physical, physicalPath(root)))) {
    throw new Error('DWBOT_DATA_DIR must be on local persistent storage outside OneDrive or other synchronized folders.');
  }
  const sourceRoot = path.resolve(moduleDirectory, '..', '..');
  if (isPathWithin(resolved, sourceRoot) || isPathWithin(physical, physicalPath(sourceRoot))) {
    throw new Error('DWBOT_DATA_DIR must be separate from the DWBOT source checkout.');
  }
  if (process.platform === 'win32') {
    const appData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const localRoots = [appData, process.env.LOCALAPPDATA].filter(root => root && path.isAbsolute(root));
    if (physical.startsWith('\\\\') || !localRoots.some(root => isPathWithin(physical, physicalPath(root)))) {
      throw new Error('DWBOT live storage must be under the local Windows account LOCALAPPDATA directory.');
    }
  }
  return resolved;
}
