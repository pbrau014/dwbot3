import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomically } from '../persistence/atomic-file.js';

const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const SUBMISSION_ID = /^[A-Za-z0-9_-]{16,100}$/;
const MAX_PACKAGE_BYTES = 64 * 1024 * 1024 + 16 * 1024 * 1024 + 8192;
const DEFAULT_MAX_ENTRIES = 5;
const DEFAULT_MAX_BYTES = 160 * 1024 * 1024;

function outboxError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

export function isScoreRejection(value, submissionId, gameId) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    value.status === 'score_rejected' && value.error === 'score_occurrence_rejected' &&
    value.submissionId === submissionId && typeof value.gameId === 'string' &&
    /^[A-Za-z0-9_-]{1,80}$/.test(value.gameId) && (gameId === undefined || value.gameId === gameId));
}

function validManifest(value, eventCode, submissionId) {
  return Boolean(value && value.version === 1 && EVENT_CODE.test(value.eventCode || '') && SUBMISSION_ID.test(value.submissionId || '') &&
    value.eventCode === eventCode && value.submissionId === submissionId &&
    /^[a-f0-9]{64}$/.test(value.sha256 || '') && Number.isSafeInteger(value.byteLength) && value.byteLength > 0 &&
    ['pending', 'confirmed', 'cancelled', 'rejected'].includes(value.state) && Number.isFinite(Date.parse(value.createdAt)) &&
    (value.state !== 'confirmed' || (value.receipt && typeof value.receipt === 'object' && !Array.isArray(value.receipt) && value.receipt.status !== 'score_rejected')) &&
    (value.state !== 'rejected' || isScoreRejection(value.rejection, submissionId)));
}

