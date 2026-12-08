import test from 'node:test';
import assert from 'node:assert/strict';
import { clearAllParticipantDrafts, clearParticipantDraft, loadParticipantDraft, saveParticipantDraft } from '../src/participant-viewer/session-recovery.js';
import { buildReplayUpload, clearPendingEvidence, decodeReplayUploadPackage, loadPendingEvidence, loadPendingEvidenceQueue, markPendingEvidenceQueued, purgeLegacyPendingLogs, savePendingEvidence } from '../src/participant-viewer/evidence-recovery.js';
import { decodeReplaySubmissionPackage } from '../src/domain/replay-submission-package.js';
import { startParticipantViewer } from '../src/participant-viewer/server.js';

test('Reader Blob upload preserves replay, score value, and game assignment without a raw log', async () => {
  const replayBytes = Buffer.from([0x12, 0x32, 0x34, 0x11, 0x01]);
  const replay = new File([replayBytes], 'battle.wowsreplay');
  const body = buildReplayUpload(replay, null, null, 'game_1', { damage: 123 });
  const parsed = decodeReplaySubmissionPackage({ bytes: Buffer.from(await body.arrayBuffer()), rejectRawLog: true, allowScoreMetrics: true });
  assert.deepEqual(parsed.replay.bytes, replayBytes);
  assert.equal(parsed.battleLog, null);
  assert.deepEqual(parsed.scoreMetrics, { damage: 123 });
  assert.equal(parsed.gameId, 'game_1');
});

test('recovered replay packages reproduce the original upload bytes and reject truncation', async () => {
  const replay = new File(['replay bytes'], '戦闘.wowsreplay');
  for (const [replayFile, scoreMetrics] of [[replay, { damage: 123 }], [replay, undefined], [null, { damage: 123 }]]) {
    const original = Buffer.from(await buildReplayUpload(replayFile, null, null, 'game_1', scoreMetrics).arrayBuffer());
    const restored = decodeReplayUploadPackage(original, { allowScoreMetrics: true });
    const rebuilt = buildReplayUpload(restored.replay, restored.log, restored.logSourcePath, restored.gameId, restored.scoreMetrics);
    assert.deepEqual(Buffer.from(await rebuilt.arrayBuffer()), original);
    assert.throws(() => decodeReplayUploadPackage(original.subarray(0, -1)), /invalid_replay_package/);
  }
});

