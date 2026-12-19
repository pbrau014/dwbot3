import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createParticipantReplayDiskOutbox } from '../src/participant-viewer/replay-upload-outbox.js';
import { encodeReplaySubmissionPackage } from '../src/domain/replay-submission-package.js';

const replayPackage = (marker) => encodeReplaySubmissionPackage({ replay: {
  filename: 'battle.wowsreplay', bytes: Buffer.from([0x12, 0x32, 0x34, 0x11, marker]),
} });
const legacyLogPackage = () => {
  const replayBytes = Buffer.from([0x12, 0x32, 0x34, 0x11, 0x01]);
  const logBytes = Buffer.from('synthetic legacy full log');
  const header = Buffer.from(JSON.stringify({ replayFilename: 'battle.wowsreplay', replayLength: replayBytes.length,
    battleLogFilename: 'python.log', battleLogLength: logBytes.length, battleLogLastModified: 1000, battleLogSourcePath: 'profile/python.log' }));
  const prefix = Buffer.alloc(12);
  prefix.write('DWBPAIR1', 0, 'ascii');
  prefix.writeUInt32BE(header.length, 8);
  return Buffer.concat([prefix, header, replayBytes, logBytes]);
};

async function seedHistoricalPackage(directory, { eventCode, submissionId }, bytes) {
  const stem = `${eventCode}-${submissionId}`;
  const manifest = { version: 1, eventCode, submissionId,
    sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length,
    state: 'pending', createdAt: new Date(1000).toISOString() };
  await fs.writeFile(path.join(directory, `${stem}.dwbevid`), bytes);
  await fs.writeFile(path.join(directory, `${stem}.json`), JSON.stringify(manifest));
}

test('participant replay outbox survives restart and removes payload only after receipt persistence', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-replay-disk-outbox-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const eventCode = 'SYNTHETIC_EVENT';
  const submissionId = 'synthetic-disk-outbox-0001';
  const bytes = replayPackage(1);
  const outbox = createParticipantReplayDiskOutbox({ directory });
  const claim = await outbox.enqueue({ eventCode, submissionId, bytes });
  assert.equal(claim.state, 'pending');
  assert.deepEqual(await outbox.readPackage({ eventCode, submissionId }), bytes);

  const restarted = createParticipantReplayDiskOutbox({ directory });
  assert.deepEqual(await restarted.readPackage({ eventCode, submissionId }), bytes);
  const receipt = { submissionId, status: 'forwarded', receiptId: 'synthetic-receipt' };
  await restarted.saveReceipt({ eventCode, submissionId, sha256: claim.sha256, receipt });
  assert.equal(await restarted.readPackage({ eventCode, submissionId }), null);
  assert.deepEqual(await restarted.enqueue({ eventCode, submissionId, bytes }), { state: 'confirmed', receipt });
  assert.deepEqual(await fs.readdir(directory), [`${eventCode}-${submissionId}.json`]);
});

test('participant replay outbox rejects conflicting request reuse and enforces its pending capacity', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-replay-disk-capacity-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outbox = createParticipantReplayDiskOutbox({ directory, maxEntries: 1 });
  const first = { eventCode: 'SYNTHETIC_EVENT', submissionId: 'synthetic-disk-outbox-0002', bytes: replayPackage(2) };
  await outbox.enqueue(first);
  await assert.rejects(outbox.enqueue({ ...first, bytes: replayPackage(3) }), (error) => error.statusCode === 409 && error.message === 'submission_id_conflict');
  await assert.rejects(outbox.enqueue({ ...first, submissionId: 'synthetic-disk-outbox-0003' }), (error) => error.statusCode === 429 && error.message === 'replay_outbox_full');
});

test('participant replay outbox cancellation leaves a tombstone that prevents a stale tab from resending', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-replay-disk-cancel-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outbox = createParticipantReplayDiskOutbox({ directory });
  const upload = { eventCode: 'SYNTHETIC_EVENT', submissionId: 'synthetic-disk-outbox-0005', bytes: replayPackage(5) };
  await outbox.enqueue(upload);
  assert.deepEqual(await outbox.clearPending(upload), { state: 'cancelled' });
  assert.equal(await outbox.readPackage(upload), null);
  assert.deepEqual(await outbox.enqueue(upload), { state: 'cancelled' });
  await assert.rejects(outbox.enqueue({ ...upload, bytes: replayPackage(6) }), (error) => error.statusCode === 409);
});

