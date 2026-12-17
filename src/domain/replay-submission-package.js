import { validateReplayUpload } from './replay-contract.js';
import { createHash } from 'node:crypto';
import { validateLogScoreMetrics } from '../scoring/metric-catalog.js';

const MAGIC_V1 = Buffer.from('DWBPAIR1', 'ascii');
const MAGIC_V2 = Buffer.from('DWBEVID2', 'ascii');
const MAX_HEADER_BYTES = 4096;
export const DEFAULT_MAX_BATTLE_LOG_BYTES = 16 * 1024 * 1024;

export function validateParticipantBattleLog({ bytes, filename, sourcePath = 'profile/python.log', sourceLastModified = 0, maxBytes = DEFAULT_MAX_BATTLE_LOG_BYTES } = {}) {
  if (typeof filename !== 'string' || filename.toLowerCase() !== 'python.log' || !Buffer.isBuffer(bytes) || bytes.length < 1 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || bytes.length > maxBytes ||
      !['python.log', 'profile/python.log'].includes(sourcePath) ||
      !Number.isSafeInteger(sourceLastModified) || sourceLastModified < 0) throw new Error('Participant python.log file is invalid.');
  return Object.freeze({ filename: 'python.log', bytes: Buffer.from(bytes), byteLength: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'), sourcePath, sourceLastModified });
}

export function encodeReplaySubmissionPackage({ replay = null, battleLog = null, gameId = null, scoreMetrics = null, arenaId = undefined } = {}) {
  if (battleLog != null) throw new Error('Full battle logs are no longer accepted. Submit only the configured score value.');
  if (!replay && !battleLog && !scoreMetrics) throw new Error('At least one allowed evidence item is required.');
  if (scoreMetrics && (!gameId || battleLog)) throw new Error('Score values require a game and cannot include a raw log.');
  if (arenaId !== undefined && (!scoreMetrics || replay || typeof arenaId !== 'string' || !/^[0-9]{1,40}$/.test(arenaId))) throw new Error('Invalid score battle reference.');
  const scores = scoreMetrics ? validateLogScoreMetrics(scoreMetrics, Object.keys(scoreMetrics)[0]) : null;
  const validReplay = replay ? validateReplayUpload({ bytes: replay.bytes, filename: replay.filename }) : null;
  const validLog = battleLog ? validateParticipantBattleLog({ bytes: battleLog.bytes, filename: battleLog.filename,
    sourcePath: battleLog.sourcePath, sourceLastModified: battleLog.sourceLastModified }) : null;
  if (gameId !== null && (typeof gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(gameId))) throw new Error('Evidence occurrence identity is invalid.');
  const header = Buffer.from(JSON.stringify({ replayFilename: validReplay?.filename ?? null, replayLength: validReplay?.bytes.length ?? 0,
    battleLogFilename: validLog ? 'python.log' : null, battleLogLength: validLog?.bytes.length ?? 0,
    battleLogLastModified: validLog?.sourceLastModified ?? null, battleLogSourcePath: validLog?.sourcePath ?? null,
    ...(gameId === null ? {} : { gameId }), ...(scores ? { scoreMetrics: scores } : {}), ...(arenaId === undefined ? {} : { arenaId }) }), 'utf8');
  if (header.length > MAX_HEADER_BYTES) throw new Error('Evidence package metadata is too large.');
  const prefix = Buffer.alloc(12);
  MAGIC_V2.copy(prefix, 0); prefix.writeUInt32BE(header.length, 8);
  return Buffer.concat([prefix, header, validReplay?.bytes ?? Buffer.alloc(0), validLog?.bytes ?? Buffer.alloc(0)]);
}

export function decodeReplaySubmissionPackage({ bytes, maxReplayBytes = 64 * 1024 * 1024, maxBattleLogBytes = DEFAULT_MAX_BATTLE_LOG_BYTES, rejectRawLog = true, allowScoreMetrics = false } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12 || !Number.isSafeInteger(maxReplayBytes) || maxReplayBytes < 5 ||
      !Number.isSafeInteger(maxBattleLogBytes) || maxBattleLogBytes < 1 ||
      !(bytes.subarray(0, 8).equals(MAGIC_V1) || bytes.subarray(0, 8).equals(MAGIC_V2))) {
    throw Object.assign(new Error('Replay package header is invalid.'), { statusCode: 400 });
  }
  const v2 = bytes.subarray(0, 8).equals(MAGIC_V2);
  const headerLength = bytes.readUInt32BE(8);
  if (headerLength < 2 || headerLength > MAX_HEADER_BYTES || 12 + headerLength > bytes.length) throw Object.assign(new Error('Replay package header is invalid.'), { statusCode: 400 });
  let header;
  try { header = JSON.parse(bytes.subarray(12, 12 + headerLength).toString('utf8')); }
  catch { throw Object.assign(new Error('Replay package header is invalid.'), { statusCode: 400 }); }
  const keys = ['battleLogFilename', 'battleLogLastModified', 'battleLogLength', 'battleLogSourcePath', 'replayFilename', 'replayLength'];
  const headerKeys = header && typeof header === 'object' && !Array.isArray(header) ? Object.keys(header).sort() : [];
  const hasScores = headerKeys.includes('scoreMetrics');
  const hasArena = headerKeys.includes('arenaId');
  const expectedKeys = [...keys, ...(headerKeys.includes('gameId') ? ['gameId'] : []), ...(allowScoreMetrics && hasScores ? ['scoreMetrics'] : []), ...(allowScoreMetrics && hasScores && hasArena ? ['arenaId'] : [])].sort();
  const replayLengthValid = Number.isSafeInteger(header?.replayLength) && header.replayLength >= (v2 ? 0 : 5) && header.replayLength <= maxReplayBytes;
  const logLengthValid = Number.isSafeInteger(header?.battleLogLength) && header.battleLogLength >= (v2 ? 0 : 1) && header.battleLogLength <= maxBattleLogBytes;
  if (rejectRawLog && header?.battleLogLength > 0) {
    throw Object.assign(new Error('Full battle logs are no longer accepted. Submit the score values required for your round.'), { statusCode: 400, code: 'raw_battle_log_disallowed' });
  }
  const replayMetadataValid = header?.replayLength === 0
    ? v2 && header.replayFilename === null
    : typeof header?.replayFilename === 'string' && header.replayFilename.toLowerCase().endsWith('.wowsreplay') && header.replayFilename.length <= 255;
  const logMetadataValid = header?.battleLogLength === 0
    ? v2 && header.battleLogFilename === null && header.battleLogLastModified === null && header.battleLogSourcePath === null
    : header?.battleLogFilename?.toLowerCase() === 'python.log' && Number.isSafeInteger(header.battleLogLastModified) && header.battleLogLastModified >= 0 && ['python.log', 'profile/python.log'].includes(header.battleLogSourcePath);
  if (!header || typeof header !== 'object' || Array.isArray(header) || headerKeys.join(',') !== expectedKeys.join(',') ||
      (header.gameId !== undefined && (typeof header.gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(header.gameId))) ||
      (hasArena && (!hasScores || header.replayLength !== 0 || typeof header.arenaId !== 'string' || !/^[0-9]{1,40}$/.test(header.arenaId))) ||
      !replayLengthValid || !logLengthValid || !replayMetadataValid || !logMetadataValid ||
      (hasScores && (!v2 || !header.gameId || header.battleLogLength !== 0)) ||
      (v2 && header.replayLength === 0 && header.battleLogLength === 0 && !hasScores)) {
    throw Object.assign(new Error('Replay package metadata is invalid.'), { statusCode: 400 });
  }
  const payloadOffset = 12 + headerLength;
  if (payloadOffset + header.replayLength + header.battleLogLength !== bytes.length) throw Object.assign(new Error('Replay package lengths do not match its contents.'), { statusCode: 400 });
  const replayBytes = bytes.subarray(payloadOffset, payloadOffset + header.replayLength);
  const logBytes = bytes.subarray(payloadOffset + header.replayLength);
  const replay = header.replayLength ? validateReplayUpload({ bytes: replayBytes, filename: header.replayFilename, maxBytes: maxReplayBytes }) : null;
  const battleLog = header.battleLogLength ? validateParticipantBattleLog({ bytes: Buffer.from(logBytes), filename: header.battleLogFilename,
    sourcePath: header.battleLogSourcePath, sourceLastModified: header.battleLogLastModified, maxBytes: maxBattleLogBytes }) : null;
  let scores;
  if (hasScores) {
    try {
      scores = validateLogScoreMetrics(header.scoreMetrics, Object.keys(header.scoreMetrics)[0]);
    } catch (error) {
      throw Object.assign(error, { statusCode: 400 });
    }
  }
  return Object.freeze({ replay, battleLog, gameId: header.gameId ?? null, ...(scores ? { scoreMetrics: scores } : {}), ...(hasArena ? { arenaId: header.arenaId } : {}) });
}