function memoryStorage(values = new Map()) {
  return { values, get length() { return values.size; }, key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
}

function memoryIndexedDB({ abortTransactions = false, blockedOpenDelayMs = null } = {}) {
  const records = new Map();
  const stats = { closedConnections: 0 };
  const factory = { open() {
    const db = {
      objectStoreNames: { contains: () => true },
      createObjectStore() {},
      transaction() {
        const transaction = { error: null, objectStore() { return {
          put(value) { return requestResult(value, transaction, () => records.set(value.eventCode, value)); },
          get(key) { return requestResult(records.get(key), transaction); },
          delete(key) { return requestResult(undefined, transaction, () => records.delete(key)); },
          openCursor() {
            const keys = [...records.keys()];
            let index = 0;
            const request = {};
            const advance = () => queueMicrotask(() => {
              if (index >= keys.length) {
                request.result = null;
                request.onsuccess?.();
                queueMicrotask(() => {
                  if (abortTransactions) {
                    transaction.error = new Error('synthetic_transaction_aborted');
                    transaction.onabort?.();
                  } else transaction.oncomplete?.();
                });
                return;
              }
              const key = keys[index];
              request.result = {
                value: records.get(key),
                update(value) { records.set(key, value); },
                delete() { records.delete(key); },
                continue() { index += 1; advance(); },
              };
              request.onsuccess?.();
            });
            advance();
            return request;
          },
        }; } };
        return transaction;
      },
      close() { stats.closedConnections += 1; },
    };
    const request = { result: db };
    if (blockedOpenDelayMs === null) queueMicrotask(() => request.onsuccess?.());
    else {
      queueMicrotask(() => request.onblocked?.());
      setTimeout(() => request.onsuccess?.(), blockedOpenDelayMs);
    }
    return request;
  } };
  function requestResult(result, transaction, commit) {
    const request = { result };
    queueMicrotask(() => {
      request.onsuccess?.();
      queueMicrotask(() => {
        if (abortTransactions) {
          transaction.error = new Error('synthetic_transaction_aborted');
          transaction.onabort?.();
        } else {
          commit?.();
          transaction.oncomplete?.();
        }
      });
    });
    return request;
  }
  return { factory, records, stats };
}

test('participant drafts survive a refresh and a reopened tab in the same browser profile', () => {
  const storage = memoryStorage();
  const draft = { fields: { chat: 'Please check my score' }, retry: { idempotencyKey: 'stable-key' } };
  assert.equal(saveParticipantDraft('EVENT_1', draft, { storage, now: () => 1000 }), true);
  const reopenedTabStorage = memoryStorage(storage.values);
  assert.deepEqual(loadParticipantDraft('EVENT_1', { storage: reopenedTabStorage, now: () => 2000 }), draft);
  assert.equal(loadParticipantDraft('EVENT_2', { storage: reopenedTabStorage, now: () => 2000 }), null);
});

test('legacy session-only drafts migrate to persistent browser-profile storage', () => {
  const local = memoryStorage();
  const legacySession = memoryStorage();
  const draft = { fields: { support: 'Synthetic question' } };
  legacySession.setItem('dwbot-participant-draft-v1:EVENT_1', JSON.stringify({ savedAt: 1000, draft }));
  assert.deepEqual(loadParticipantDraft('EVENT_1', { storage: local, legacyStorage: legacySession, now: () => 2000 }), draft);
  assert.equal(local.getItem('dwbot-participant-draft-v1:EVENT_1') !== null, true);
  assert.equal(legacySession.getItem('dwbot-participant-draft-v1:EVENT_1'), null);
  assert.equal(clearParticipantDraft('EVENT_1', { storage: local, legacyStorage: legacySession }), true);
  assert.equal(local.getItem('dwbot-participant-draft-v1:EVENT_1'), null);
});

test('sign-out clears every event draft from browser profile and legacy tab storage', () => {
  const local = memoryStorage();
  const legacySession = memoryStorage();
  local.setItem('dwbot-participant-draft-v1:EVENT_1', 'one');
  local.setItem('dwbot-participant-draft-v1:EVENT_2', 'two');
  local.setItem('unrelated-browser-key', 'keep');
  legacySession.setItem('dwbot-participant-draft-v1:EVENT_3', 'three');
  assert.equal(clearAllParticipantDrafts({ storage: local, legacyStorage: legacySession }), true);
  assert.equal(local.getItem('dwbot-participant-draft-v1:EVENT_1'), null);
  assert.equal(local.getItem('dwbot-participant-draft-v1:EVENT_2'), null);
  assert.equal(legacySession.getItem('dwbot-participant-draft-v1:EVENT_3'), null);
  assert.equal(local.getItem('unrelated-browser-key'), 'keep');
});

test('sign-out reports failure when persistent draft storage cannot be cleared', () => {
  const blocked = { get length() { throw new Error('blocked'); }, key() { return null; }, removeItem() { throw new Error('blocked'); } };
  assert.equal(clearAllParticipantDrafts({ storage: blocked }), false);
});

test('sign-out does not report complete cleanup when only legacy tab storage is available', () => {
  const legacySession = memoryStorage();
  legacySession.setItem('dwbot-participant-draft-v1:EVENT_1', 'synthetic-draft');
  assert.equal(clearAllParticipantDrafts({ legacyStorage: legacySession }), false);
  assert.equal(legacySession.getItem('dwbot-participant-draft-v1:EVENT_1'), null);
});

test('expired, oversized, malformed, and invalid-event drafts are rejected', () => {
  const storage = memoryStorage();
  assert.equal(saveParticipantDraft('../EVENT', { fields: {} }, { storage }), false);
  assert.equal(saveParticipantDraft('EVENT_1', { text: 'x'.repeat(25_000) }, { storage }), false);
  storage.setItem('dwbot-participant-draft-v1:EVENT_1', '{');
  assert.equal(loadParticipantDraft('EVENT_1', { storage }), null);
  assert.equal(saveParticipantDraft('EVENT_2', { fields: { chat: 'draft' } }, { storage, now: () => 1 }), true);
  assert.equal(loadParticipantDraft('EVENT_2', { storage, now: () => 1 + 24 * 60 * 60 * 1000 + 1 }), null);
});

test('storage exceptions fail safely and drafts can be explicitly cleared', () => {
  const storage = memoryStorage();
  assert.equal(saveParticipantDraft('EVENT_1', { fields: {} }, { storage }), true);
  assert.equal(clearParticipantDraft('EVENT_1', { storage }), true);
  assert.equal(loadParticipantDraft('EVENT_1', { storage }), null);
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  assert.equal(saveParticipantDraft('EVENT_1', { fields: {} }, { storage: blocked }), false);
  assert.equal(loadParticipantDraft('EVENT_1', { storage: blocked }), null);
  assert.equal(clearParticipantDraft('EVENT_1', { storage: blocked }), false);
});

test('participant viewer serves the draft-recovery module to the browser', async () => {
  const app = await startParticipantViewer({ gatewayUrl: 'https://feed.example.invalid', eventCode: 'EVENT_1' });
  try {
    const response = await fetch(app.origin + '/session-recovery.js');
    assert.equal(response.status, 200);
    assert.match(await response.text(), /saveParticipantDraft/);
    const evidenceResponse = await fetch(app.origin + '/evidence-recovery.js');
    assert.equal(evidenceResponse.status, 200);
    assert.match(await evidenceResponse.text(), /savePendingEvidence/);
    const tabSyncResponse = await fetch(app.origin + '/evidence-tab-sync.js');
    assert.equal(tabSyncResponse.status, 200);
    assert.match(await tabSyncResponse.text(), /createEvidenceTabSync/);
  } finally { await app.close(); }
});

test('selected evidence is opt-in, event-scoped, size-validated, and retained until confirmed or deleted', async () => {
  const { factory, records } = memoryIndexedDB();
  const replay = new File([new Uint8Array(5)], 'battle.wowsreplay');
  const log = new File(['synthetic log'], 'python.log');
  const submissionId = 'synthetic-idempotency-0001';
  assert.equal(await savePendingEvidence('EVENT_1', { replay, log, submissionId, gameId: 'game_1' }, { indexedDBImpl: factory, now: () => 1000 }), false);
  assert.equal(await savePendingEvidence('EVENT_1', { replay, submissionId, gameId: 'game_1' }, { indexedDBImpl: factory, now: () => 1000 }), true);
  assert.equal(records.has('EVENT_1'), true);
  const restored = await loadPendingEvidence('EVENT_1', { indexedDBImpl: factory, now: () => 2000 });
  assert.equal(restored.replay.name, 'battle.wowsreplay');
  assert.equal(restored.log, null);
  assert.equal(restored.submissionId, submissionId);
  assert.equal(restored.gameId, 'game_1');
  assert.equal(restored.queued, false);
  assert.equal(await loadPendingEvidence('EVENT_2', { indexedDBImpl: factory, now: () => 2000 }), null);
  assert.equal(await savePendingEvidence('../EVENT', { replay, submissionId }, { indexedDBImpl: factory }), false);
  assert.equal(await savePendingEvidence('EVENT_2', { replay: new File(['bad'], 'bad.txt'), submissionId }, { indexedDBImpl: factory }), false);
  assert.equal((await loadPendingEvidence('EVENT_1', { indexedDBImpl: factory, now: () => 1000 + 30 * 24 * 60 * 60 * 1000 })).submissionId, submissionId);
  assert.equal(records.has('EVENT_1'), true);
  assert.equal(await clearPendingEvidence('EVENT_1', { indexedDBImpl: factory }), true);
});

test('evidence outbox retains multiple submissions in FIFO order and mutates only the matching request', async () => {
  const { factory, records } = memoryIndexedDB();
  const replay = new File([new Uint8Array(5)], 'battle.wowsreplay');
  const firstId = 'synthetic-outbox-request-0001';
  const secondId = 'synthetic-outbox-request-0002';
  const unknownId = 'synthetic-outbox-request-0003';
  assert.equal(await savePendingEvidence('EVENT_1', { replay, submissionId: firstId }, { indexedDBImpl: factory, now: () => 1000 }), true);
  assert.equal(await savePendingEvidence('EVENT_1', { replay, submissionId: secondId, queued: true }, { indexedDBImpl: factory, now: () => 2000 }), true);
  assert.equal(await markPendingEvidenceQueued('EVENT_1', unknownId, { indexedDBImpl: factory }), false);
  assert.equal(await markPendingEvidenceQueued('EVENT_1', firstId, { indexedDBImpl: factory, now: () => 2000 }), true);
  assert.equal((await loadPendingEvidence('EVENT_1', { indexedDBImpl: factory, now: () => 2000 })).queued, true);
  assert.deepEqual((await loadPendingEvidenceQueue('EVENT_1', { indexedDBImpl: factory, now: () => 3000 })).map((item) => item.submissionId), [firstId, secondId]);
  await loadPendingEvidenceQueue('EVENT_1', { indexedDBImpl: factory, now: () => 3000, diskOrder: [secondId, firstId] });
  assert.deepEqual((await loadPendingEvidenceQueue('EVENT_1', { indexedDBImpl: factory, now: () => 3000 })).map((item) => item.submissionId), [secondId, firstId]);
  assert.equal(await clearPendingEvidence('EVENT_1', { indexedDBImpl: factory, submissionId: secondId }), true);
  assert.equal(records.get('EVENT_1').queue[0].submissionId, firstId);
  assert.equal(await clearPendingEvidence('EVENT_1', { indexedDBImpl: factory, submissionId: firstId }), true);
});

test('evidence outbox upgrades a legacy single-item record without dropping its saved files', async () => {
  const { factory, records } = memoryIndexedDB();
  const replay = new File(['legacy replay'], 'battle.wowsreplay');
  const submissionId = 'synthetic-legacy-outbox-0001';
  records.set('EVENT_1', { eventCode: 'EVENT_1', savedAt: 1000, replay, log: null, logSourcePath: 'profile/python.log', submissionId, gameId: null, queued: true });
  const queue = await loadPendingEvidenceQueue('EVENT_1', { indexedDBImpl: factory, now: () => 2000 });
  assert.equal(queue.length, 1);
  assert.equal(queue[0].submissionId, submissionId);
  assert.equal(await queue[0].replay.text(), 'legacy replay');
  assert.deepEqual(records.get('EVENT_1').queue.map((item) => item.submissionId), [submissionId]);
});

test('loading an older saved full-log upload removes it instead of holding or retrying it', async () => {
  const { factory, records } = memoryIndexedDB();
  const log = new File(['old private log'], 'python.log');
  const submissionId = 'synthetic-legacy-log-0001';
  records.set('EVENT_1', { eventCode: 'EVENT_1', savedAt: 1000, replay: null, log,
    logSourcePath: 'profile/python.log', submissionId, gameId: null, queued: true });
  assert.equal(await loadPendingEvidence('EVENT_1', { indexedDBImpl: factory, now: () => 2000 }), null);
  assert.equal(records.has('EVENT_1'), false);
  assert.equal(await markPendingEvidenceQueued('EVENT_1', submissionId, { indexedDBImpl: factory }), false);
  assert.equal(log.size, 15);
});

test('reopening evidence storage restores the files and send intent from the initial write', async () => {
  const { factory } = memoryIndexedDB();
  const replay = new File(['replay bytes'], 'battle.wowsreplay');
  const log = new File(['log bytes'], 'python.log');
  const submissionId = 'synthetic-restart-request-0001';
  const options = { indexedDBImpl: factory, now: () => 1000 };
  assert.equal(await savePendingEvidence('EVENT_1', {
    replay, submissionId, gameId: 'game_1', queued: true,
  }, options), true);
  const restored = await loadPendingEvidence('EVENT_1', options);
  assert.equal(restored.queued, true);
  assert.equal(restored.submissionId, submissionId);
  assert.equal(restored.gameId, 'game_1');
  assert.equal(await restored.replay.text(), 'replay bytes');
  assert.equal(restored.log, null);
  assert.equal(await markPendingEvidenceQueued('EVENT_1', submissionId, { ...options, retryNotBefore: 76_000 }), true);
  assert.equal(await markPendingEvidenceQueued('EVENT_1', submissionId, { ...options, retryNotBefore: 30_000 }), true);
  assert.equal(await savePendingEvidence('EVENT_1', { replay, submissionId, gameId: 'game_1', queued: true }, options), true);
  assert.equal((await loadPendingEvidence('EVENT_1', options)).retryNotBefore, 76_000);
  assert.equal(await markPendingEvidenceQueued('EVENT_1', submissionId, { ...options, queued: false, hold: true }), true);
  assert.equal(await markPendingEvidenceQueued('EVENT_1', submissionId, options), false);
  assert.equal(await savePendingEvidence('EVENT_1', { replay, log, submissionId, queued: true }, options), false);
  assert.equal((await loadPendingEvidence('EVENT_1', options)).held, true);
});

test('selected evidence is not reported saved when its IndexedDB transaction aborts', async () => {
  const { factory, records } = memoryIndexedDB({ abortTransactions: true });
  const replay = new File([new Uint8Array(5)], 'battle.wowsreplay');
  assert.equal(await savePendingEvidence('EVENT_1', { replay, submissionId: 'synthetic-idempotency-0002' }, { indexedDBImpl: factory }), false);
  assert.equal(records.has('EVENT_1'), false);
});

test('blocked IndexedDB opens time out and close a connection that opens later', async () => {
  const { factory, records, stats } = memoryIndexedDB({ blockedOpenDelayMs: 25 });
  const replay = new File([new Uint8Array(5)], 'battle.wowsreplay');
  assert.equal(await savePendingEvidence('EVENT_1', { replay, submissionId: 'synthetic-idempotency-0003' },
    { indexedDBImpl: factory, openTimeoutMs: 5 }), false);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(records.has('EVENT_1'), false);
  assert.equal(stats.closedConnections, 1);
});

test('legacy full-log queue entries are removed while separate replay-only uploads survive', async () => {
  const { factory, records } = memoryIndexedDB();
  const savedAt = 1000;
  const replayEntry = { savedAt, submissionId: 'synthetic-log-purge-replay-0001', replay: new File(['replay'], 'battle.wowsreplay'), gameId: 'game', queued: true };
  const mixedEntry = { ...replayEntry, submissionId: 'synthetic-log-purge-mixed-0002', log: new File(['secret full log'], 'python.log'), logSourcePath: 'profile/python.log' };
  const logOnlyEntry = { savedAt, submissionId: 'synthetic-log-purge-logonly-0003', log: new File(['secret full log'], 'python.log') };
  records.set('EVENT_1', { eventCode: 'EVENT_1', queue: [mixedEntry, replayEntry] });
  records.set('EVENT_2', { eventCode: 'EVENT_2', queue: [logOnlyEntry] });
  assert.equal(await purgeLegacyPendingLogs({ indexedDBImpl: factory, now: () => 2000 }), 2);
  assert.deepEqual(records.get('EVENT_1').queue.map((entry) => entry.submissionId), [replayEntry.submissionId]);
  assert.equal(records.get('EVENT_1').queue.some((entry) => entry.log), false);
  assert.equal(records.has('EVENT_2'), false);
  assert.equal(await mixedEntry.log.text(), 'secret full log'); // Removing the saved record does not mutate the File object.
  assert.deepEqual((await loadPendingEvidenceQueue('EVENT_1', { indexedDBImpl: factory, now: () => 2000 }))
    .map((entry) => entry.submissionId), [replayEntry.submissionId]);
});

test('IndexedDB evidence capacity is five FIFO submissions independently for each event', async () => {
  const { factory } = memoryIndexedDB();
  const eventIds = ['EVENT_1', 'EVENT_2'];
  const savedIds = new Map();
  for (const eventCode of eventIds) {
    const ids = [];
    for (let index = 1; index <= 5; index += 1) {
      const submissionId = `synthetic-queue-${eventCode}-${String(index).padStart(4, '0')}`;
      const replay = new File([`${eventCode} replay ${index}`], `battle-${index}.wowsreplay`);
      assert.equal(await savePendingEvidence(eventCode, { replay, submissionId }, { indexedDBImpl: factory }), true);
      ids.push(submissionId);
    }
    const overflowReplay = new File([`${eventCode} overflow`], 'overflow.wowsreplay');
    assert.equal(await savePendingEvidence(eventCode, { replay: overflowReplay, submissionId: `synthetic-queue-${eventCode}-0006` },
      { indexedDBImpl: factory }), false);
    assert.deepEqual((await loadPendingEvidenceQueue(eventCode, { indexedDBImpl: factory })).map((item) => item.submissionId), ids);
    savedIds.set(eventCode, ids);
  }
  assert.equal(savedIds.size, 2);
});
