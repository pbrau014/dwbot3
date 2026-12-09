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
    // realpath can report ENOENT for a dangling link, not just a missing file.
    // Never treat an existing link as a harmless future path.
    try {
      fs.lstatSync(candidate);
      throw new Error('DWBot3 storage contains an unresolved filesystem link.');
    } catch (inspectionError) {
      if (inspectionError.code !== 'ENOENT') throw inspectionError;
    }
    return path.join(physicalPath(path.dirname(candidate)), path.basename(candidate));
  }
}

// DWBot and DWBot2 remain independent applications. Never resolve a writable
// DWBot3 path inside (or above) either application's known storage roots.
export function assertIndependentDataPath(dataDir, env = process.env) {
  const resolved = path.resolve(dataDir);
  const physical = physicalPath(resolved);
  const localRoots = [env.LOCALAPPDATA, process.env.LOCALAPPDATA, path.join(os.homedir(), 'AppData', 'Local')];
  const xdgRoots = [env.XDG_DATA_HOME, process.env.XDG_DATA_HOME];
  const legacyRoots = [
    ...localRoots.filter(root => typeof root === 'string' && path.isAbsolute(root))
      .flatMap(root => ['DWBOT', 'dwbot2'].map(name => path.join(root, name))),
    ...xdgRoots.filter(root => typeof root === 'string' && path.isAbsolute(root))
      .flatMap(root => ['dwbot', 'dwbot2'].map(name => path.join(root, name))),
    path.join(os.homedir(), '.dwbot'), path.join(os.homedir(), '.dwbot2'),
  ];
  const overlaps = (left, right) => isPathWithin(left, right) || isPathWithin(right, left);
  for (const root of new Set(legacyRoots)) {
    if (overlaps(resolved, root) || overlaps(physical, physicalPath(root))) {
      throw new Error('DWBot3 storage must be separate from existing DWBot and DWBot2 storage.');
    }
  }
  return resolved;
}

// Mutable files must not alias another application's files through a hard link,
// even when their containing directory has an independent path.
export function assertPrivateDataFile(filePath, env = process.env) {
  const resolved = assertIndependentDataPath(filePath, env);
  try {
    const info = fs.lstatSync(resolved);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
      throw new Error('DWBot3 mutable storage requires a private regular file.');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return resolved;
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
  return assertIndependentDataPath(resolved, env);
}
