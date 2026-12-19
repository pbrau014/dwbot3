import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createTraceId, runWithTraceId } from '../context/trace-context.js';
import { normalizeReplayResultCandidates } from './replay-results.js';
import { supportsReplaySharkCli } from './toolkit-results.js';

import { extractBattleScore } from '../participant-viewer/log-score-extract.js';

const POLL_MS = 5_000;
const REPLAY_LEASE_MS = 90_000;
const PENDING_ATTEMPTS = 8;
const RECEIPT_ATTEMPTS = 4;
const MAX_LOG_BYTES = 16 * 1024 * 1024;
const MAX_REPLAY_BYTES = 64 * 1024 * 1024;
const MAX_HEADER_BYTES = 8 * 1024 * 1024;
const START = '[BattleReplay] current battle arena info: ';
const END = /\[Avatar\] (?:onBattleEnd\(\): battleStarted 1\b|onBattleStageChanged\(\): state END_BATTLE_IDLING\b)/;
const RECEIVED = /\[(?:Account|Post Battle Window)\] Battle results received\. Arena ID: ([0-9]{1,40})(?=;|\s|$)/;
const RESULT = /^\d{4}-.*\[SysMessagesFactory\] Got message: .*BattleResultsMessageBuilder/;

async function checkWatcherPath(value, isDirectory) {
  if (!value) return 'missing';
  if (typeof value !== 'string' || !path.isAbsolute(value)) return 'invalid';
  try {
    const info = await fs.stat(value);
    if (isDirectory ? !info.isDirectory() : !info.isFile() || info.size === 0) return 'invalid';
    await fs.access(value, constants.R_OK | (process.platform === 'win32' ? 0 : constants.X_OK));
    if (!isDirectory && process.platform === 'win32') {
      if (path.extname(value).toLowerCase() !== '.exe') return 'invalid';
      const file = await fs.open(value, 'r');
      try {
        const header = Buffer.alloc(2);
        if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length ||
            header.toString('ascii') !== 'MZ') return 'invalid';
      } finally { await file.close(); }
    }
    return 'ready';
  } catch {
    return 'invalid';
  }
}

