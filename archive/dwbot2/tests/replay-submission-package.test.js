import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeReplaySubmissionPackage, encodeReplaySubmissionPackage } from '../src/domain/replay-submission-package.js';

const replay = Buffer.from([0x12, 0x32, 0x34, 0x11, 1, 2, 3]);
const pythonLog = Buffer.from('synthetic retMessages log block\n');

test('score package contains only replay and the configured score value', () => {
  const encoded = encodeReplaySubmissionPackage({ replay: { filename: 'battle.wowsreplay', bytes: replay }, gameId: 'game', scoreMetrics: { damage: 123 } });
  const decoded = decodeReplaySubmissionPackage({ bytes: encoded, allowScoreMetrics: true });
  assert.deepEqual(decoded.replay.bytes, replay);
  assert.equal(decoded.replay.filename, 'battle.wowsreplay');
  assert.equal(decoded.battleLog, null);
  assert.deepEqual(decoded.scoreMetrics, { damage: 123 });
  assert.throws(() => encodeReplaySubmissionPackage({ replay: { filename: 'battle.wowsreplay', bytes: replay },
    battleLog: { filename: 'python.log', bytes: pythonLog, sourceLastModified: 1794200000000 } }), /Full battle logs are no longer accepted/);
});

test('evidence package rejects empty, renamed, path-bearing, malformed, and truncated members', () => {
  assert.throws(() => encodeReplaySubmissionPackage({}), /At least one/);
  assert.throws(() => encodeReplaySubmissionPackage({ replay: { filename: 'other.log', bytes: replay } }), /Replay filename or extension is invalid/);
  assert.throws(() => encodeReplaySubmissionPackage({ replay: { filename: '..\\battle.wowsreplay', bytes: replay } }), /filename|path/i);
  const valid = encodeReplaySubmissionPackage({ replay: { filename: 'battle.wowsreplay', bytes: replay } });
  assert.throws(() => decodeReplaySubmissionPackage({ bytes: valid.subarray(0, valid.length - 1) }), /lengths/);
  const badMagic = Buffer.from(valid); badMagic[0] = 0;
  assert.throws(() => decodeReplaySubmissionPackage({ bytes: badMagic }), /header/);
});

test('evidence package round-trips replay-only and score-only submissions but rejects log-only uploads', () => {
  const replayOnly = decodeReplaySubmissionPackage({ bytes: encodeReplaySubmissionPackage({ replay: { filename: 'battle.wowsreplay', bytes: replay } }) });
  assert.deepEqual(replayOnly.replay.bytes, replay);
  assert.equal(replayOnly.battleLog, null);
  const scoreOnly = decodeReplaySubmissionPackage({ bytes: encodeReplaySubmissionPackage({ gameId: 'game', scoreMetrics: { kills: 0 } }), allowScoreMetrics: true });
  assert.equal(scoreOnly.replay, null);
  assert.equal(scoreOnly.battleLog, null);
  assert.deepEqual(scoreOnly.scoreMetrics, { kills: 0 });
  assert.throws(() => encodeReplaySubmissionPackage({ battleLog: { filename: 'python.log', bytes: pythonLog } }), /Full battle logs are no longer accepted/);
});
