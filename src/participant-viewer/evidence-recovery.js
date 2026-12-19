const DB_NAME = 'dwbot-participant-scores-only-v3';
const STORE_NAME = 'pendingEvidence';
const MAX_REPLAY_BYTES = 64 * 1024 * 1024;
const MAX_LOG_BYTES = 16 * 1024 * 1024;
const MAX_QUEUE_ITEMS = 5;
const MAX_QUEUE_BYTES = 160 * 1024 * 1024;
const OPEN_TIMEOUT_MS = 10_000;
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;

export function scoreDeliveryFailure(error, draft) {
  const body = error?.responseBody;
  const rejected = error?.status === 403 && body?.status === 'score_rejected' &&
    body?.error === 'score_occurrence_rejected' && typeof draft?.id === 'string' &&
    typeof draft?.gameId === 'string' && body.submissionId === draft.id && body.gameId === draft.gameId;
  return rejected
    ? { terminal: true, message: 'Score not received: you are not eligible for this scheduled game. Check your game selection or contact the organizer. Reference: ' + draft.id }
    : { terminal: false, message: 'Delivery was not confirmed. Use Send reviewed value to retry the same submission.' };
}

export function buildReplayUpload(replayFile, logFile, sourcePath, gameId, scoreMetrics, arenaId) {
  if (logFile) throw new Error('raw_battle_log_disallowed');
  let scores;
  if (scoreMetrics !== undefined) {
    const entries = scoreMetrics && Object.entries(scoreMetrics);
    if (!gameId || entries?.length !== 1 ||
        !['damage', 'kills'].includes(entries[0][0]) ||
        !Number.isSafeInteger(entries[0][1]) || entries[0][1] < 0) {
      throw new Error('invalid_score_metrics');
    }
    scores = Object.fromEntries(entries);
  }
  if (arenaId !== undefined && (!scores || replayFile || typeof arenaId !== 'string' || !/^[0-9]{1,40}$/.test(arenaId))) throw new Error('invalid_score_battle_reference');
  const header = new TextEncoder().encode(JSON.stringify({
    replayFilename: replayFile?.name ?? null, replayLength: replayFile?.size ?? 0,
    battleLogFilename: null, battleLogLength: 0,
    battleLogSourcePath: null, battleLogLastModified: null,
    ...(gameId ? { gameId } : {}),
    ...(scores ? { scoreMetrics: scores } : {}),
    ...(arenaId === undefined ? {} : { arenaId }),
  }));
  if (header.length > 4096) throw new Error('invalid_submission_package');
  const prefix = new Uint8Array(12);
  prefix.set(new TextEncoder().encode('DWBEVID2'));
  new DataView(prefix.buffer).setUint32(8, header.length, false);
  const parts = [prefix, header];
  if (replayFile) parts.push(replayFile);
  return new Blob(parts);
}

