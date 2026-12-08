import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { createHash, timingSafeEqual } from 'node:crypto';
import { isInstanceProcessRunning } from './instance-lock.js';

const MAX_MESSAGE_BYTES = 256;
const SECRET = /^[a-f0-9]{64}$/;
const INSTANCE = /^[a-f0-9-]{36}$/;

export async function getOwnerBuild() {
  const inputs = await Promise.all(['./http-server.js', '../ui/app.js', '../ui/index.html'].map(file =>
    fs.readFile(new URL(file, import.meta.url))));
  const hash = createHash('sha256');
  for (const input of inputs) hash.update(createHash('sha256').update(input).digest());
  return hash.digest('hex');
}

export function ownerActivationEndpoint(dataDir, instanceId) {
  if (!INSTANCE.test(instanceId || '')) throw new Error('Invalid owner activation instance.');
  const identity = path.resolve(dataDir);
  const hash = createHash('sha256').update(process.platform === 'win32' ? identity.toLowerCase() : identity).update(instanceId).digest('hex').slice(0, 40);
  return process.platform === 'win32' ? `\\\\.\\pipe\\dwbot-owner-${hash}` : path.join(os.tmpdir(), `dwbot-owner-${hash}.sock`);
}

/** Local IPC can only request opening the current in-memory owner URL; it never returns that URL or a session token. */
export async function startOwnerInterfaceActivation({ dataDir, lock, openInterface, requestShutdown, logger = (...args) => console.warn(...args) } = {}) {
  if (!SECRET.test(lock?.activationSecret || '') || typeof openInterface !== 'function') throw new Error('Owner activation is not configured.');
  if (typeof logger !== 'function') throw new TypeError('Owner activation logger must be a function.');
  function reportFailure(message, error) {
    const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : 'unclassified';
    try { logger(message, code); } catch {}
  }
  const sockets = new Set();
  let handlingAction = false;
  let lastActionAt = 0;
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.setTimeout(1500, () => socket.destroy());
    let bytes = Buffer.alloc(0);
    let handled = false;
    socket.on('data', async chunk => {
      if (handled) return;
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > MAX_MESSAGE_BYTES) { handled = true; socket.end('{"state":"denied"}\n'); return; }
      if (!bytes.includes(10)) return;
      handled = true;
      let request;
      try { request = JSON.parse(bytes.toString('utf8')); } catch { socket.end('{"state":"denied"}\n'); return; }
      if (!request || Object.keys(request).sort().join(',') !== 'action,secret' || !['open-owner-interface', 'stop-owner-instance'].includes(request.action) ||
          !SECRET.test(request.secret || '') || !timingSafeEqual(Buffer.from(request.secret), Buffer.from(lock.activationSecret))) {
        socket.end('{"state":"denied"}\n'); return;
      }
      if (request.action === 'stop-owner-instance') {
        if (typeof requestShutdown !== 'function') { socket.end('{"state":"unavailable"}\n'); return; }
        if (handlingAction) { socket.end('{"state":"stop_requested"}\n'); return; }
        handlingAction = true;
        socket.end('{"state":"stop_requested"}\n', () => {
          // Flush the acknowledgement before the owner closes this IPC listener.
          setImmediate(() => {
            Promise.resolve().then(() => requestShutdown()).catch(error => {
              handlingAction = false;
              reportFailure('DWBOT could not request graceful owner shutdown.', error);
            });
          });
        });
        return;
      }
      if (handlingAction || Date.now() - lastActionAt < 1500) { socket.end('{"state":"requested"}\n'); return; }
      handlingAction = true;
      try { await openInterface(); lastActionAt = Date.now(); socket.end('{"state":"requested"}\n'); }
      catch (error) {
        reportFailure('DWBOT could not reopen the owner interface in a browser.', error);
        socket.end('{"state":"browser_unavailable"}\n');
      }
      finally { handlingAction = false; }
    });
  });
  server.maxConnections = 8;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(ownerActivationEndpoint(dataDir, lock.instanceId), () => { server.off('error', reject); resolve(); });
  });
  return { async close() { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); } };
}

export async function requestOwnerInterfaceActivation({ dataDir, ownerBuild }) {
  return requestOwnerInstanceAction({ dataDir, ownerBuild, action: 'open-owner-interface' });
}

export async function requestOwnerInstanceStop({ dataDir }) {
  return requestOwnerInstanceAction({ dataDir, action: 'stop-owner-instance' });
}

async function requestOwnerInstanceAction({ dataDir, action, ownerBuild }) {
  if (!['open-owner-interface', 'stop-owner-instance'].includes(action)) return { state: 'unavailable' };
  let record;
  try {
    const lockPath = path.join(dataDir, 'run', 'dwbot-instance.json');
    if ((await fs.stat(lockPath)).size > 4096) return { state: 'unavailable' };
    record = JSON.parse(await fs.readFile(lockPath, 'utf8'));
  } catch (error) { return { state: error.code === 'ENOENT' ? 'not_running' : 'unavailable' }; }
  if (!isInstanceProcessRunning(record)) return { state: 'not_running' };
  if (ownerBuild && record.ownerBuild !== ownerBuild) return { state: 'incompatible_build' };
  if (!SECRET.test(record.activationSecret || '') || !INSTANCE.test(record.instanceId || '')) return { state: 'legacy_running' };
  // The running instance may still be creating its listener after acquiring the lock.
  for (let attempt = 0; attempt < 6; attempt++) {
    const result = await new Promise(resolve => {
      const socket = net.connect(ownerActivationEndpoint(dataDir, record.instanceId));
      let result = '';
      let settled = false;
      const finish = state => { if (settled) return; settled = true; socket.destroy(); resolve({ state }); };
      socket.setTimeout(2000, () => finish('unavailable'));
      socket.on('error', () => finish('unavailable'));
      socket.on('connect', () => socket.write(JSON.stringify({ action, secret: record.activationSecret }) + '\n'));
      socket.on('data', chunk => {
        result += chunk;
        if (result.length > MAX_MESSAGE_BYTES) finish('unavailable');
        else if (result.includes('\n')) {
          try {
            const parsed = JSON.parse(result);
            const allowed = action === 'stop-owner-instance' ? ['stop_requested'] : ['requested', 'browser_unavailable'];
            finish(allowed.includes(parsed.state) ? parsed.state : 'unavailable');
          }
          catch { finish('unavailable'); }
        }
      });
      socket.on('end', () => finish('unavailable'));
    });
    if (result.state !== 'unavailable' || attempt === 5) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
