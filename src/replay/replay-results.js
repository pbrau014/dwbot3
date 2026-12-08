import { FIELD_NAMES } from '../domain/field-candidate-parser.js';

const DWBOT_FIELDS = FIELD_NAMES;

function nonemptyString(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function finiteNonnegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function candidate(fieldName, value, sourcePath, status = null) {
  const absent = value === null || value === undefined;
  const missingStatus = status === 'unmapped' && absent ? 'missing' : status || (absent ? 'missing' : 'candidate');
  return Object.freeze({
    fieldName,
    rawValue: value ?? null,
    normalizedValue: missingStatus === 'unmapped' ? null : value ?? null,
    sourcePath,
    status: missingStatus,
    reviewState: 'review_required',
  });
}

const METRIC_SCOPES = Object.freeze(['common', 'player_public', 'player_extra', 'ribbon', 'own_private']);
const MAX_METRICS = 20000;
const MAX_METRIC_JSON_BYTES = 1024 * 1024;

function plainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function replayClientBuild(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/(?:^|[,.])(\d{7,})$/);
  return match ? match[1] : null;
}

function safeAccountDbId(value) {
  const text = typeof value === 'string' ? value : Number.isSafeInteger(value) ? String(value) : null;
  return text && /^\d{1,24}$/.test(text) ? text : null;
}

function flattenMetricScope(metrics, capture, { scope, subjectKey, subjectAccountDbId = null, value, pathPrefix, sourcePrefix }) {
  if (value === null || value === undefined || capture.truncated) return;
  if (!plainObject(value)) throw new Error('BattleResults ' + scope + ' data must be a structured object.');
  const visit = (object, parentKey, sourcePath, depth) => {
    if (capture.truncated) return false;
    if (depth > 8) { capture.truncated = true; return false; }
    for (const key of Object.keys(object).sort()) {
      if (capture.truncated) return false;
      if (!key || key.length > 160 || key.startsWith('__')) { capture.truncated = true; return false; }
      const entry = object[key];
      const metricPath = parentKey ? parentKey + '.' + key : key;
      const entrySourcePath = sourcePath + '.' + key;
      if (plainObject(entry)) {
        if (!visit(entry, metricPath, entrySourcePath, depth + 1)) return false;
        continue;
      }
      let valueJson;
      try { valueJson = JSON.stringify(entry); } catch { capture.truncated = true; return false; }
      if (valueJson === undefined || Buffer.byteLength(valueJson, 'utf8') > 32768) { capture.truncated = true; return false; }
      const metricKey = pathPrefix + metricPath;
      const metricBytes = Buffer.byteLength(JSON.stringify({ key: metricKey, value: entry ?? null }), 'utf8');
      const separatorBytes = metrics.length === 0 ? 0 : 1;
      if (metrics.length >= MAX_METRICS || capture.serializedBytes + separatorBytes + metricBytes > MAX_METRIC_JSON_BYTES) {
        capture.truncated = true;
        return false;
      }
      metrics.push(Object.freeze({
        scope, subjectKey, subjectAccountDbId,
        metricKey,
        sourcePath: entrySourcePath,
        rawValue: entry ?? null,
        value: entry ?? null,
        status: entry === null || entry === undefined ? 'missing' : 'candidate',
        visibility: 'admin_only',
      }));
      capture.serializedBytes += separatorBytes + metricBytes;
    }
    return true;
  };
  visit(value, '', sourcePrefix, 0);
}