export function decodeReplayUploadPackage(value, { allowScoreMetrics = false } = {}) {
  const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : ArrayBuffer.isView(value)
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : null;
  if (!bytes || bytes.byteLength < 14 || new TextDecoder().decode(bytes.subarray(0, 8)) !== 'DWBEVID2') throw new Error('invalid_replay_package');
  const headerLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, false);
  if (headerLength < 2 || headerLength > 4096 || 12 + headerLength > bytes.byteLength) throw new Error('invalid_replay_package');
  let header;
  try { header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(12, 12 + headerLength))); }
  catch { throw new Error('invalid_replay_package'); }
  if (header?.battleLogLength > 0) throw new Error('raw_battle_log_disallowed');
  const baseKeys = ['battleLogFilename', 'battleLogLastModified', 'battleLogLength', 'battleLogSourcePath', 'replayFilename', 'replayLength'];
  const keys = header && typeof header === 'object' && !Array.isArray(header) ? Object.keys(header).sort() : [];
  const hasScores = keys.includes('scoreMetrics');
  const expected = [...baseKeys, ...(keys.includes('gameId') ? ['gameId'] : []), ...(allowScoreMetrics && hasScores ? ['scoreMetrics'] : []), ...(allowScoreMetrics && hasScores && keys.includes('arenaId') ? ['arenaId'] : [])].sort();
  if (keys.join(',') !== expected.join(',') || !Number.isSafeInteger(header.replayLength) || header.replayLength < 0 || header.replayLength > MAX_REPLAY_BYTES ||
      !Number.isSafeInteger(header.battleLogLength) || header.battleLogLength < 0 || header.battleLogLength > MAX_LOG_BYTES ||
      12 + headerLength + header.replayLength + header.battleLogLength !== bytes.byteLength ||
      (header.gameId !== undefined && (typeof header.gameId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(header.gameId)))) throw new Error('invalid_replay_package');
  const replayNameValid = header.replayLength === 0 ? header.replayFilename === null : typeof header.replayFilename === 'string';
  const logNameValid = header.battleLogLength === 0
    ? header.battleLogFilename === null && header.battleLogLastModified === null && header.battleLogSourcePath === null
    : header.battleLogFilename === 'python.log' && Number.isSafeInteger(header.battleLogLastModified) && header.battleLogLastModified >= 0 &&
      ['profile/python.log', 'python.log'].includes(header.battleLogSourcePath);
  if (!replayNameValid || !logNameValid || (header.replayLength === 0 && header.battleLogLength === 0 && !hasScores)) throw new Error('invalid_replay_package');
  if (hasScores) {
    if (!header.scoreMetrics || typeof header.scoreMetrics !== 'object' || Array.isArray(header.scoreMetrics) || header.battleLogLength !== 0) throw new Error('invalid_score_metrics');
    buildReplayUpload(null, null, null, header.gameId, header.scoreMetrics, header.arenaId);
    if (header.arenaId !== undefined && header.replayLength !== 0) throw new Error('invalid_score_battle_reference');
  }
  const dataOffset = 12 + headerLength;
  const replay = header.replayLength ? new File([bytes.subarray(dataOffset, dataOffset + header.replayLength)], header.replayFilename) : null;
  const logOffset = dataOffset + header.replayLength;
  const log = header.battleLogLength ? new File([bytes.subarray(logOffset)], 'python.log', { lastModified: header.battleLogLastModified }) : null;
  if ((replay && !validFile(replay, 'replay')) || (log && !validFile(log, 'log'))) throw new Error('invalid_replay_package');
  return { replay, log, logSourcePath: header.battleLogSourcePath || 'profile/python.log', gameId: header.gameId ?? null, ...(hasScores ? { scoreMetrics: header.scoreMetrics } : {}), ...(header.arenaId === undefined ? {} : { arenaId: header.arenaId }) };
}

function validFile(file, kind) {
  if (!file || typeof file.name !== 'string' || typeof file.size !== 'number' || typeof file.slice !== 'function') return false;
  if (kind === 'replay') return file.name.toLowerCase().endsWith('.wowsreplay') && file.size >= 5 && file.size <= MAX_REPLAY_BYTES;
  return file.name.toLowerCase() === 'python.log' && file.size >= 1 && file.size <= MAX_LOG_BYTES;
}

function openDatabase(indexedDBImpl, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!indexedDBImpl) { reject(new Error('browser_storage_unavailable')); return; }
    let request;
    try { request = indexedDBImpl.open(DB_NAME, 2); } catch (error) { reject(error); return; }
    let settled = false;
    const timeout = setTimeout(() => {
      settled = true;
      reject(new Error('browser_storage_unavailable'));
    }, timeoutMs);
    const settle = (callback, value) => {
      if (settled) return false;
      settled = true;
      clearTimeout(timeout);
      callback(value);
      return true;
    };
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME, { keyPath: 'eventCode' });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (!settle(resolve, db)) db.close();
    };
    request.onerror = () => settle(reject, request.error || new Error('browser_storage_unavailable'));
    // A blocked open can later succeed. Keep waiting until success or timeout;
    // a late success is closed above so it cannot leak a database connection.
    request.onblocked = () => {};
  });
}

async function withStore(indexedDBImpl, mode, action, timeoutMs) {
  const db = await openDatabase(indexedDBImpl, timeoutMs);
  try {
    return await new Promise((resolve, reject) => {
      let transaction;
      try {
        transaction = db.transaction(STORE_NAME, mode);
        let requestCompleted = false;
        let result;
        transaction.oncomplete = () => {
          if (requestCompleted) resolve(result);
          else reject(new Error('browser_storage_unavailable'));
        };
        transaction.onerror = () => reject(transaction.error || new Error('browser_storage_unavailable'));
        transaction.onabort = () => reject(transaction.error || new Error('browser_storage_unavailable'));
        const operation = action(transaction.objectStore(STORE_NAME), transaction);
        const request = operation?.request || operation;
        const mapResult = operation?.mapResult;
        if (!request || typeof request !== 'object') throw new Error('browser_storage_unavailable');
        request.onsuccess = () => {
          try { result = typeof mapResult === 'function' ? mapResult(request.result, transaction) : request.result; requestCompleted = true; }
          catch (error) { reject(error); }
        };
        request.onerror = () => reject(request.error || new Error('browser_storage_unavailable'));
      } catch (error) { reject(error); }
    });
  } finally { db.close(); }
}