test('participant replay outbox preserves FIFO order when the system clock does not advance', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-replay-disk-order-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outbox = createParticipantReplayDiskOutbox({ directory, now: () => 1000 });
  const firstId = 'synthetic-disk-outbox-order-01';
  const secondId = 'synthetic-disk-outbox-order-02';
  await outbox.enqueue({ eventCode: 'SYNTHETIC_EVENT', submissionId: firstId, bytes: replayPackage(7) });
  await outbox.enqueue({ eventCode: 'SYNTHETIC_EVENT', submissionId: secondId, bytes: replayPackage(8) });
  assert.deepEqual((await outbox.listPending({ eventCode: 'SYNTHETIC_EVENT' })).map((item) => item.submissionId), [firstId, secondId]);
});

test('participant replay outbox only removes identified replay packages left by an interrupted atomic claim', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-replay-disk-orphan-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, 'SYNTHETIC_EVENT-synthetic-orphaned-package.dwbevid'), 'orphaned bytes');
  await fs.writeFile(path.join(directory,'safe-orphan.dwbevid'),replayPackage(9));
  const outbox = createParticipantReplayDiskOutbox({ directory });
  await outbox.enqueue({ eventCode: 'SYNTHETIC_EVENT', submissionId: 'synthetic-disk-outbox-0006', bytes: replayPackage(6) });
  assert.equal((await fs.readdir(directory)).some((name) => name.includes('orphaned-package')), true);
  assert.equal((await fs.readdir(directory)).includes('safe-orphan.dwbevid'),false);
});

test('participant replay outbox rejects unsafe identifiers and fails closed on corrupt manifests', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-replay-disk-corrupt-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outbox = createParticipantReplayDiskOutbox({ directory });
  await assert.rejects(outbox.enqueue({ eventCode: '../EVENT', submissionId: 'synthetic-disk-outbox-0004', bytes: replayPackage(4) }),
    (error) => error.statusCode === 400);
  await fs.writeFile(path.join(directory, 'SYNTHETIC_EVENT-synthetic-disk-outbox-0004.json'), '{broken');
  await assert.rejects(outbox.enqueue({ eventCode: 'SYNTHETIC_EVENT', submissionId: 'synthetic-disk-outbox-0004', bytes: replayPackage(4) }),
    (error) => error.statusCode === 503 && error.message === 'replay_outbox_unavailable');
});

test('participant replay outbox enforces FIFO capacity independently for each event', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-replay-event-capacity-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outbox = createParticipantReplayDiskOutbox({ directory, maxEntries: 2, now: () => 1000 });
  const firstEventIds = ['synthetic-event-a-0001', 'synthetic-event-a-0002'];
  const secondEventIds = ['synthetic-event-b-0001', 'synthetic-event-b-0002'];

  for (const submissionId of firstEventIds) {
    await outbox.enqueue({ eventCode: 'SYNTHETIC_A', submissionId, bytes: replayPackage(firstEventIds.indexOf(submissionId) + 10) });
  }
  await assert.rejects(outbox.enqueue({ eventCode: 'SYNTHETIC_A', submissionId: 'synthetic-event-a-0003', bytes: replayPackage(13) }),
    (error) => error.statusCode === 429 && error.message === 'replay_outbox_full');

  for (const submissionId of secondEventIds) {
    await outbox.enqueue({ eventCode: 'SYNTHETIC_B', submissionId, bytes: replayPackage(secondEventIds.indexOf(submissionId) + 20) });
  }
  await assert.rejects(outbox.enqueue({ eventCode: 'SYNTHETIC_B', submissionId: 'synthetic-event-b-0003', bytes: replayPackage(23) }),
    (error) => error.statusCode === 429 && error.message === 'replay_outbox_full');
  assert.deepEqual((await outbox.listPending({ eventCode: 'SYNTHETIC_A' })).map((item) => item.submissionId), firstEventIds);
  assert.deepEqual((await outbox.listPending({ eventCode: 'SYNTHETIC_B' })).map((item) => item.submissionId), secondEventIds);
});

test('legacy full-log packages are preserved and excluded while unrelated replay packages remain', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-legacy-log-cleanup-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outbox = createParticipantReplayDiskOutbox({ directory });
  const key = { eventCode: 'SYNTHETIC_EVENT', submissionId: 'synthetic-legacy-log-0001' };
  const bytes = legacyLogPackage();
  const safeKey = { eventCode: key.eventCode, submissionId: 'synthetic-legacy-replay-0002' };
  const safeBytes = replayPackage(9);
  await outbox.enqueue({ ...safeKey, bytes: safeBytes });
  await seedHistoricalPackage(directory, key, bytes);
  const original=(await fs.readdir(directory)).sort();
  const pending = await outbox.listPending({ eventCode: key.eventCode });
  assert.deepEqual(pending.map((item) => item.submissionId), [safeKey.submissionId]);
  assert.equal(await outbox.lookup(key),null);
  await assert.rejects(outbox.readPackage(key),/raw_battle_log_disallowed/);
  await assert.rejects(outbox.clearPending(key),/raw_battle_log_disallowed/);
  assert.deepEqual(await outbox.readPackage(safeKey), safeBytes);
  assert.deepEqual((await fs.readdir(directory)).sort(),original);
});