async function packageHasLegacyRawLog(filename, byteLength) {
  const info = await fs.lstat(filename).catch((error) => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return null;
  if (!info.isFile() || info.isSymbolicLink() || info.size !== byteLength) throw outboxError('replay_outbox_corrupt', 503);
  const handle = await fs.open(filename, 'r');
  try {
    const readBytes = async (length, position) => {
      const result = Buffer.alloc(length);
      for (let offset = 0; offset < length;) {
        const { bytesRead } = await handle.read(result, offset, length - offset, position + offset);
        if (!bytesRead) throw outboxError('replay_outbox_corrupt', 503);
        offset += bytesRead;
      }
      return result;
    };
    const prefix = await readBytes(12, 0);
    if (!['DWBEVID2', 'DWBPAIR1'].includes(prefix.toString('ascii', 0, 8))) throw outboxError('replay_outbox_corrupt', 503);
    const headerLength = prefix.readUInt32BE(8);
    if (headerLength < 2 || headerLength > 4096 || 12 + headerLength > byteLength) throw outboxError('replay_outbox_corrupt', 503);
    let header;
    try { header = JSON.parse((await readBytes(headerLength, 12)).toString('utf8')); }
    catch { throw outboxError('replay_outbox_corrupt', 503); }
    if (!Number.isSafeInteger(header?.replayLength) || header.replayLength < 0 ||
        !Number.isSafeInteger(header?.battleLogLength) || header.battleLogLength < 0 ||
        12 + headerLength + header.replayLength + header.battleLogLength !== byteLength) {
      throw outboxError('replay_outbox_corrupt', 503);
    }
    return header.battleLogLength > 0;
  } finally { await handle.close(); }
}

export function createParticipantReplayDiskOutbox({ directory, maxEntries = DEFAULT_MAX_ENTRIES, maxBytes = DEFAULT_MAX_BYTES, now = Date.now } = {}) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || !Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 50 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < MAX_PACKAGE_BYTES || maxBytes > 1024 * 1024 * 1024 || typeof now !== 'function') {
    throw new TypeError('Participant replay outbox settings are invalid.');
  }

  let serial = Promise.resolve();
  const exclusive = (operation) => {
    const result = serial.then(operation, operation);
    serial = result.catch(() => {});
    return result;
  };
  const stem = (eventCode, submissionId) => `${eventCode}-${submissionId}`;
  const manifestPath = (key) => path.join(directory, `${key}.json`);
  const packagePath = (key) => path.join(directory, `${key}.dwbevid`);

  async function readManifest(eventCode, submissionId) {
    try {
      const manifest = JSON.parse(await fs.readFile(manifestPath(stem(eventCode, submissionId)), 'utf8'));
      if (!validManifest(manifest, eventCode, submissionId)) throw outboxError('replay_outbox_corrupt', 503);
      return manifest;
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error?.statusCode ? error : outboxError('replay_outbox_unavailable', 503);
    }
  }

  async function pendingUsage(eventCode) {
    let names;
    try { names = await fs.readdir(directory); }
    catch (error) { if (error?.code === 'ENOENT') return { entries: 0, bytes: 0, latestCreatedAt: 0 }; throw error; }
    let entries = 0;
    let bytes = 0;
    let latestCreatedAt = 0;
    const pendingPackages = new Set();
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      let manifest;
      try { manifest = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')); }
      catch { throw outboxError('replay_outbox_corrupt', 503); }
      if (!validManifest(manifest, manifest?.eventCode, manifest?.submissionId) || name !== `${stem(manifest.eventCode, manifest.submissionId)}.json`) {
        throw outboxError('replay_outbox_corrupt', 503);
      }
      if (manifest.state === 'pending') {
        bytes += manifest.byteLength;
        if (manifest.eventCode === eventCode) {
          entries++;
          latestCreatedAt = Math.max(latestCreatedAt, Date.parse(manifest.createdAt));
        }
        pendingPackages.add(`${stem(manifest.eventCode, manifest.submissionId)}.dwbevid`);
      } else await fs.rm(packagePath(stem(manifest.eventCode, manifest.submissionId)), { force: true });
    }
    for (const name of names) if (name.endsWith('.dwbevid') && !pendingPackages.has(name)) await fs.rm(path.join(directory, name), { force: true });
    return { entries, bytes, latestCreatedAt };
  }

  async function enqueue({ eventCode, submissionId, bytes }) {
    return exclusive(async () => {
      if (!EVENT_CODE.test(eventCode || '') || !SUBMISSION_ID.test(submissionId || '') || !(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array) ||
          bytes.byteLength < 1 || bytes.byteLength > MAX_PACKAGE_BYTES) throw outboxError('invalid_replay_package', 400);
      const payload = Buffer.from(bytes);
      if (payload.length < 14 || !['DWBEVID2', 'DWBPAIR1'].includes(payload.toString('ascii', 0, 8))) {
        throw outboxError('invalid_replay_package', 400);
      }
      const headerLength = payload.readUInt32BE(8);
      if (headerLength < 2 || headerLength > 4096 || 12 + headerLength > payload.length) throw outboxError('invalid_replay_package', 400);
      let header;
      try { header = JSON.parse(payload.subarray(12, 12 + headerLength).toString('utf8')); }
      catch { throw outboxError('invalid_replay_package', 400); }
      if (!Number.isSafeInteger(header?.replayLength) || header.replayLength < 0 ||
          !Number.isSafeInteger(header?.battleLogLength) || header.battleLogLength < 0 ||
          12 + headerLength + header.replayLength + header.battleLogLength !== payload.length) {
        throw outboxError('invalid_replay_package', 400);
      }
      if (header.battleLogLength > 0 || header.battleLogFilename !== null ||
          header.battleLogSourcePath !== null || header.battleLogLastModified !== null) {
        throw outboxError('raw_battle_log_disallowed', 400);
      }
      const sha256 = createHash('sha256').update(payload).digest('hex');
      const key = stem(eventCode, submissionId);
      const existing = await readManifest(eventCode, submissionId);
      if (existing) {
        if (existing.sha256 !== sha256 || existing.byteLength !== payload.byteLength) throw outboxError('submission_id_conflict', 409);
        if (existing.state === 'confirmed') {
          await fs.rm(packagePath(key), { force: true });
          return { state: 'confirmed', receipt: existing.receipt };
        }
        if (existing.state === 'cancelled') return { state: 'cancelled' };
        if (existing.state === 'rejected') {
          await fs.rm(packagePath(key), { force: true });
          return { state: 'rejected', rejection: existing.rejection };
        }
        let savedPayload;
        try { savedPayload = await fs.readFile(packagePath(key)); } catch (error) { if (error?.code !== 'ENOENT') throw outboxError('replay_outbox_unavailable', 503); }
        if (!savedPayload || createHash('sha256').update(savedPayload).digest('hex') !== sha256) {
          await writeFileAtomically(packagePath(key), payload);
        }
        return { state: 'pending', sha256 };
      }

      const usage = await pendingUsage(eventCode);
      if (usage.entries >= maxEntries || usage.bytes + payload.byteLength > maxBytes) throw outboxError('replay_outbox_full', 429);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const currentTime = now();
      if (!Number.isSafeInteger(currentTime) || currentTime < 0) throw outboxError('replay_outbox_clock_invalid', 503);
      const createdAt = new Date(Math.max(currentTime, usage.latestCreatedAt + 1)).toISOString();
      const manifest = { version: 1, eventCode, submissionId, sha256, byteLength: payload.byteLength, state: 'pending', createdAt };
      let orphan;
      try { orphan = await fs.readFile(packagePath(key)); } catch (error) { if (error?.code !== 'ENOENT') throw outboxError('replay_outbox_unavailable', 503); }
      if (orphan) {
        if (createHash('sha256').update(orphan).digest('hex') !== sha256) await writeFileAtomically(packagePath(key), payload);
      } else await writeFileAtomically(packagePath(key), payload, { replace: false });
      try { await writeFileAtomically(manifestPath(key), JSON.stringify(manifest), { replace: false }); }
      catch (error) { await fs.rm(packagePath(key), { force: true }).catch(() => {}); throw error; }
      return { state: 'pending', sha256 };
    });
  }

  async function saveReceipt({ eventCode, submissionId, sha256, receipt }) {
    return exclusive(async () => {
      if (!EVENT_CODE.test(eventCode || '') || !SUBMISSION_ID.test(submissionId || '') || !/^[a-f0-9]{64}$/.test(sha256 || '') ||
          !receipt || typeof receipt !== 'object' || Array.isArray(receipt) || receipt.status === 'score_rejected') throw outboxError('replay_outbox_receipt_invalid', 400);
      const key = stem(eventCode, submissionId);
      const manifest = await readManifest(eventCode, submissionId);
      if (!manifest || manifest.state !== 'pending' || manifest.sha256 !== sha256) throw outboxError('replay_outbox_claim_missing', 409);
      const confirmed = { ...manifest, state: 'confirmed', receipt };
      await writeFileAtomically(manifestPath(key), JSON.stringify(confirmed));
      await fs.rm(packagePath(key), { force: true });
      return true;
    });
  }

  async function saveRejection({ eventCode, submissionId, sha256, rejection }) {
    return exclusive(async () => {
      if (!EVENT_CODE.test(eventCode || '') || !SUBMISSION_ID.test(submissionId || '') || !/^[a-f0-9]{64}$/.test(sha256 || '') ||
          !isScoreRejection(rejection, submissionId)) throw outboxError('replay_outbox_rejection_invalid', 400);
      const key = stem(eventCode, submissionId);
      const manifest = await readManifest(eventCode, submissionId);
      if (!manifest || manifest.state !== 'pending' || manifest.sha256 !== sha256) throw outboxError('replay_outbox_claim_missing', 409);
      // Match the occurrence and score-only package before recording a terminal outcome.
      const bytes = await fs.readFile(packagePath(key));
      if (bytes.byteLength !== manifest.byteLength || createHash('sha256').update(bytes).digest('hex') !== sha256) throw outboxError('replay_outbox_corrupt', 503);
      const header = JSON.parse(bytes.subarray(12, 12 + bytes.readUInt32BE(8)).toString('utf8'));
      if (!header.scoreMetrics || header.replayLength !== 0 || header.battleLogLength !== 0 || header.gameId !== rejection.gameId) throw outboxError('replay_outbox_rejection_invalid', 400);
      const terminal = { ...manifest, state: 'rejected', rejection: { status: rejection.status, error: rejection.error, submissionId, gameId: rejection.gameId } };
      await writeFileAtomically(manifestPath(key), JSON.stringify(terminal));
      await fs.rm(packagePath(key), { force: true });
      return true;
    });
  }

  async function readPackage({ eventCode, submissionId }) {
    return exclusive(async () => {
      if (!EVENT_CODE.test(eventCode || '') || !SUBMISSION_ID.test(submissionId || '')) return null;
      const manifest = await readManifest(eventCode, submissionId);
      if (!manifest || manifest.state !== 'pending') return null;
      if (await packageHasLegacyRawLog(packagePath(stem(eventCode, submissionId)), manifest.byteLength)) {
        await discardLegacyPackage(manifest);
        throw outboxError('raw_battle_log_disallowed', 409);
      }
      const bytes = await fs.readFile(packagePath(stem(eventCode, submissionId)));
      if (bytes.byteLength !== manifest.byteLength || createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
        throw outboxError('replay_outbox_corrupt', 503);
      }
      return bytes;
    });
  }

  async function discardLegacyPackage(manifest) {
    const key = stem(manifest.eventCode, manifest.submissionId);
    await writeFileAtomically(manifestPath(key), JSON.stringify({ ...manifest, state: 'cancelled' }));
    await fs.rm(packagePath(key), { force: true });
  }

  async function purgeLegacyRawLogs() {
    return exclusive(async () => {
      let names;
      try { names = await fs.readdir(directory); }
      catch (error) { if (error?.code === 'ENOENT') return 0; throw outboxError('replay_outbox_unavailable', 503); }
      let removed = 0;
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        let manifest;
        try { manifest = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')); }
        catch { throw outboxError('replay_outbox_corrupt', 503); }
        if (!validManifest(manifest, manifest?.eventCode, manifest?.submissionId) || name !== `${stem(manifest.eventCode, manifest.submissionId)}.json`) {
          throw outboxError('replay_outbox_corrupt', 503);
        }
        if (manifest.state !== 'pending') {
          await fs.rm(packagePath(stem(manifest.eventCode, manifest.submissionId)), { force: true });
          continue;
        }
        let containsLog;
        try { containsLog = await packageHasLegacyRawLog(packagePath(stem(manifest.eventCode, manifest.submissionId)), manifest.byteLength); }
        catch (error) {
          if (error?.message !== 'replay_outbox_corrupt') throw error;
          await discardLegacyPackage(manifest);
          removed += 1;
          continue;
        }
        if (containsLog !== false) {
          await discardLegacyPackage(manifest);
          removed += 1;
        }
      }
      return removed;
    });
  }

  async function listPending({ eventCode }) {
    return exclusive(async () => {
      if (!EVENT_CODE.test(eventCode || '')) throw outboxError('invalid_event_code', 400);
      let names;
      try { names = await fs.readdir(directory); }
      catch (error) { if (error?.code === 'ENOENT') return []; throw outboxError('replay_outbox_unavailable', 503); }
      const pending = [];
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        let manifest;
        try { manifest = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')); }
        catch { throw outboxError('replay_outbox_corrupt', 503); }
        if (!validManifest(manifest, manifest?.eventCode, manifest?.submissionId) || name !== `${stem(manifest.eventCode, manifest.submissionId)}.json`) {
          throw outboxError('replay_outbox_corrupt', 503);
        }
        if (manifest.state !== 'pending') {
          await fs.rm(packagePath(stem(manifest.eventCode, manifest.submissionId)), { force: true });
          continue;
        }
        let containsLog;
        try { containsLog = await packageHasLegacyRawLog(packagePath(stem(manifest.eventCode, manifest.submissionId)), manifest.byteLength); }
        catch (error) {
          if (error?.message !== 'replay_outbox_corrupt') throw error;
          await discardLegacyPackage(manifest);
          continue;
        }
        if (containsLog !== false) {
          await discardLegacyPackage(manifest);
          continue;
        }
        if (manifest.eventCode === eventCode) {
          pending.push({ eventCode, submissionId: manifest.submissionId, sha256: manifest.sha256, byteLength: manifest.byteLength, createdAt: manifest.createdAt });
        }
      }
      return pending.sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt) || left.submissionId.localeCompare(right.submissionId));
    });
  }

  async function lookup({ eventCode, submissionId }) {
    return exclusive(async () => {
      if (!EVENT_CODE.test(eventCode || '') || !SUBMISSION_ID.test(submissionId || '')) throw outboxError('invalid_submission_id', 400);
      const manifest = await readManifest(eventCode, submissionId);
      return manifest ? { state: manifest.state, sha256: manifest.sha256, byteLength: manifest.byteLength, receipt: manifest.receipt || null, ...(manifest.state === 'rejected' ? { rejection: manifest.rejection } : {}) } : null;
    });
  }

  async function clearPending({ eventCode, submissionId }) {
    return exclusive(async () => {
      if (!EVENT_CODE.test(eventCode || '') || !SUBMISSION_ID.test(submissionId || '')) throw outboxError('invalid_submission_id', 400);
      const key = stem(eventCode, submissionId);
      const manifest = await readManifest(eventCode, submissionId);
      if (!manifest) return { state: 'missing' };
      if (manifest.state === 'confirmed') return { state: 'confirmed', receipt: manifest.receipt };
      if (manifest.state === 'cancelled') return { state: 'cancelled' };
      if (manifest.state === 'rejected') return { state: 'rejected' };
      await writeFileAtomically(manifestPath(key), JSON.stringify({ ...manifest, state: 'cancelled' }));
      await fs.rm(packagePath(key), { force: true });
      return { state: 'cancelled' };
    });
  }

  return Object.freeze({ enqueue, saveReceipt, saveRejection, readPackage, listPending, lookup, clearPending, purgeLegacyRawLogs });
}
