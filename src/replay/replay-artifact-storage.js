import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

function isWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function writeLocalArtifact(root, storageKey, bytes) {
  const target = path.resolve(root, ...storageKey.split('/'));
  if (!isWithin(target, path.resolve(root)) || target === path.resolve(root)) throw new Error('Replay artifact path is invalid.');
  const directory = path.dirname(target);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = target + '.partial-' + randomUUID();
  let handle;
  let moved = false;
  try {
    handle = await fs.open(temporary, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.rename(temporary, target);
    moved = true;
    return target;
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fs.rm(temporary, { force: true }).catch(() => {});
    if (moved) await fs.rm(target, { force: true }).catch(() => {});
    throw error;
  }
}

const stagedReplayArtifacts = new WeakSet();

export async function stageReplayArtifact({ opened, submissionId, replay, replayArtifactId = randomUUID() } = {}) {
  if (typeof opened?.artifactsPath !== 'string' || !replay || !Buffer.isBuffer(replay.bytes)) {
    throw new Error('A validated replay and DWBOT artifact store are required.');
  }
  const digest = createHash('sha256').update(replay.bytes).digest('hex');
  if (digest !== replay.sha256 || replay.byteLength !== replay.bytes.length) throw new Error('Replay bytes do not match their recorded hash or size.');
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(replayArtifactId)) throw new Error('Replay staging identifier is invalid.');
  const storageKey = `replays/${replayArtifactId.slice(0, 2)}/${replayArtifactId}.wowsreplay`;
  const artifact = Object.freeze({
    replayArtifactId, submissionId, storageKey, sha256: digest, byteLength: replay.byteLength,
    filename: replay.filename, gameVersion: replay.gameVersion, battleTime: replay.battleTime,
    mapName: null, gameMode: null, createdAt: new Date().toISOString(),
  });
  const filePath = await writeLocalArtifact(opened.artifactsPath, storageKey, replay.bytes);
  const staged = Object.freeze({ artifact, filePath });
  stagedReplayArtifacts.add(staged);
  return staged;
}

export async function discardStagedReplayArtifact(staged) {
  if (!stagedReplayArtifacts.has(staged)) throw new Error('Replay staging ownership is invalid.');
  await fs.rm(staged.filePath, { force: true });
  stagedReplayArtifacts.delete(staged);
}

export async function storeReplayArtifact({ opened, submissionId, replay } = {}) {
  const repository = opened?.repositories?.replayArtifacts;
  if (!repository) throw new Error('A validated replay and DWBOT artifact store are required.');
  const staged = await stageReplayArtifact({ opened, submissionId, replay });
  try {
    const record = repository.createArtifact({ artifact: staged.artifact });
    return Object.freeze({ ...record, filePath: staged.filePath });
  } catch (error) {
    try { await discardStagedReplayArtifact(staged); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Replay artifact registration and cleanup failed.', { cause: error }); }
    throw error;
  }
}

export async function storeParticipantBattleLogArtifact() {
  throw Object.assign(new Error('Full battle logs are no longer stored. Submit only the score value required for this game.'),
    { code: 'raw_battle_log_disallowed', statusCode: 400 });
}

export async function writeOrganizerBattleLog(artifactsPath, evidenceId, bytes) {
  const storageKey = `participant-logs/${evidenceId.slice(0, 2)}/${evidenceId}.log`;
  return { storageKey, filePath: await writeLocalArtifact(artifactsPath, storageKey, bytes) };
}

export async function storeReplayResultOutput({ opened, rawResultBytes, outputId = randomUUID() } = {}) {
  if (typeof opened?.artifactsPath !== 'string' || !Buffer.isBuffer(rawResultBytes) || rawResultBytes.length < 2) {
    throw new Error('A replay result output artifact is required.');
  }
  try { JSON.parse(rawResultBytes.toString('utf8')); }
  catch { throw new Error('Replay result output is not valid JSON.'); }
  if (rawResultBytes.length > 8 * 1024 * 1024) throw new Error('Replay result output exceeds the local evidence limit.');
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(outputId)) throw new Error('Replay output identifier is invalid.');
  const storageKey = `replay-results/${outputId.slice(0, 2)}/${outputId}.json`;
  const sha256 = createHash('sha256').update(rawResultBytes).digest('hex');
  const filePath = await writeLocalArtifact(opened.artifactsPath, storageKey, rawResultBytes);
  return Object.freeze({ storageKey, sha256, byteLength: rawResultBytes.length, filePath });
}

export async function verifyReplayResultOutput({ opened, storageKey, sha256, byteLength } = {}) {
  if (typeof opened?.artifactsPath !== 'string' || typeof storageKey !== 'string' ||
      !/^replay-results\/[a-z0-9_-]+\/[a-f0-9-]+\.json$/i.test(storageKey) ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) ||
      !Number.isSafeInteger(byteLength) || byteLength < 2 || byteLength > 8 * 1024 * 1024) {
    throw new Error('Replay result artifact reference is invalid.');
  }
  const root = path.resolve(opened.artifactsPath);
  const target = path.resolve(root, ...storageKey.split('/'));
  if (!isWithin(target, root) || target === root) throw new Error('Replay result artifact path is invalid.');
  const stat = await fs.lstat(target);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== byteLength) throw new Error('Replay result artifact is missing or has an invalid size.');
  const bytes = await fs.readFile(target);
  if (bytes.length !== byteLength || createHash('sha256').update(bytes).digest('hex') !== sha256) {
    throw new Error('Replay result artifact content does not match its recorded hash or size.');
  }
  return true;
}
