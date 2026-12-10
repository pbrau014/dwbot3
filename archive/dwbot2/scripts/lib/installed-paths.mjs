import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function installedApplicationRoot(env = process.env) {
  const root = env.DWBOT_INSTALL_ROOT || path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'DWBOT');
  if (typeof root !== 'string' || !path.isAbsolute(root)) {
    throw new Error('Set DWBOT_INSTALL_ROOT to the absolute DWBOT installation folder.');
  }
  return path.resolve(root);
}

export function installedModuleUrl(relativePath, env = process.env) {
  if (typeof relativePath !== 'string' || !relativePath || path.isAbsolute(relativePath) || relativePath.includes('\\')) {
    throw new Error('An installed DWBOT module path is required.');
  }
  const sourceRoot = path.resolve(installedApplicationRoot(env), 'src');
  const modulePath = path.resolve(sourceRoot, relativePath);
  const relative = path.relative(sourceRoot, modulePath);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('The requested module is outside the installed DWBOT source folder.');
  }
  return pathToFileURL(modulePath).href;
}

export function defaultUserDataDirectory(env = process.env) {
  const configured = env.DWBOT_DATA_DIR;
  const result = configured || path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'DWBOT', 'data');
  if (!path.isAbsolute(result)) throw new Error('DWBOT_DATA_DIR must be an absolute path.');
  return path.resolve(result);
}

export function currentWindowsIdentity() {
  const username = os.userInfo().username;
  if (typeof username !== 'string' || !username.trim()) throw new Error('The current Windows account could not be identified.');
  return `windows:${username.trim()}`;
}
