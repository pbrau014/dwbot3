import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomically } from '../persistence/atomic-file.js';

const PORT_FILE = 'participant-gateway-port.json';

function gatewayPortPath(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) throw new Error('A DWBOT data directory is required.');
  return path.join(dataDir, PORT_FILE);
}

async function readSavedPort(filePath) {
  const value = JSON.parse(await readFile(filePath, 'utf8'));
  if (value?.schemaVersion !== 1 || !Number.isInteger(value.port) || value.port < 42_000 || value.port > 61_999) {
    throw new Error('The saved participant gateway port configuration is invalid.');
  }
  return value.port;
}

export async function loadOrCreateParticipantGatewayPort({ dataDir, choosePort = () => randomInt(42_000, 62_000) } = {}) {
  const filePath = gatewayPortPath(dataDir);
  const readPort = () => readSavedPort(filePath);
  try {
    return await readPort();
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  const port = choosePort();
  if (!Number.isInteger(port) || port < 42_000 || port > 61_999) throw new Error('The selected participant gateway port is invalid.');
  try {
    await writeFileAtomically(filePath, JSON.stringify({ schemaVersion: 1, port }), { replace: false });
    return port;
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    return readPort();
  }
}

/** The owner holds the instance lock: publish a new route only after its listener binds. */
export async function startWithPersistedParticipantGatewayPort({ dataDir, start } = {}) {
  if (typeof start !== 'function') throw new TypeError('A participant gateway start function is required.');
  const filePath = gatewayPortPath(dataDir);
  let saved;
  try { saved = await readSavedPort(filePath); }
  catch (error) { if (error?.code !== 'ENOENT') throw error; }
  // A saved address may be configured in an external tunnel. Never silently move it.
  if (saved !== undefined) return start(saved);

  // Spread attempts below the default Windows dynamic range, rather than probing
  // consecutive ports that may all belong to the same reservation.
  const offset = randomInt(7000);
  let lastError;
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const port = 42_000 + (offset + attempt * 431) % 7000;
    let listener;
    try { listener = await start(port); }
    catch (error) {
      if (!['EACCES', 'EADDRINUSE'].includes(error?.code)) throw error;
      lastError = error;
      continue;
    }
    try {
      if (listener?.address?.port !== port || typeof listener.close !== 'function') {
        throw new Error('The participant gateway did not bind its selected port.');
      }
      try {
        await writeFileAtomically(filePath, JSON.stringify({ schemaVersion: 1, port }), { replace: false });
      } catch (error) {
        if (error?.code !== 'EEXIST' || await readSavedPort(filePath) !== port) throw error;
      }
      return listener;
    } catch (error) {
      try { await listener?.close?.(); }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Participant gateway configuration and cleanup failed.'); }
      throw error;
    }
  }
  throw new Error('No available participant gateway loopback port could be bound.', { cause: lastError });
}
