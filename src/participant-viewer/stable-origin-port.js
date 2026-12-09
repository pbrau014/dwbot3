import { randomInt } from 'node:crypto';
import { createServer } from 'node:net';
import { readFile, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomically } from '../persistence/atomic-file.js';

const CONFIG_FILE = 'participant-viewer-origin.json';
// A distinct browser origin range from DWBot2 (32,000–41,999).
const MIN_PORT = 20_000;
const MAX_PORT = 29_999;
const FALLBACK_PORT = 30_000;
const MAX_PORT_ATTEMPTS = 16;

export async function recordActiveLoopbackPort(directory, component, port) {
  if (!['reader','admin'].includes(component) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid local endpoint.');
  const folder = path.join(directory, 'active-ports');
  const name = component + '-' + process.pid + '-' + port + '.json';
  const file = path.join(folder, name);
  await writeFileAtomically(file, JSON.stringify({ schemaVersion: 1, host: '127.0.0.1', port, pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600 });
  for (const item of await readdir(folder)) {
    const match = /^(?:reader|admin)-(\d+)-(\d+)\.json$/.exec(item);
    if (!match || item === name) continue;
    try { process.kill(Number(match[1]), 0); }
    catch (error) { if (error.code === 'ESRCH') await unlink(path.join(folder,item)).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
  }
  return () => unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
}

export async function bindParticipantViewerWithFallback(preferredPort, start) {
  for (const port of new Set([preferredPort, ...Array.from({ length: 11 }, (_, index) => FALLBACK_PORT + index)])) {
    try {
      return await start(port);
    } catch (error) {
      if (!['EADDRINUSE','EACCES'].includes(error?.code)) throw error;
    }
  }
  throw new Error('All Participant Reader addresses are busy or unavailable. Close other local apps and restart the Reader.');
}

function isValidPort(port) {
  return Number.isSafeInteger(port) && port >= MIN_PORT && port <= MAX_PORT;
}

async function isLoopbackPortAvailable(port) {
  const server = createServer();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (available) => {
      if (settled) return;
      settled = true;
      server.close(() => resolve(available));
    };
    server.once('error', () => finish(false));
    server.listen(port, '127.0.0.1', () => finish(true));
  });
}

/** Persist the loopback port so browser storage stays on the same origin after restarts. */
export async function loadOrCreateParticipantViewerPort({
  dataDirectory,
  choosePort = () => randomInt(MIN_PORT, MAX_PORT + 1),
  portAvailable = isLoopbackPortAvailable,
} = {}) {
  if (typeof dataDirectory !== 'string' || !dataDirectory.trim()) {
    throw new Error('Participant Viewer data directory is required.');
  }
  if (typeof choosePort !== 'function' || typeof portAvailable !== 'function') {
    throw new Error('Participant Viewer port selection settings are invalid.');
  }

  const filePath = path.join(path.resolve(dataDirectory), CONFIG_FILE);
  async function readSavedPort() {
    let config;
    try { config = JSON.parse(await readFile(filePath, 'utf8')); }
    catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw new Error('The saved Participant Viewer address is unreadable.');
    }
    if (!config || typeof config !== 'object' || Array.isArray(config) ||
        Object.keys(config).sort().join(',') !== 'port,schemaVersion' ||
        config.schemaVersion !== 1 || !isValidPort(config.port)) {
      throw new Error('The saved Participant Viewer address is invalid.');
    }
    return config.port;
  }

  const savedPort = await readSavedPort();
  if (savedPort !== null) return savedPort;

  for (let attempt = 0; attempt < MAX_PORT_ATTEMPTS; attempt += 1) {
    const port = choosePort();
    if (!isValidPort(port)) throw new Error('The selected Participant Viewer port is invalid.');
    if (!await portAvailable(port)) continue;
    try {
      await writeFileAtomically(filePath, JSON.stringify({ schemaVersion: 1, port }), { replace: false });
      return port;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const concurrentPort = await readSavedPort();
      if (concurrentPort !== null) return concurrentPort;
    }
  }
  throw new Error('A stable local address for the Participant Viewer could not be reserved. Close other local apps and try again.');
}