function validOpenTimeout(timeoutMs) {
  return Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 60_000;
}

function evidenceQueue(record) {
  if (Array.isArray(record?.queue)) return record.queue;
  return record?.submissionId ? [record] : [];
}

// Old IndexedDB rows may contain both a replay and a retired log. Leave the
// original row alone. A separate replay-only key also remembers an empty queue,
// so clearing a recovered submission cannot re-import it on the next launch.
async function withEventQueue(eventCode,indexedDBImpl,action,timeoutMs) {
  const legacy=await withStore(indexedDBImpl,'readonly',store=>({
    request:store.get(eventCode),
    mapResult(record){
      const source=evidenceQueue(record);
      return source.some(item=>item?.log)?source.filter(item=>item && !item.log && item.replay):null;
    }
  }),timeoutMs);
  if(legacy===null)return withStore(indexedDBImpl,'readwrite',action,timeoutMs);
  const key='replays:'+eventCode;
  return withStore(indexedDBImpl,'readwrite',store=>{
    const scoped={
      get:()=>store.get(key),
      put:({queue})=>store.put({eventCode:key,queue}),
      delete:()=>store.put({eventCode:key,queue:[]}),
    };
    const operation=action(scoped,{objectStore:()=>scoped});
    if(!operation?.mapResult)return operation;
    return {request:operation.request,mapResult:record=>operation.mapResult(record??{eventCode,queue:legacy})};
  },timeoutMs);
}

function evidenceBytes(record) {
  return (record.replay?.size || 0) + (record.log?.size || 0);
}

function validPendingRecord(record, now) {
  return Boolean(record && Number.isFinite(record.savedAt) && record.savedAt <= now + 60_000 &&
    (!record.replay || validFile(record.replay, 'replay')) && (!record.log || validFile(record.log, 'log')) && (record.replay || record.log) &&
    /^[A-Za-z0-9_-]{16,100}$/.test(record.submissionId || '') && (record.queued === undefined || typeof record.queued === 'boolean') &&
    (record.held === undefined || typeof record.held === 'boolean') && ['profile/python.log', 'python.log'].includes(record.logSourcePath || 'profile/python.log') &&
    (record.gameId == null || (typeof record.gameId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(record.gameId))) &&
    (record.retryNotBefore === undefined || (Number.isSafeInteger(record.retryNotBefore) && record.retryNotBefore >= 0)));
}

export async function loadPendingEvidenceQueue(eventCode, { indexedDBImpl = globalThis.indexedDB, now = Date.now, openTimeoutMs = OPEN_TIMEOUT_MS, diskOrder = [] } = {}) {
  if (typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode) || !validOpenTimeout(openTimeoutMs)) return [];
  try {
    return await withEventQueue(eventCode,indexedDBImpl, (store, transaction) => ({
      request: store.get(eventCode),
      mapResult(record) {
        if (!record) return [];
        const source = evidenceQueue(record);
        const seen = new Set();
        const storedQueue = source.filter((item) => {
          if (item?.log || !validPendingRecord(item, now()) || seen.has(item.submissionId)) return false;
          seen.add(item.submissionId);
          return true;
        });
        const queue = storedQueue.map((item) => ({ ...item, eventCode, queued: item.queued === true, retryNotBefore: item.retryNotBefore || 0 }));
        if (diskOrder.length) {
          const ranks = new Map(diskOrder.map((id, index) => [id, index]));
          queue.sort((left, right) => (ranks.get(left.submissionId) ?? diskOrder.length) -
            (ranks.get(right.submissionId) ?? diskOrder.length));
        }
        if (storedQueue.length) transaction.objectStore(STORE_NAME).put({ eventCode, queue });
        else store.delete(eventCode);
        return queue;
      },
    }), openTimeoutMs);
  } catch { return []; }
}

