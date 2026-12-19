import { createHash, randomUUID } from 'node:crypto';
import { assertSettingsEditable } from './settings-deadline.js';

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const KINDS = new Set(['damage', 'kills', 'race', 'grand']);
const POOL_PHASES = new Set(['pilot', 'single_event', 'regular_season', 'postseason', 'custom']);
const CLASS_NAMES = Object.freeze(['Destroyer', 'Cruiser', 'Battleship']);
const NEUTRAL_MIN = 0.1;
const COEFFICIENT_MAX = 5;
const POOL_MAX = 1_000_000_000;

function validNight(value) {
  return typeof value === 'string' && NIGHT.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00.000Z')) &&
    new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value;
}
function checkedSettings(scoreKind, settings, classWeights) {
  if (!KINDS.has(scoreKind) || !settings || typeof settings !== 'object' || Array.isArray(settings) ||
      !classWeights || typeof classWeights !== 'object' || Array.isArray(classWeights)) throw new Error('Scoring coefficient profile is invalid.');
  const expected = scoreKind === 'grand'
    ? ['multiplier', 'tierWeight', 'damageWeight', 'killsWeight', 'timeWeight']
    : ['pool', 'multiplier', 'tierPower'];
  if (Object.keys(settings).length !== expected.length || expected.some(key => !Object.hasOwn(settings, key))) throw new Error('Scoring settings do not match the selected formula.');
  for (const [key, value] of Object.entries(settings)) {
    const min = key === 'pool' ? 0 : NEUTRAL_MIN;
    const max = key === 'pool' ? POOL_MAX : COEFFICIENT_MAX;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error('Scoring setting is outside its supported range: ' + key);
  }
  if (Object.keys(classWeights).length !== CLASS_NAMES.length || CLASS_NAMES.some(key => !Object.hasOwn(classWeights, key))) throw new Error('Class weights must define Destroyer, Cruiser and Battleship.');
  for (const [key, value] of Object.entries(classWeights)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < NEUTRAL_MIN || value > COEFFICIENT_MAX) throw new Error('Class weight is outside its supported range: ' + key);
  }
  return { settings: Object.freeze({ ...settings }), classWeights: Object.freeze({ ...classWeights }) };
}

export function validateEventScoringCoefficientProfile(scoreKind, settings, classWeights) {
  return Object.freeze(checkedSettings(scoreKind, settings, classWeights));
}