function normalizeBattleResults(replay) {
  const source = replay.battleResults;
  if (source === undefined || source === null) return { summary: null, metrics: Object.freeze([]), metricsTruncated: false };
  if (!plainObject(source) || (source.players !== undefined && (!Array.isArray(source.players) || source.players.length > 64)) ||
      (source.common !== undefined && source.common !== null && !plainObject(source.common)) ||
      (source.ownPrivate !== undefined && source.ownPrivate !== null && !plainObject(source.ownPrivate))) {
    throw new Error('BattleResults parser output has an invalid structure.');
  }
  const metrics = [];
  const metricCapture = { truncated: false, serializedBytes: 2 };
  flattenMetricScope(metrics, metricCapture, { scope: 'common', subjectKey: 'battle', value: source.common, pathPrefix: 'common.', sourcePrefix: 'battleResults.common' });
  const players = source.players || [];
  const publicPlayerSubjects = [];
  players.forEach((player, index) => {
    if (!plainObject(player) || (player.stats !== undefined && !plainObject(player.stats)) ||
        (player.extra !== undefined && player.extra !== null && !plainObject(player.extra)) ||
        (player.ribbonCounts !== undefined && player.ribbonCounts !== null && !plainObject(player.ribbonCounts))) {
      throw new Error('BattleResults player entry has an invalid structure.');
    }
    const accountDbId = safeAccountDbId(player.accountDbId);
    const subjectKey = 'slot:' + index + (accountDbId ? ':account:' + accountDbId : '');
    publicPlayerSubjects.push(Object.freeze({ accountDbId, slot: index }));
    flattenMetricScope(metrics, metricCapture, { scope: 'player_public', subjectKey, subjectAccountDbId: accountDbId, value: player.stats, pathPrefix: 'player_public.', sourcePrefix: 'battleResults.players[' + index + '].stats' });
    flattenMetricScope(metrics, metricCapture, { scope: 'player_extra', subjectKey, subjectAccountDbId: accountDbId, value: player.extra, pathPrefix: 'player_extra.', sourcePrefix: 'battleResults.players[' + index + '].extra' });
    flattenMetricScope(metrics, metricCapture, { scope: 'ribbon', subjectKey, subjectAccountDbId: accountDbId, value: player.ribbonCounts, pathPrefix: 'ribbon.', sourcePrefix: 'battleResults.players[' + index + '].ribbonCounts' });
  });
  const ownerAccountDbId = safeAccountDbId(source.ownerAccountDbId || replay.ownAccountDbId);
  flattenMetricScope(metrics, metricCapture, { scope: 'own_private', subjectKey: 'owner' + (ownerAccountDbId ? ':account:' + ownerAccountDbId : ''), subjectAccountDbId: ownerAccountDbId, value: source.ownPrivate, pathPrefix: 'own_private.', sourcePrefix: 'battleResults.ownPrivate' });
  return {
    summary: Object.freeze({
      schemaBuild: nonemptyString(source.schemaBuild),
      arenaUniqueId: nonemptyString(source.arenaUniqueId),
      ownerAccountDbId,
      common: source.common || null,
      players: Object.freeze(publicPlayerSubjects),
      ownPrivate: source.ownPrivate || null,
    }),
    metrics: Object.freeze(metrics),
    metricsTruncated: metricCapture.truncated,
  };
}