export async function savePendingEvidence(eventCode, { replay = null, log = null, logSourcePath = 'profile/python.log', submissionId, gameId = null, queued = false, onlyIfMissing = false } = {},
  { indexedDBImpl = globalThis.indexedDB, now = Date.now, openTimeoutMs = OPEN_TIMEOUT_MS } = {}) {
  if (typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode) || !replay || log ||
      !validFile(replay, 'replay') ||
      !['profile/python.log', 'python.log'].includes(logSourcePath) || !/^[A-Za-z0-9_-]{16,100}$/.test(submissionId || '') || typeof queued !== 'boolean' ||
      (gameId !== null && (typeof gameId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(gameId))) || !validOpenTimeout(openTimeoutMs)) return false;
  try {
    return await withEventQueue(eventCode,indexedDBImpl, (store) => ({
      request: store.get(eventCode),
      mapResult(existing) {
        const queue = evidenceQueue(existing);
        if (queue.some((item) => item?.log)) return false;
        const index = queue.findIndex((item) => item.submissionId === submissionId);
        if (index >= 0 && onlyIfMissing) return true;
        if (index >= 0 && queue[index].held === true) return false;
        const item = { eventCode, savedAt: Number.isFinite(queue[index]?.savedAt) ? queue[index].savedAt : now(), replay, log, logSourcePath,
          submissionId, gameId, queued, retryNotBefore: queue[index]?.retryNotBefore ?? 0 };
        if (index >= 0) queue[index] = item;
        else {
          if (queue.length >= MAX_QUEUE_ITEMS || queue.reduce((total, pending) => total + evidenceBytes(pending), evidenceBytes(item)) > MAX_QUEUE_BYTES) return false;
          queue.push(item);
        }
        store.put({ eventCode, queue });
        return true;
      },
    }), openTimeoutMs) === true;
  } catch { return false; }
}

export async function markPendingEvidenceQueued(eventCode, submissionId, { queued = true, retryNotBefore, hold = false, indexedDBImpl = globalThis.indexedDB, openTimeoutMs = OPEN_TIMEOUT_MS } = {}) {
  if (typeof hold !== 'boolean' || (hold && queued)) return false;
  if (retryNotBefore !== undefined && (!Number.isSafeInteger(retryNotBefore) || retryNotBefore < 0)) return false;
  if (typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode) || !/^[A-Za-z0-9_-]{16,100}$/.test(submissionId || '') || typeof queued !== 'boolean' || !validOpenTimeout(openTimeoutMs)) return false;
  try {
    return await withEventQueue(eventCode,indexedDBImpl, (store, transaction) => ({
      request: store.get(eventCode),
      mapResult(record) {
        const queue = evidenceQueue(record);
        if (queue.some((item) => item?.log)) return false;
        const item = queue.find((entry) => entry.submissionId === submissionId);
        if (!item || item.log || (item.held === true && queued)) return false;
        item.queued = queued;
        if (hold) item.held = true;
        if (retryNotBefore !== undefined) item.retryNotBefore = Math.max(item.retryNotBefore || 0, retryNotBefore);
        transaction.objectStore(STORE_NAME).put({ eventCode, queue });
        return true;
      },
    }), openTimeoutMs);
  } catch { return false; }
}

export async function loadPendingEvidence(eventCode, { submissionId = null, ...options } = {}) {
  if (submissionId !== null && !/^[A-Za-z0-9_-]{16,100}$/.test(submissionId)) return null;
  const queue = await loadPendingEvidenceQueue(eventCode, options);
  return submissionId === null ? queue[0] || null : queue.find((item) => item.submissionId === submissionId) || null;
}

export async function clearPendingEvidence(eventCode, { indexedDBImpl = globalThis.indexedDB, openTimeoutMs = OPEN_TIMEOUT_MS, submissionId = null } = {}) {
  if (typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode) || !validOpenTimeout(openTimeoutMs)) return false;
  if (submissionId !== null && !/^[A-Za-z0-9_-]{16,100}$/.test(submissionId)) return false;
  try {
    return await withEventQueue(eventCode,indexedDBImpl, (store) => {
      if (submissionId === null) return store.delete(eventCode);
      return { request: store.get(eventCode), mapResult(record) {
        const queue = evidenceQueue(record);
        const remaining = queue.filter((item) => item.submissionId !== submissionId);
        if (remaining.length === queue.length) return false;
        if (remaining.length) store.put({ eventCode, queue: remaining });
        else store.delete(eventCode);
        return true;
      } };
    }, openTimeoutMs).then((result) => submissionId === null || result === true);
  }
  catch { return false; }
}