export function createEventScoringCoefficientsRepository({ db, adminAudit } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function' || typeof adminAudit?.insertInTransaction !== 'function') {
    throw new Error('An open scoring persistence context and audit repository are required.');
  }

  function getLatest({ eventId, scoringNightKey, eventConfigurationId } = {}) {
    if (!ID.test(eventId || '') || !validNight(scoringNightKey)) throw new Error('Scoring coefficient lookup is invalid.');
    const row = eventConfigurationId
      ? db.prepare('SELECT * FROM event_scoring_coefficient_versions WHERE event_id=? AND scoring_night_key=? AND event_configuration_id=? ORDER BY profile_version DESC LIMIT 1').get(eventId,scoringNightKey,eventConfigurationId)
      : db.prepare('SELECT * FROM event_scoring_coefficient_versions WHERE event_id=? AND scoring_night_key=? ORDER BY profile_version DESC LIMIT 1').get(eventId,scoringNightKey);
    if (!row) return null;
    const payload = { eventId: row.event_id, eventConfigurationId: row.event_configuration_id, scoringNightKey: row.scoring_night_key,
      scoreKind: row.score_kind, profileVersion: row.profile_version, settings: JSON.parse(row.settings_json), classWeights: JSON.parse(row.class_weights_json) };
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    if (hash !== row.profile_sha256) throw new Error('Stored scoring coefficient profile hash mismatch.');
    return Object.freeze({ scoringProfileId: row.scoring_profile_id, ...payload, profileSha256: hash,
      createdBy: row.created_by, createdAt: row.created_at, reason: row.reason });
  }

  function save({ eventId, eventConfigurationId, scoringNightKey, scoreKind, settings, classWeights, expectedVersion, actor, reason, createdAt = new Date().toISOString() } = {}) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim() || actor.identity.length > 100 ||
        !ID.test(eventId || '') || !ID.test(eventConfigurationId || '') || !validNight(scoringNightKey) ||
        !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || typeof reason !== 'string' || !reason.trim() || reason.length > 500 ||
        typeof createdAt !== 'string' || !UTC.test(createdAt) || Number.isNaN(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt) {
      throw new Error('Administrator scoring coefficient update is invalid.');
    }
    const normalized = checkedSettings(scoreKind, settings, classWeights);
    db.exec('BEGIN IMMEDIATE');
    try {
      const config = db.prepare('SELECT event_id FROM event_configuration_versions WHERE event_configuration_id=?').get(eventConfigurationId);
      if (!config || config.event_id !== eventId) throw new Error('Scoring profile must use the current event configuration.');
      const latest = getLatest({ eventId, scoringNightKey, eventConfigurationId });
      assertSettingsEditable(db,{eventId,nightKey:scoringNightKey,at:createdAt});
      const activeVersion = latest?.profileVersion || 0;
      if (activeVersion !== expectedVersion) throw Object.assign(new Error('Scoring coefficient profile changed since it was loaded.'), { code: 'profile_version_conflict' });
      const nextVersion = Number(db.prepare('SELECT COALESCE(MAX(profile_version),0)+1 AS next_version FROM event_scoring_coefficient_versions WHERE event_id=? AND scoring_night_key=?').get(eventId,scoringNightKey).next_version);
      const payload = { eventId, eventConfigurationId, scoringNightKey, scoreKind, profileVersion: nextVersion,
        settings: normalized.settings, classWeights: normalized.classWeights };
      const profileSha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
      const scoringProfileId = randomUUID();
      db.prepare('INSERT INTO event_scoring_coefficient_versions (scoring_profile_id,event_id,event_configuration_id,scoring_night_key,score_kind,profile_version,settings_json,class_weights_json,profile_sha256,created_by,created_at,reason) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(scoringProfileId,eventId,eventConfigurationId,scoringNightKey,scoreKind,nextVersion,JSON.stringify(normalized.settings),JSON.stringify(normalized.classWeights),profileSha256,actor.identity.trim(),createdAt,reason.trim());
      adminAudit.insertInTransaction({ actor, action:'scoring.coefficients.save', targetType:'event-scoring-night', targetId:eventId + ':' + scoringNightKey,
        occurredAt:createdAt, before:latest ? { profileVersion:latest.profileVersion, scoreKind:latest.scoreKind, settings:latest.settings, classWeights:latest.classWeights } : null,
        after:{ scoringProfileId, profileVersion:nextVersion, eventConfigurationId, scoreKind, settings:normalized.settings, classWeights:normalized.classWeights,
          profileSha256, reason:reason.trim() } });
      db.exec('COMMIT');
      return Object.freeze({ scoringProfileId, ...payload, profileSha256, createdBy:actor.identity.trim(), createdAt, reason:reason.trim() });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function getLatestPhasePool({ eventId, tournamentPhase, eventConfigurationId } = {}) {
    if (!ID.test(eventId || '') || !POOL_PHASES.has(tournamentPhase) ||
        (eventConfigurationId !== undefined && !ID.test(eventConfigurationId || ''))) throw new Error('Scoring phase-pool lookup is invalid.');
    const row = eventConfigurationId
      ? db.prepare('SELECT * FROM event_scoring_phase_pool_versions WHERE event_id=? AND tournament_phase=? AND event_configuration_id=? ORDER BY profile_version DESC LIMIT 1').get(eventId,tournamentPhase,eventConfigurationId)
      : db.prepare('SELECT * FROM event_scoring_phase_pool_versions WHERE event_id=? AND tournament_phase=? ORDER BY profile_version DESC LIMIT 1').get(eventId,tournamentPhase);
    if (!row) return null;
    const payload = { eventId:row.event_id,eventConfigurationId:row.event_configuration_id,tournamentPhase:row.tournament_phase,
      profileVersion:row.profile_version,poolAmount:row.pool_amount };
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    if (hash !== row.profile_sha256) throw new Error('Stored scoring phase-pool hash mismatch.');
    return Object.freeze({phasePoolId:row.phase_pool_id,...payload,profileSha256:hash,createdBy:row.created_by,createdAt:row.created_at,reason:row.reason});
  }

  function savePhasePool({eventId,eventConfigurationId,tournamentPhase,poolAmount,expectedVersion,actor,reason,createdAt=new Date().toISOString()}={}) {
    if (actor?.role!=='administrator' || typeof actor.identity!=='string' || !actor.identity.trim() || actor.identity.length>100 ||
        !ID.test(eventId||'') || !ID.test(eventConfigurationId||'') || !POOL_PHASES.has(tournamentPhase) ||
        typeof poolAmount!=='number' || !Number.isFinite(poolAmount) || poolAmount<0 || poolAmount>POOL_MAX ||
        !Number.isSafeInteger(expectedVersion) || expectedVersion<0 || typeof reason!=='string' || !reason.trim() || reason.length>500 ||
        typeof createdAt!=='string' || !UTC.test(createdAt) || Number.isNaN(Date.parse(createdAt)) || new Date(createdAt).toISOString()!==createdAt) {
      throw new Error('Administrator scoring phase-pool update is invalid.');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const config=db.prepare('SELECT event_id FROM event_configuration_versions WHERE event_configuration_id=?').get(eventConfigurationId);
      if(!config || config.event_id!==eventId) throw new Error('Scoring phase pool must use this event configuration.');
      const latest=getLatestPhasePool({eventId,tournamentPhase,eventConfigurationId});
      assertSettingsEditable(db,{eventId,at:createdAt});
      if((latest?.profileVersion||0)!==expectedVersion) throw Object.assign(new Error('Scoring phase pool changed since it was loaded.'),{code:'phase_pool_version_conflict'});
      const nextVersion=Number(db.prepare('SELECT COALESCE(MAX(profile_version),0)+1 AS next_version FROM event_scoring_phase_pool_versions WHERE event_id=? AND tournament_phase=?').get(eventId,tournamentPhase).next_version);
      const payload={eventId,eventConfigurationId,tournamentPhase,profileVersion:nextVersion,poolAmount};
      const profileSha256=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
      const phasePoolId=randomUUID();
      db.prepare('INSERT INTO event_scoring_phase_pool_versions (phase_pool_id,event_id,event_configuration_id,tournament_phase,profile_version,pool_amount,profile_sha256,created_by,created_at,reason) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(phasePoolId,eventId,eventConfigurationId,tournamentPhase,nextVersion,poolAmount,profileSha256,actor.identity.trim(),createdAt,reason.trim());
      adminAudit.insertInTransaction({actor,action:'scoring.phase-pool.save',targetType:'event-scoring-phase',targetId:eventId+':'+tournamentPhase,occurredAt:createdAt,
        before:latest?{profileVersion:latest.profileVersion,poolAmount:latest.poolAmount}:null,
        after:{phasePoolId,profileVersion:nextVersion,eventConfigurationId,tournamentPhase,poolAmount,profileSha256,reason:reason.trim()}});
      db.exec('COMMIT');
      return Object.freeze({phasePoolId,...payload,profileSha256,createdBy:actor.identity.trim(),createdAt,reason:reason.trim()});
    } catch(error) { db.exec('ROLLBACK'); throw error; }
  }

  return Object.freeze({ getLatest, save, getLatestPhasePool, savePhasePool });
}