export function normalizeReplayResultCandidates(parsed) {
  const parser = parsed?.parser;
  const replay = parsed?.replay;
  if (!parser || typeof parser.name !== 'string' || typeof parser.version !== 'string' || !replay || typeof replay !== 'object') {
    throw new Error('Replay parser output is invalid.');
  }

  const ownStats = replay.ownStats && typeof replay.ownStats === 'object' ? replay.ownStats : null;
  const battleResults = normalizeBattleResults(replay);
  const clientBuild = replayClientBuild(replay.gameVersion);
  const parserSchemaBuild = nonemptyString(parser.schemaBuild);
  const resultSchemaBuild = battleResults.summary?.schemaBuild || null;
  const declaredSchemaBuilds = [parserSchemaBuild, resultSchemaBuild].filter(Boolean);
  const battleResultsSchemaCompatible = Boolean(clientBuild && declaredSchemaBuilds.length > 0 && declaredSchemaBuilds.every((build) => build === clientBuild));
  const schemaSourceSha256 = typeof parser.schemaSourceSha256 === 'string' && /^[a-f0-9]{64}$/.test(parser.schemaSourceSha256) ? parser.schemaSourceSha256 : null;
  const schemaSourceRepository = nonemptyString(parser.schemaSourceRepository);
  const schemaSourcePath = nonemptyString(parser.schemaSourcePath);
  const schemaSource = schemaSourceSha256 && schemaSourceRepository && schemaSourcePath
    ? Object.freeze({ repository: schemaSourceRepository, path: schemaSourcePath, sha256: schemaSourceSha256 })
    : null;
  const common = replay.common && typeof replay.common === 'object' ? replay.common : null;
  const ownTeam = Number.isInteger(ownStats?.team_id) && ownStats.team_id >= 0 ? ownStats.team_id : null;
  const winnerTeam = Number.isInteger(common?.winner_team_id) && common.winner_team_id >= 0 ? common.winner_team_id : null;
  const outcome = ownTeam !== null && winnerTeam !== null ? (ownTeam === winnerTeam ? 'win' : 'loss') : null;
  const rawCredits = ownStats?.credits ?? null;
  const rawFreeXp = ownStats?.freeXp ?? null;
  const rawDamage = finiteNumber(ownStats?.damage);
  const rawXp = ownStats?.exp ?? null;
  const rawKills = finiteNonnegativeInteger(ownStats?.ships_killed);
  const battleType = nonemptyString(replay.gameType);
  const trainingRoom = /training/i.test(battleType || '');

  const values = new Map([
    ['result', [outcome, 'replay.common.winner_team_id + replay.ownStats.team_id', null]],
    ['player', [nonemptyString(replay.playerName), 'replay.playerName', null]],
    ['map', [nonemptyString(replay.mapDisplayName) || nonemptyString(replay.mapName), 'replay.mapDisplayName|mapName', null]],
    ['mode', [battleType || (Number.isInteger(replay.gameMode) ? replay.gameMode : null), 'replay.gameType|gameMode', null]],
    ['battleStart', [nonemptyString(replay.battleStart), 'replay.battleStart', null]],
    ['credits', [rawCredits, 'replay.ownStats.credits', 'unmapped']],
    ['freeXp', [rawFreeXp, 'replay.ownStats.freeXp', 'unmapped']],
    ['damage', [rawDamage, 'replay.ownStats.damage', null]],
    ['xp', [rawXp, 'replay.ownStats.exp', 'unmapped']],
    ['kills', [rawKills, 'replay.ownStats.ships_killed', rawKills === null ? 'unmapped' : null]],
  ]);
  const fields = DWBOT_FIELDS.map((name) => {
    const [value, sourcePath, forcedStatus] = values.get(name);
    return candidate(name, value, sourcePath, forcedStatus);
  });

  return Object.freeze({
    parser: Object.freeze({
      name: parser.name,
      version: parser.version,
      schemaBuild: typeof parser.schemaBuild === 'string' ? parser.schemaBuild : null,
      schemaSource,
    }),
    status: replay.complete && Number.isInteger(replay.battleResultsPacketCount) && replay.battleResultsPacketCount > 0
      ? (trainingRoom ? 'training_room_review_required' : 'review_required')
      : 'incomplete',
    identity: Object.freeze({
      accountDbId: typeof replay.ownAccountDbId === 'string' && /^\d{1,24}$/.test(replay.ownAccountDbId) ? replay.ownAccountDbId : null,
      playerName: nonemptyString(replay.playerName),
      realm: ['NA', 'EU', 'ASIA'].includes(replay.homeRealm) ? replay.homeRealm : null,
    }),
    metadata: Object.freeze({
      gameVersion: nonemptyString(replay.gameVersion),
      clientBuild,
      parserSchemaBuild,
      battleResultsSchemaBuild: resultSchemaBuild,
      battleResultsSchemaCompatible,
      battleResultsSchemaSource: schemaSource,
      battleStart: nonemptyString(replay.battleStart),
      battleStartUtc: nonemptyString(replay.battleStartUtc),
      mapName: nonemptyString(replay.mapName),
      mapDisplayName: nonemptyString(replay.mapDisplayName),
      gameType: battleType,
      gameMode: Number.isInteger(replay.gameMode) ? replay.gameMode : null,
      arenaUniqueId: battleResults.summary?.arenaUniqueId ?? null,
      ownVehicleTypeId: safeAccountDbId(replay.ownVehicleTypeId),
      battleResultsPacketCount: Number.isInteger(replay.battleResultsPacketCount) ? replay.battleResultsPacketCount : 0,
      battleResultsMetricsCount: battleResults.metrics.length,
      battleResultsMetricsTruncated: battleResults.metricsTruncated,
    }),
    fields: Object.freeze(fields),
    battleResults: battleResults.summary,
    battleResultsMetrics: battleResults.metrics,
  });
}