test('new full-log packages are rejected before any disk artifact is created', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-raw-log-reject-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outbox = createParticipantReplayDiskOutbox({ directory });
  const bytes = legacyLogPackage();
  await assert.rejects(outbox.enqueue({ eventCode: 'SYNTHETIC_EVENT', submissionId: 'synthetic-legacy-log-0003', bytes }),
    (error) => error.statusCode === 400 && error.message === 'raw_battle_log_disallowed');
  assert.deepEqual(await fs.readdir(directory).catch((error) => error.code === 'ENOENT' ? [] : Promise.reject(error)), []);
});

test('reading a historical raw-log package rejects it in place before any bytes reach the browser', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-legacy-log-read-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outbox = createParticipantReplayDiskOutbox({ directory });
  const key = { eventCode: 'SYNTHETIC_EVENT', submissionId: 'synthetic-legacy-read-0001' };
  await seedHistoricalPackage(directory, key, legacyLogPackage());
  await assert.rejects(outbox.readPackage(key),
    (error) => error.statusCode === 409 && error.message === 'raw_battle_log_disallowed');
  assert.equal(await outbox.lookup(key),null);
  await assert.rejects(outbox.readPackage(key),/raw_battle_log_disallowed/);
  const retained=(await fs.readdir(directory)).find(name=>name.endsWith('.dwbevid'));
  assert.deepEqual(await fs.readFile(path.join(directory,retained)),legacyLogPackage());
  await assert.rejects(outbox.enqueue({ ...key, bytes: replayPackage(11) }),
    (error) => error.statusCode === 409 && error.message === 'submission_id_conflict');
});

test('missing or corrupt pending claims are cancelled without deleting unidentified evidence', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-corrupt-outbox-cleanup-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outbox = createParticipantReplayDiskOutbox({ directory });
  const corrupt = { eventCode: 'SYNTHETIC_EVENT', submissionId: 'synthetic-corrupt-outbox-0001' };
  const missing = { eventCode: 'SYNTHETIC_EVENT', submissionId: 'synthetic-missing-outbox-0002' };
  await outbox.enqueue({ ...corrupt, bytes: replayPackage(1) });
  await outbox.enqueue({ ...missing, bytes: replayPackage(2) });
  await fs.writeFile(path.join(directory, `${corrupt.eventCode}-${corrupt.submissionId}.dwbevid`), Buffer.from('corrupt'));
  await fs.rm(path.join(directory, `${missing.eventCode}-${missing.submissionId}.dwbevid`));
  assert.deepEqual(await outbox.listPending({ eventCode: corrupt.eventCode }), []);
  assert.equal((await outbox.lookup(corrupt)).state, 'cancelled');
  assert.equal((await outbox.lookup(missing)).state, 'cancelled');
  assert.deepEqual((await fs.readdir(directory)).filter((name) => name.endsWith('.dwbevid')), [`${corrupt.eventCode}-${corrupt.submissionId}.dwbevid`]);
});

test('definitive score rejection is terminal in the disk outbox and releases queue capacity without accepting a score', async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-rejected-score-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const key={eventCode:'SYNTHETIC_EVENT',submissionId:'synthetic-denial-0001'};
 const bytes=encodeReplaySubmissionPackage({gameId:'game-1',scoreMetrics:{kills:0}});
 const outbox=createParticipantReplayDiskOutbox({directory});
 const claim=await outbox.enqueue({...key,bytes});
 const rejection={status:'score_rejected',error:'score_occurrence_rejected',submissionId:key.submissionId,gameId:'game-1'};
 await assert.rejects(outbox.saveRejection({...key,sha256:claim.sha256,rejection:{...rejection,gameId:'other'}}),/rejection_invalid/);
 await assert.rejects(outbox.saveReceipt({...key,sha256:claim.sha256,receipt:rejection}),/receipt_invalid/);
 assert.equal((await outbox.listPending({eventCode:key.eventCode})).length,1);
 await outbox.saveRejection({...key,sha256:claim.sha256,rejection});
 const restarted=createParticipantReplayDiskOutbox({directory});
 assert.deepEqual(await restarted.enqueue({...key,bytes}),{state:'rejected',rejection});
 assert.deepEqual(await restarted.listPending({eventCode:key.eventCode}),[]);
 assert.equal(await restarted.readPackage(key),null);
 assert.equal((await restarted.lookup(key)).receipt,null);
 await assert.rejects(restarted.enqueue({...key,bytes:encodeReplaySubmissionPackage({gameId:'game-1',scoreMetrics:{kills:1}})}),/submission_id_conflict/);
});