export async function hasReplayGameAssets(gameDirectory) {
  try {
    const builds = await fs.readdir(path.join(gameDirectory, 'bin'), { withFileTypes: true });
    if (!builds.some(entry => entry.isDirectory() && /^\d+$/.test(entry.name))) return false;
    const packages = await fs.opendir(path.join(gameDirectory, 'res_packages'));
    for await (const entry of packages) {
      if (entry.isFile() && /\.pkg$/i.test(entry.name)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export async function readPostMatchWatcherReadiness({ gameDirectory, executable, toolkit, simulationMode } = {}) {
  const [gameDirectoryState, pathState] = await Promise.all([
    checkWatcherPath(gameDirectory, true),
    toolkit ? (typeof toolkit.parse === 'function' && typeof toolkit.merge === 'function' ? 'ready' : 'invalid')
      : checkWatcherPath(executable, false),
  ]);
  const probe=!simulationMode && !toolkit && pathState==='ready' && gameDirectoryState==='ready';
  let toolkitState = pathState;
  if (probe) {
    if (!await supportsReplaySharkCli(executable)) toolkitState = 'incompatible';
    else if (!await hasReplayGameAssets(gameDirectory)) toolkitState = 'missing_game_assets';
  }
  return Object.freeze({ ready: !simulationMode && gameDirectoryState === 'ready' && toolkitState === 'ready',
    simulationMode: Boolean(simulationMode), gameDirectoryState, toolkitState });
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function battleKey(metadata) {
  const values = [metadata?.dateTime, metadata?.mapName, metadata?.clientVersionFromExe];
  if (!values.every(value => typeof value === 'string' && value.length > 0)) return null;
  return digest(JSON.stringify([...values, metadata.playerVehicle ?? '']));
}

function timestamp(line) {
  const value = line.match(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}(?=:)/)?.[0];
  const date = new Date(value?.replace(' ', 'T'));
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function signature(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function listFiles(directory, filter) {
  try {
    return (await fs.readdir(directory, { withFileTypes: true }))
      .filter(entry => entry.isFile() && filter.test(entry.name))
      .map(entry => path.join(directory, entry.name));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function readSnapshot(file, maxBytes, { tail = false, expected } = {}) {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat({ bigint: true });
    const length = Number(stat.size);
    const version = signature(stat);
    if ((expected && expected !== version) || (!tail && length > maxBytes)) return null;
    const start = tail ? Math.max(0, length - maxBytes) : 0;
    const bytes = Buffer.alloc(length - start);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, start + offset);
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (tail) {
      if (after.size < stat.size || (after.size === stat.size && signature(after) !== version)) return null;
      return start ? bytes.subarray(bytes.indexOf(10) + 1) : bytes;
    }
    return signature(after) === version ? bytes : null;
  } finally {
    await handle.close();
  }
}

async function readReplayIdentity(file) {
  const handle = await fs.open(file, 'r');
  try {
    const header = Buffer.alloc(12);
    if ((await handle.read(header, 0, 12, 0)).bytesRead !== 12 ||
        header.readUInt32LE(0) !== 0x11343212 || header.readUInt32LE(4) < 1) return null;
    const length = header.readUInt32LE(8);
    if (length < 2 || length > MAX_HEADER_BYTES) return null;
    const bytes = Buffer.alloc(length);
    if ((await handle.read(bytes, 0, length, 12)).bytesRead !== length) return null;
    try {
      const metadata = JSON.parse(bytes.toString('utf8'));
      const start = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}:\d{2}:\d{2})$/.exec(metadata?.dateTime ?? '');
      const key = battleKey(metadata);
      const date = start && new Date(`${start[3]}-${start[2]}-${start[1]}T${start[4]}`);
      return key && date && Number.isFinite(date.getTime()) ? { key, at: date.toISOString() } : null;
    }
    catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  } finally {
    await handle.close();
  }
}

export function inspectLog(bytes) {
  const lines = bytes.toString('utf8').split('\n');
  lines.pop(); // The final line can still be in flight.
  const matches = new Map();
  const arenas = new Map();
  let active = null;
  for (const line of lines) {
    const start = line.indexOf(START);
    if (start !== -1) {
      active = null;
      try {
        const key = battleKey(JSON.parse(line.slice(start + START.length, line.lastIndexOf('}') + 1)));
        const at = timestamp(line);
        if (key && at) {
          active = matches.get(key) ?? { key, at, endedAt: null };
          matches.set(key, active);
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    } else if (active && END.test(line)) {
      active.endedAt ??= timestamp(line);
    }
    const receipt = RECEIVED.exec(line)?.[1];
    const partial = RESULT.test(line) ? /['"]arenaUniqueID['"]:\s*([0-9]{1,40})L?(?=[,}])/.exec(line)?.[1] : null;
    const id = receipt ?? partial;
    if (id) {
      const arena = arenas.get(id) ?? { id, at: timestamp(line), received: false, measurements: new Set() };
      arena.received ||= Boolean(receipt);
      if (partial) {
        for (const metric of ['damage','kills']) {
          const score = extractBattleScore(line, metric, id);
          if (score) arena.measurements.add(JSON.stringify(score));
        }
      }
      arenas.set(id, arena);
    }
  }
  return { matches, arenas };
}

function isTransientFileError(error) {
  return ['ENOENT', 'EACCES', 'EPERM', 'EBUSY'].includes(error?.code);
}

export function createPostMatchWatcher({ opened, gameDirectory, replayInbox, parser, toolkit, publishReports, report = console.error }) {
  if (typeof gameDirectory !== 'string' || !path.isAbsolute(gameDirectory)) throw new Error('The replay watcher requires an absolute game directory.');
  if (replayInbox && (typeof replayInbox !== 'string' || !path.isAbsolute(replayInbox))) {
    throw new Error('The post-match replay inbox requires an absolute directory.');
  }
  const { db, writeQueue } = opened;
  const staging = path.join(opened.artifactsPath, 'post-match-replay-staging');
  const archiveDir = path.join(opened.dataDir, 'archived_replays');
  async function archive(arena, bytes, at, perspective, origin) {
    const hash = digest(bytes);
    const filename = [arena, at.replace(/[^0-9TZ]/g, ''), perspective.slice(0, 12), origin, hash].join('_') + '.wowsreplay';
    await fs.mkdir(archiveDir, { recursive: true });
    const target = path.join(archiveDir, filename);
    const temp = path.join(archiveDir, randomUUID() + '.partial');
    try {
      await fs.writeFile(temp, bytes, { flag: 'wx' });
      try { await fs.link(temp, target); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      await writeQueue.run(() => db.prepare('INSERT OR IGNORE INTO post_match_archives VALUES (?,?,?,?)').run(filename, arena, hash, origin));
    } finally { await fs.rm(temp, { force: true }); }
  }
  const replayDir = path.join(gameDirectory, 'replays');
  const replayDirectories = replayInbox ? [...new Set([replayDir, path.resolve(replayInbox)])] : [replayDir];
  const rememberMatch = db.prepare(`
    INSERT INTO post_match_replays(match_key, match_started_at, ended_at, observed_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(match_key) DO UPDATE SET ended_at = excluded.ended_at
    WHERE post_match_replays.ended_at IS NULL AND excluded.ended_at IS NOT NULL`);
  const rememberArena = db.prepare(`
    INSERT INTO post_match_arena_results(arena_id, observed_at, log_received) VALUES (?, ?, ?)
    ON CONFLICT(arena_id) DO UPDATE SET log_received = excluded.log_received
    WHERE excluded.log_received > post_match_arena_results.log_received`);
  const savePartial = db.prepare(`
    UPDATE post_match_arena_results SET log_digest = ?, partial_json = ? WHERE arena_id = ?`);
  const findArena = db.prepare('SELECT log_digest, log_received, toolkit_json FROM post_match_arena_results WHERE arena_id = ?');
  const findMatch = db.prepare('SELECT * FROM post_match_replays WHERE match_key = ?');
  const claim = db.prepare(`
    UPDATE post_match_replays SET replay_signature = ?, attempts = ?, retry_at = ?, replay_done = 0
    WHERE match_key = ? AND attempts = ? AND replay_signature IS ? AND (replay_done = 0 OR replay_signature IS NOT ?)
    AND (replay_signature IS NOT ? OR retry_at IS NULL OR retry_at <= ?)`);
  const link = db.prepare(`
    UPDATE post_match_replays SET arena_id = ?, replay_done = ?, diagnostic = CASE WHEN ? THEN NULL ELSE diagnostic END
    WHERE match_key = ? AND (arena_id IS NULL OR arena_id = ?)
      AND replay_signature = ? AND attempts = ?`);
  const scheduleRetry = db.prepare(`
    UPDATE post_match_replays SET retry_at = ?, diagnostic = COALESCE(?,diagnostic)
    WHERE match_key = ? AND replay_signature = ? AND attempts = ? AND replay_done = 0`);
  const storeResult = db.prepare(`
    UPDATE post_match_arena_results
    SET toolkit_json = COALESCE(?, toolkit_json),
        final_json = COALESCE(?, final_json, ?)
    WHERE arena_id = ?`);

  const logSnapshots = new Map();
  let previousFiles = new Map();
  let timer;
  let running;
  let stopped = false;

  function diagnostic(event, detail = {}) {
    report(JSON.stringify({ event, timestamp: new Date().toISOString(), ...detail }));
  }

  async function observeLogs(now, traceId) {
    const filter = /^python(?:_\d+)?\.log$/i;
    const profile = path.join(gameDirectory, 'profile');
    const files = [...await listFiles(profile, filter), ...await listFiles(gameDirectory, filter)];
    const present = new Set(files);
    for (const file of logSnapshots.keys()) if (!present.has(file)) logSnapshots.delete(file);
    for (const file of files) {
      try {
        const version = signature(await fs.stat(file, { bigint: true }));
        if (logSnapshots.get(file)?.version === version) continue;
        const bytes = await readSnapshot(file, MAX_LOG_BYTES, { tail: true });
        if (bytes) logSnapshots.set(file, {
          version, ...inspectLog(bytes),
        });
      } catch (error) {
        if (!isTransientFileError(error)) throw error;
      }
    }

    const arenas = new Map();
    await writeQueue.run(() => {
      for (const snapshot of logSnapshots.values()) {
        for (const match of snapshot.matches.values()) rememberMatch.run(match.key, match.at, match.endedAt, now);
        for (const arena of snapshot.arenas.values()) {
          rememberArena.run(arena.id, arena.at ?? now, Number(arena.received));
          const merged = arenas.get(arena.id) ?? { ...arena, measurements: new Set() };
          for (const score of arena.measurements) merged.measurements.add(score);
          arenas.set(arena.id, merged);
        }
      }
    });

    for (const { id, measurements } of arenas.values()) {
      if (stopped) break;
      if (!measurements.size) continue;
      const version = digest(JSON.stringify([...measurements].sort()));
      if (findArena.get(id)?.log_digest === version) continue;
      const values = [];
      for (const fieldCode of ['damage','kills']) {
        const matches = [...measurements].map(s => JSON.parse(s)[fieldCode]).filter(Number.isSafeInteger);
        if (matches.length === 1) values.push({fieldCode,value:matches[0],unit:fieldCode === 'kills' ? 'ships' : 'damage'});
        if (matches.length > 1) diagnostic('post_match_measurement_conflict', {trace_id:traceId});
      }
      await writeQueue.run(() => savePartial.run(version, values.length ? JSON.stringify(values) : null, id));
    }
  }

  async function inspectReplay(file, version, traceId) {
    const identity = await readReplayIdentity(file);
    if (!identity) return;
    const { key, at } = identity;
    const started = Date.now();
    const now = new Date(started).toISOString();
    let previous = findMatch.get(key);
    if (!previous && toolkit) {
      await writeQueue.run(() => rememberMatch.run(key, at, null, now));
      previous = findMatch.get(key);
    }
    if (!previous || (previous.replay_done && previous.replay_signature === version)) return;
    const attempts = previous.replay_signature === version ? previous.attempts + 1 : 1;
    const received=previous.arena_id && findArena.get(previous.arena_id)?.log_received;
    const limit=PENDING_ATTEMPTS+(received?RECEIPT_ATTEMPTS:0);
    // Poll an unchanged file only a bounded number of times, even after a restart.
    // A receipt allows a few more checks. A changed file starts a new budget.
    if (attempts>limit) return false;
    const leaseUntil = new Date(started + REPLAY_LEASE_MS).toISOString();
    if (!(await writeQueue.run(() => claim.run(version, attempts, leaseUntil, key, previous.attempts, previous.replay_signature, version, version, now))).changes) return false;
    const replayPath = path.join(staging, `${randomUUID()}.wowsreplay`);
    try {
      const bytes = await readSnapshot(file, MAX_REPLAY_BYTES, { expected: version });
      if (!bytes) return true;
      await fs.mkdir(staging, { recursive: true });
      await fs.writeFile(replayPath, bytes, { flag: 'wx', mode: 0o600 });
      const options = { replayPath, gameDirectory, perspective: digest(bytes) };
      let arenaId;
      let evidence = null;
      let candidate = null;
      if (toolkit) {
        try { candidate = await toolkit.parse(options); }
        catch {
          diagnostic('post_match_toolkit_pending', { trace_id: traceId });
          await writeQueue.run(() => db.prepare('UPDATE post_match_replays SET diagnostic=? WHERE match_key=?').run(
            'Toolkit could not decode this replay. The game build may be unsupported or the replay incomplete. Personal log results are shown when available.', key));
        }
      }
      if (!candidate?.complete) try {
        const parsed = await parser.parse(options);
        const normalized = normalizeReplayResultCandidates(parsed);
        const results = parsed.replay.battleResults;
        if (normalized.status !== 'incomplete' && normalized.metadata.battleResultsSchemaCompatible && results?.players?.length) {
          arenaId = normalized.metadata.arenaUniqueId;
          evidence = JSON.stringify({ parser: parsed.parser, results });
        }
      } catch (error) {
        if (!candidate && (error?.code === 'runtime_unavailable' || !parser.getArenaUniqueId)) throw error;
      }
      if (!arenaId && !candidate && parser.getArenaUniqueId) {
        arenaId = (await parser.getArenaUniqueId(options)).arenaUniqueId;
      }
      if (candidate && arenaId && candidate.arena_id !== arenaId) {
        diagnostic('post_match_arena_conflict', { trace_id: traceId });
        return true;
      }
      arenaId = candidate?.arena_id ?? arenaId;
      if (!/^[1-9][0-9]{0,39}$/.test(arenaId ?? '')) return true;
      if (candidate?.complete || evidence) await archive(arenaId, bytes, at, key, 'watch');
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const prior = findArena.get(arenaId)?.toolkit_json ?? null;
        const merged = candidate && prior ? await toolkit.merge(JSON.parse(prior), candidate, staging) : candidate;
        if (candidate && prior && !merged) {
          diagnostic('post_match_perspective_conflict', { trace_id: traceId });
          return true;
        }
        const accepted = await writeQueue.run(() => {
          db.exec('BEGIN IMMEDIATE');
          try {
            if ((findArena.get(arenaId)?.toolkit_json ?? null) !== prior) {
              db.exec('ROLLBACK');
              return false;
            }
            const current = findMatch.get(key);
            if (current.replay_signature === version && current.attempts === attempts &&
                (!current.arena_id || current.arena_id === arenaId)) {
              rememberArena.run(arenaId, now, 0);
              const done = Number(Boolean(merged?.complete || (!toolkit && evidence)));
              link.run(arenaId, done, done, key, arenaId, version, attempts);
              const serialized = merged ? JSON.stringify(merged) : null;
              storeResult.run(serialized, merged?.complete ? serialized : null, evidence, arenaId);
            }
            db.exec('COMMIT');
            return true;
          } catch (error) {
            db.exec('ROLLBACK');
            throw error;
          }
        });
        if (accepted) break;
      }
    } catch (error) {
      diagnostic('post_match_replay_retry', { trace_id: traceId,
        reason: error?.code === 'runtime_unavailable' ? 'runtime_unavailable' : 'replay_results_pending' });
    } finally {
      try {
        await fs.rm(replayPath, { force: true });
      } finally {
        const delay = Math.min(300_000, POLL_MS * 2 ** Math.min(attempts, 6));
        const exhausted=attempts>=limit;
        const retryAt = exhausted?null:new Date(Date.now() + delay).toISOString();
        const note=exhausted?'Final results are still unavailable. Check the game build or select the finished replay. Monitoring resumes when the file changes.':null;
        await writeQueue.run(() => scheduleRetry.run(retryAt, note, key, version, attempts));
      }
    }
    return true;
  }

  async function poll(traceId) {
    const now = new Date().toISOString();
    await observeLogs(now, traceId);
    const files = (await Promise.all(replayDirectories.map(
      directory => listFiles(directory, /^(?!temp\.wowsreplay$).*\.wowsreplay$/i),
    ))).flat().sort().reverse();
    const current = new Map();
    let parsed = 0;
    for (const file of files) {
      if (stopped) break;
      try {
        const stat = await fs.stat(file, { bigint: true });
        if (stat.size < 12 || stat.size > MAX_REPLAY_BYTES) continue;
        const version = signature(stat);
        current.set(file, version);
        if (parsed < 2 && previousFiles.get(file) === version && await inspectReplay(file, version, traceId)) parsed += 1;
      } catch (error) {
        if (!isTransientFileError(error)) throw error;
      }
    }
    previousFiles = current;
    if (!stopped && publishReports) await publishReports();
  }

  function tick() {
    if (running || stopped) return running;
    const traceId = createTraceId();
    running = runWithTraceId(traceId, () => poll(traceId))
      .catch(() => diagnostic('post_match_watch_failed', { trace_id: traceId }))
      .finally(() => { running = null; });
    return running;
  }

  return {
    pollOnce:tick,
    start() {
      if (timer || stopped) return;
      timer = setInterval(tick, POLL_MS);
      timer.unref();
      tick();
    },
    async close() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
    list() {
      return db.prepare(`
        SELECT m.match_key, m.match_started_at, m.ended_at, a.arena_id, a.log_received, a.partial_json, a.final_json, a.toolkit_json,
          COALESCE(m.ended_at, m.match_started_at) AS sort_at
        FROM post_match_replays m LEFT JOIN post_match_arena_results a ON a.arena_id = m.arena_id
        WHERE (m.ended_at IS NOT NULL OR a.arena_id IS NOT NULL)
        AND (m.arena_id IS NULL OR m.match_key = (
          SELECT p.match_key FROM post_match_replays p WHERE p.arena_id = m.arena_id
          ORDER BY p.ended_at IS NULL, p.observed_at, p.match_key LIMIT 1
        ))
        UNION ALL
        SELECT NULL, NULL, NULL, a.arena_id, a.log_received, a.partial_json, a.final_json, a.toolkit_json, a.observed_at
        FROM post_match_arena_results a WHERE NOT EXISTS (SELECT 1 FROM post_match_replays m WHERE m.arena_id = a.arena_id)
        ORDER BY sort_at DESC LIMIT 25`).all().map(row => {
        const toolkit = row.toolkit_json ? JSON.parse(row.toolkit_json) : null;
        return {
          archives: db.prepare('SELECT filename FROM post_match_archives WHERE arena_id=? ORDER BY filename').all(row.arena_id),
          decisions: db.prepare('SELECT action,winner,note,actor,at FROM post_match_decisions WHERE arena_id=? ORDER BY id').all(row.arena_id),
          notes: db.prepare('SELECT diagnostic FROM post_match_replays WHERE match_key=? AND diagnostic IS NOT NULL').all(row.match_key).map(r => r.diagnostic),
          matchKey: row.match_key,
          arenaId: row.arena_id,
          matchStartedAt: row.match_started_at,
          endedAt: row.ended_at,
          status: row.final_json ? 'FINAL_RESULTS_AVAILABLE' : 'MATCH_ENDED',
          logResultsReceived: Boolean(row.log_received),
          partialResults: row.partial_json ? JSON.parse(row.partial_json) : null,
          partialScoreboard: toolkit?.complete ? null : toolkit,
          finalResults: row.final_json ? JSON.parse(row.final_json) : null,
        };
      });
    },
    async download(arena, filename) {
      if (!db.prepare('SELECT 1 FROM post_match_archives WHERE arena_id=? AND filename=?').get(arena, filename)) return null;
      return fs.readFile(path.join(archiveDir, filename));
    },
    async decide(arena, input, actor) {
      if (!['confirm','override','void'].includes(input?.action) || typeof input.note !== 'string' ||
          !input.note.trim() || input.note.length > 500 || (input.action === 'override' && ![-1,0,1].includes(input.winner))) throw new Error('Invalid decision or note.');
      await writeQueue.run(() => {
        const row = db.prepare('SELECT final_json FROM post_match_arena_results WHERE arena_id=?').get(arena);
        if (!row || (input.action === 'confirm' && !row.final_json)) throw new Error('Official results unavailable.');
        db.prepare('INSERT INTO post_match_decisions(arena_id,action,winner,note,actor,at) VALUES(?,?,?,?,?,?)')
          .run(arena,input.action,input.action === 'override' ? input.winner : null,input.note.trim(),actor,new Date().toISOString());
      });
    },
    statusFor(arena) {
      const row=db.prepare('SELECT final_json, toolkit_json, partial_json FROM post_match_arena_results WHERE arena_id=?').get(arena);
      if (!row) return null;
      return {...JSON.parse(row.final_json ?? row.toolkit_json ?? '{}'),arena_id:arena,
        notes:row.partial_json && !row.final_json ? ['Personal log results available for review.'] : []};
    },
    async attach(arena, bytes, interactionId=null) {
      if (!toolkit || (arena && !findArena.get(arena))) throw new Error('Arena or Toolkit unavailable.');
      const receipt=interactionId && db.prepare('SELECT arena_id FROM post_match_command_receipts WHERE interaction_id=?').get(interactionId);
      if(receipt) return receipt.arena_id;
      await fs.mkdir(staging, {recursive:true});
      const replayPath = path.join(staging, randomUUID() + '.wowsreplay');
      try {
        await fs.writeFile(replayPath, bytes, {flag:'wx'});
        const identity = await readReplayIdentity(replayPath);
        if (!identity) throw new Error('Invalid replay header.');
        const candidate = await toolkit.parse({gameDirectory,replayPath,perspective:identity.key});
        if (!candidate || !/^[1-9][0-9]{0,39}$/.test(candidate.arena_id) || (arena && candidate.arena_id !== arena)) throw new Error('Server arena ID mismatch.');
        arena=candidate.arena_id;
        const prior = findArena.get(arena)?.toolkit_json ?? null;
        const merged = prior ? await toolkit.merge(JSON.parse(prior), candidate, staging) : candidate;
        if (!merged) throw new Error('Conflicting replay facts.');
        if (prior) merged.source = 'merged_replays';
        await archive(arena, bytes, identity.at, identity.key, interactionId && !prior ? 'submission' : 'upload');
        await writeQueue.run(() => {
          db.exec('BEGIN IMMEDIATE');
          try {
          rememberArena.run(arena,new Date().toISOString(),0);
          const serialized = JSON.stringify(merged);
          const changed = db.prepare('UPDATE post_match_arena_results SET toolkit_json=?,final_json=COALESCE(?,final_json) WHERE arena_id=? AND toolkit_json IS ?')
            .run(serialized,merged.complete ? serialized : null,arena,prior);
          if (!changed.changes) throw new Error('Match changed. Retry attachment.');
          if(interactionId) db.prepare('INSERT INTO post_match_command_receipts VALUES (?,?)').run(interactionId,arena);
          db.exec('COMMIT');
          } catch(error) {db.exec('ROLLBACK');throw error;}
        });
        return arena;
      } finally { await fs.rm(replayPath,{force:true}); }
    },
  };
}
