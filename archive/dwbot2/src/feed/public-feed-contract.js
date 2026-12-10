import { createHash } from 'node:crypto';
import { PUBLIC_VIEW_FIELDS, PUBLIC_VIEW_PAGES } from './public-view-policy.js';

const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAX_STANDINGS = 250;
const MAX_SCHEDULE_ITEMS = 100;
const MAX_SNAPSHOT_BYTES = 256 * 1024;

function exactObject(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' must be an object.');
  const actual = Object.keys(value).sort(); const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw new Error(label + ' contains missing or unapproved fields.');
}
function text(value, label, maxLength, allowEmpty = false) {
  if (typeof value !== 'string' || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value) || (!allowEmpty && !value.trim())) throw new Error(label + ' is invalid.');
  return value.trim();
}
function timestamp(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !UTC.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(label + ' must be a normalized UTC timestamp.');
  return value;
}
function nullableText(value, label, maxLength) { if (value !== null) text(value, label, maxLength); }

export function validatePublicTournamentSnapshot(snapshot, { expectedEventCode } = {}) {
  exactObject(snapshot, snapshot.schemaVersion === 6
    ? ['schemaVersion', 'view', 'event', 'sourceVersion', 'dataAsOf', 'publishedAt', 'standings', 'schedule', 'awards']
    : ['schemaVersion', 'view', 'event', 'sourceVersion', 'dataAsOf', 'publishedAt', 'standings', 'schedule'], 'Snapshot');
  if (![2, 3, 4, 5, 6].includes(snapshot.schemaVersion)) throw new Error('Snapshot schema version is not supported.');
  const hasEvidenceRequirements = snapshot.schemaVersion >= 4 && (snapshot.schemaVersion < 6 || Object.hasOwn(snapshot.view || {}, 'evidenceRequirements'));
  exactObject(snapshot.view, hasEvidenceRequirements
    ? ['pageIds', 'publicFieldIds', 'evidenceRequirements'] : ['pageIds', 'publicFieldIds'], 'Snapshot view');
  if (!Array.isArray(snapshot.view.pageIds) || !Array.isArray(snapshot.view.publicFieldIds) ||
      new Set(snapshot.view.pageIds).size !== snapshot.view.pageIds.length || new Set(snapshot.view.publicFieldIds).size !== snapshot.view.publicFieldIds.length ||
      snapshot.view.pageIds.some((id) => !PUBLIC_VIEW_PAGES.includes(id)) || snapshot.view.publicFieldIds.some((id) => !PUBLIC_VIEW_FIELDS.includes(id))) {
    throw new Error('Snapshot view manifest contains unsupported or duplicate selections.');
  }
  const pages = new Set(snapshot.view.pageIds); const fields = new Set(snapshot.view.publicFieldIds);
  if (snapshot.schemaVersion === 2 && (pages.has('round_scores') || fields.has('published_round_score'))) {
    throw new Error('Round score details require snapshot schema version 3.');
  }
  if (snapshot.schemaVersion >= 4 && hasEvidenceRequirements && snapshot.view.evidenceRequirements !== null) {
    const evidence = snapshot.view.evidenceRequirements;
    const allowedEvidence = new Set(['personal_score', 'team_score', 'detailed_report', 'credits_xp', 'replay', 'python_log']);
    const occurrenceScoped = evidence?.scope === 'per_occurrence_override';
    const policyKeys = ['items', 'scope', ...(occurrenceScoped && snapshot.schemaVersion >= 5 ? ['occurrences'] : []),
      ...(Object.hasOwn(evidence || {}, 'scoreGames') ? ['scoreGames'] : [])].sort().join(',');
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) ||
        Object.keys(evidence).sort().join(',') !== policyKeys || !['tournament_wide', 'per_occurrence_override'].includes(evidence.scope) ||
        !Array.isArray(evidence.items) || evidence.items.length !== 6) throw new Error('Snapshot evidence requirements are invalid.');
    const seenEvidence = new Set();
    for (const item of evidence.items) {
      if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).sort().join(',') !== 'id,status' ||
          !allowedEvidence.has(item.id) || !['required', 'optional', 'not_collected'].includes(item.status) || seenEvidence.has(item.id)) {
        throw new Error('Snapshot evidence requirement is invalid.');
      }
      seenEvidence.add(item.id);
    }
    if (seenEvidence.size !== allowedEvidence.size) throw new Error('Snapshot evidence requirements are incomplete.');
    if (Object.hasOwn(evidence, 'scoreGames')) {
      if (evidence.scope !== 'tournament_wide' || !Array.isArray(evidence.scoreGames) || evidence.scoreGames.length > 1000) throw new Error('Score game list is invalid.');
      const ids = new Set();
      for (const game of evidence.scoreGames) {
        exactObject(game, ['gameId', 'roundNumber', 'gameNumber', 'logScoreMetric'], 'Score game');
        text(game.gameId, 'Score game ID', 80);
        if (ids.has(game.gameId) || !['damage', 'kills'].includes(game.logScoreMetric) ||
            !Number.isSafeInteger(game.roundNumber) || game.roundNumber < 1 ||
            !Number.isSafeInteger(game.gameNumber) || game.gameNumber < 1) throw new Error('Score game is invalid.');
        ids.add(game.gameId);
      }
    }
    if (snapshot.schemaVersion === 5 || (snapshot.schemaVersion >= 6 && occurrenceScoped)) {
      if (!occurrenceScoped || !Array.isArray(evidence.occurrences) || evidence.occurrences.length > 1000) throw new Error('Occurrence evidence checklist is invalid.');
      const seenGames = new Set();
      for (const occurrence of evidence.occurrences) {
        exactObject(occurrence, ['gameId','roundNumber','gameNumber','items', ...(Object.hasOwn(occurrence || {}, 'logScoreMetric') ? ['logScoreMetric'] : [])], 'Occurrence evidence item');
        text(occurrence.gameId,'Occurrence game ID',80);
        if ((Object.hasOwn(occurrence, 'logScoreMetric') && !['damage', 'kills'].includes(occurrence.logScoreMetric)) || !Number.isSafeInteger(occurrence.roundNumber)||occurrence.roundNumber<1||!Number.isSafeInteger(occurrence.gameNumber)||occurrence.gameNumber<1||seenGames.has(occurrence.gameId)||!Array.isArray(occurrence.items)||occurrence.items.length!==6) throw new Error('Occurrence evidence item is invalid.');
        seenGames.add(occurrence.gameId);const seenItems=new Set();
        for(const item of occurrence.items){exactObject(item,['id','status'],'Occurrence policy');if(!allowedEvidence.has(item.id)||!['required','optional','not_collected'].includes(item.status)||seenItems.has(item.id))throw new Error('Occurrence evidence policy is invalid.');seenItems.add(item.id);}
        if(seenItems.size!==allowedEvidence.size)throw new Error('Occurrence evidence policy is incomplete.');
      }
    }
  }
  const selected = (page, field) => pages.has(page) && fields.has(field);
  if (!Number.isSafeInteger(snapshot.sourceVersion) || snapshot.sourceVersion < 1) throw new Error('Snapshot source version is invalid.');
  timestamp(snapshot.dataAsOf, 'Snapshot data-as-of time'); timestamp(snapshot.publishedAt, 'Snapshot publication time');
  exactObject(snapshot.event, ['eventCode', 'name', 'format', 'timezone', 'status', 'startsAt', 'endsAt'], 'Snapshot event');
  const eventCode = text(snapshot.event.eventCode, 'Event code', 40);
  if (!EVENT_CODE.test(eventCode) || (expectedEventCode && eventCode !== expectedEventCode)) throw new Error('Snapshot event code is invalid or mismatched.');
  nullableText(snapshot.event.name, 'Event name', 160); nullableText(snapshot.event.timezone, 'Event time zone', 100);
  if (snapshot.event.name !== null && !selected('event_overview', 'event_name')) throw new Error('Snapshot contains an unapproved event name.');
  if (snapshot.event.timezone !== null && !selected('event_overview', 'event_timezone')) throw new Error('Snapshot contains an unapproved event time zone.');
  if (snapshot.event.format !== null) throw new Error('Snapshot contains an event format without a public-field selection.');
  if (snapshot.event.status !== null && (!selected('event_overview', 'event_status') || !['draft', 'scheduled', 'active', 'paused', 'closed', 'archived'].includes(snapshot.event.status))) throw new Error('Snapshot event status is invalid or unapproved.');
  timestamp(snapshot.event.startsAt, 'Event start time', true); timestamp(snapshot.event.endsAt, 'Event end time', true);
  if ((snapshot.event.startsAt !== null || snapshot.event.endsAt !== null) && !selected('event_overview', 'scheduled_at')) throw new Error('Snapshot contains unapproved event schedule details.');
  if (!Array.isArray(snapshot.standings) || snapshot.standings.length > MAX_STANDINGS) throw new Error('Snapshot standings exceed the supported count.');
  snapshot.standings.forEach((row, index) => {
    exactObject(row, snapshot.schemaVersion >= 3
      ? ['rank', 'displayName', 'team', 'scoreTotalMicrounits', 'battleScores', 'roundScores', ...(Object.hasOwn(row,'adjustmentNote')?['adjustmentNote']:[])]
      : ['rank', 'displayName', 'team', 'scoreTotalMicrounits', 'battleScores'], 'Standing');
    if (row.rank !== null && (!selected('standings', 'overall_standing') || (row.rank !== index + 1 && !(index > 0 && row.rank === snapshot.standings[index - 1].rank && row.scoreTotalMicrounits === snapshot.standings[index - 1].scoreTotalMicrounits)))) throw new Error('Standing rank is invalid or unapproved.');
    nullableText(row.displayName, 'Standing display name', 120); nullableText(row.team, 'Standing team', 120);
    if (Object.hasOwn(row,'adjustmentNote') && (!pages.has('standings') || typeof row.adjustmentNote!=='string' || !row.adjustmentNote.trim() || row.adjustmentNote.length>600)) throw new Error('Standing adjustment note is invalid.');
    const rosterPage = pages.has('team_roster') || pages.has('standings') || pages.has('battle_scores') || pages.has('round_scores');
    if (row.displayName !== null && (!rosterPage || !fields.has('player_display_name'))) throw new Error('Snapshot contains an unapproved participant name.');
    if (row.team !== null && (!rosterPage || !fields.has('team_label'))) throw new Error('Snapshot contains an unapproved team label.');
    if (row.scoreTotalMicrounits !== null && (!selected('standings', 'total_score') || !Number.isSafeInteger(row.scoreTotalMicrounits))) throw new Error('Standing score is invalid or unapproved.');
    if (row.scoreTotalMicrounits === null && selected('standings', 'total_score')) throw new Error('Selected standing score is missing.');
    if (!Array.isArray(row.battleScores) || row.battleScores.length > 10000 || (row.battleScores.length > 0 && !selected('battle_scores', 'published_battle_score'))) throw new Error('Standing score details are invalid or unapproved.');
    row.battleScores.forEach((score) => {
      exactObject(score, ['scoreMicrounits', 'calculatedAt'], 'Battle score');
      if (!Number.isSafeInteger(score.scoreMicrounits)) throw new Error('Battle score value is invalid.');
      timestamp(score.calculatedAt, 'Battle score time');
    });
    if (snapshot.schemaVersion >= 3) {
      if (!Array.isArray(row.roundScores) || row.roundScores.length > 1000 ||
          (row.roundScores.length > 0 && !selected('round_scores', 'published_round_score'))) throw new Error('Standing round score details are invalid or unapproved.');
      row.roundScores.forEach((score) => {
        exactObject(score, ['roundNumber', 'scoreMicrounits', 'calculatedAt'], 'Round score');
        if (!Number.isSafeInteger(score.roundNumber) || score.roundNumber < 1 || !Number.isSafeInteger(score.scoreMicrounits) || score.scoreMicrounits < 0) throw new Error('Round score value or round number is invalid.');
        timestamp(score.calculatedAt, 'Round score time');
      });
    }
  });
  if (snapshot.schemaVersion === 6) {
    if (!pages.has('awards') || !fields.has('public_award_details') || !Array.isArray(snapshot.awards) || snapshot.awards.length > 250) throw new Error('Public awards are missing or were not approved by the participant view manifest.');
    const scopes = new Set(['event_night','regular_season','postseason','grand_final','game_match_round','team_award']);
    const phases = new Set(['pilot','single_event','regular_season','postseason','grand_yolo_final','custom',null]);
    snapshot.awards.forEach((award) => {
      exactObject(award, ['awardName','description','scope','phase','scoringNight','status'], 'Public award');
      text(award.awardName, 'Public award name', 160); text(award.description, 'Public award description', 1000);
      if (!scopes.has(award.scope) || !phases.has(award.phase) ||
          !(award.scoringNight === null || /^\d{4}-\d{2}-\d{2}$/.test(award.scoringNight)) ||
          !(award.status === null || ['pending','awarded','void'].includes(award.status))) throw new Error('Public award scope, phase, night, or status is invalid.');
    });
  } else if (Object.hasOwn(snapshot, 'awards')) throw new Error('Public awards require snapshot schema version 6.');
  if (snapshot.standings.length > 0 && !['team_roster', 'standings', 'battle_scores', 'round_scores'].some((page) => pages.has(page))) throw new Error('Snapshot contains roster rows without an approved page.');
  if (!Array.isArray(snapshot.schedule) || snapshot.schedule.length > MAX_SCHEDULE_ITEMS) throw new Error('Snapshot schedule exceeds its supported count.');
  if (snapshot.schedule.length > 0 && !pages.has('event_schedule')) throw new Error('Snapshot contains schedule rows without an approved page.');
  snapshot.schedule.forEach((item) => {
    exactObject(item, ['title', 'description', 'startsAt', 'endsAt', 'timezone', 'status'], 'Schedule item');
    nullableText(item.title, 'Schedule title', 160); nullableText(item.description, 'Schedule description', 500);
    if (item.title !== null && !selected('event_schedule', 'phase_name')) throw new Error('Snapshot contains an unapproved phase name.');
    if (item.description !== null) throw new Error('Snapshot contains a schedule description without a public-field selection.');
    timestamp(item.startsAt, 'Schedule start time', true); timestamp(item.endsAt, 'Schedule end time', true);
    if ((item.startsAt !== null || item.endsAt !== null) && !selected('event_schedule', 'scheduled_at')) throw new Error('Snapshot contains unapproved schedule times.');
    nullableText(item.timezone, 'Schedule time zone', 100);
    if (item.timezone !== null && !selected('event_schedule', 'event_timezone')) throw new Error('Snapshot contains an unapproved schedule time zone.');
    if (item.status !== null && (!selected('event_schedule', 'event_status') || !['scheduled', 'active', 'completed', 'cancelled'].includes(item.status))) throw new Error('Schedule status is invalid or unapproved.');
  });
  if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_SNAPSHOT_BYTES) throw new Error('Snapshot exceeds its size limit.');
  return snapshot;
}

export function publicSnapshotSha256(snapshot) {
  validatePublicTournamentSnapshot(snapshot);
  return createHash('sha256').update(JSON.stringify(snapshot), 'utf8').digest('hex');
}
export function publicSnapshotLimits() { return Object.freeze({ maxBytes: MAX_SNAPSHOT_BYTES, maxStandings: MAX_STANDINGS, maxScheduleItems: MAX_SCHEDULE_ITEMS }); }
