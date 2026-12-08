import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateReplayUpload } from '../src/domain/replay-contract.js';

function replayBytes(payload = 'synthetic replay') {
  return Buffer.concat([Buffer.from([0x12, 0x32, 0x34, 0x11]), Buffer.from(payload)]);
}

test('validates replay extension, WoWS magic, size, safe filename, and content hash', () => {
  const bytes = replayBytes();
  const replay = validateReplayUpload({ bytes, filename: 'battle.wowsreplay', maxBytes: 100 });
  assert.equal(replay.filename, 'battle.wowsreplay');
  assert.equal(replay.mediaType, 'application/x-world-of-warships-replay');
  assert.equal(replay.byteLength, bytes.length);
  assert.equal(replay.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(replay.bytes, bytes);
});

test('rejects empty, oversized, wrong-signature, and non-replay uploads', () => {
  assert.throws(() => validateReplayUpload({ bytes: Buffer.alloc(0), filename: 'battle.wowsreplay' }), /size/i);
  assert.throws(() => validateReplayUpload({ bytes: replayBytes(), filename: 'battle.wowsreplay', maxBytes: 4 }), /size/i);
  assert.throws(() => validateReplayUpload({ bytes: Buffer.from('not a replay'), filename: 'battle.wowsreplay' }), /signature/i);
  assert.throws(() => validateReplayUpload({ bytes: replayBytes(), filename: 'battle.zip' }), /extension/i);
  assert.throws(() => validateReplayUpload({ bytes: replayBytes(), filename: '..\\private.wowsreplay' }), /filename/i);
});