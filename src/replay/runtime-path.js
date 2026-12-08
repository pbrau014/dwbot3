import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultApplicationRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function resolveReplayPythonExecutable({
  environment = process.env,
  platform = process.platform,
  applicationRoot = defaultApplicationRoot,
} = {}) {
  if (!environment || typeof environment !== 'object' || Array.isArray(environment) ||
      !['win32', 'linux', 'darwin'].includes(platform) ||
      typeof applicationRoot !== 'string' || !path.isAbsolute(applicationRoot)) {
    throw new Error('Replay Python runtime path configuration is invalid.');
  }
  const configured = environment.DWBOT_REPLAY_PYTHON_EXECUTABLE;
  if (typeof configured === 'string' && configured.trim()) return configured;
  return path.join(applicationRoot, 'python', platform === 'win32' ? 'python.exe' : 'python');
}