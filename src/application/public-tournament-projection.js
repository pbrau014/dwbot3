import { validatePublicTournamentSnapshot } from '../feed/public-feed-contract.js';
import { validateParticipantViewManifest } from '../feed/public-view-policy.js';

const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;

function normalizedTimestamp(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw new Error(label + ' is invalid.');
  return new Date(value).toISOString();
}

function registrationOrder(left, right) {
  return left.registrationTime.localeCompare(right.registrationTime) ||
    (left.registrationSequence ?? 0) - (right.registrationSequence ?? 0);
}

export function standingRanks(rows) {
  let placement = 0;
  return rows.standings.map((row, index) => {
    const previous = rows.standings[index - 1];
    if (!previous || row.scoreTotalMicrounits !== previous.scoreTotalMicrounits ||
        (rows.fourNight && registrationOrder(previous, row))) placement = index + 1;
    return placement;
  });
}

export function createPublicTournamentProjectionService({ repository, clock = () => new Date() } = {}) {
  const required = ['getEventByCode', 'getEventById', 'getFeedTarget', 'getEnabledDiscordSourceVersion', 'getPublicProjectionRows'];
  if (!repository || required.some((name) => typeof repository[name] !== 'function')) throw new Error('A public tournament projection repository is required.');

  function buildForEvent({ eventRow, code, sourceVersion, publishedAt, requireCoherentRoundRevision = false }) {
    const rows = repository.getPublicProjectionRows({ eventId: eventRow.event_id });
    if(requireCoherentRoundRevision && rows.pendingRoundRevisions?.length) {
      throw Object.assign(new Error('A previously scored round requires a coherent replacement revision.'), {code:'publication_revision_pending'});
    }
    const view = validateParticipantViewManifest(rows.participantViewManifest);
    const pages = new Set(view.pageIds);
    const fields = new Set(view.publicFieldIds);
    const has = (id) => fields.has(id);
    const timestamp = normalizedTimestamp(rows.dataAsOf || publishedAt || clock().toISOString(), 'Snapshot publication time');
    const battleScoresByParticipant = new Map();
    const roundScoresByParticipant = new Map();
    for (const scoreRow of rows.battleScores) {
      const scores = battleScoresByParticipant.get(scoreRow.participantKey) || [];
      scores.push(Object.freeze({ scoreMicrounits: scoreRow.scoreMicrounits, calculatedAt: normalizedTimestamp(scoreRow.calculatedAt, 'Battle score time') }));
      battleScoresByParticipant.set(scoreRow.participantKey, scores);
    }
    for (const scoreRow of rows.roundScores || []) {
      const scores = roundScoresByParticipant.get(scoreRow.participantKey) || [];
      scores.push(Object.freeze({ roundNumber: scoreRow.roundNumber, scoreMicrounits: scoreRow.scoreMicrounits, calculatedAt: normalizedTimestamp(scoreRow.calculatedAt, 'Round score time') }));
      roundScoresByParticipant.set(scoreRow.participantKey, scores);
    }
    const hasRosterPage = pages.has('team_roster') || pages.has('standings') || pages.has('battle_scores') || pages.has('round_scores');
    const ranks = standingRanks(rows);
    const standings = hasRosterPage ? rows.standings.map((row, index) => {
      const score = row.scoreTotalMicrounits;
      if (!Number.isSafeInteger(score) || score < 0 || !Number.isSafeInteger(row.battleCount) || row.battleCount < 0) throw new Error('Stored tournament score exceeds the public numeric range.');
      const allBattleScores = battleScoresByParticipant.get(row.participantKey) || [];
      const allRoundScores = roundScoresByParticipant.get(row.participantKey) || [];
      const sourcedTotal = [...allBattleScores, ...allRoundScores].reduce((total, item) => total + item.scoreMicrounits, 0);
      if (sourcedTotal !== score) throw new Error('Published battle and round score details do not match the public total.');
      return Object.freeze({
        rank: has('overall_standing') ? ranks[index] : null,
        displayName: has('player_display_name') ? row.displayName : null,
        team: has('team_label') ? row.team : null,
        scoreTotalMicrounits: has('total_score') ? score : null,
        ...(row.adjustmentNote && pages.has('standings') ? { adjustmentNote:row.adjustmentNote } : {}),
        battleScores: pages.has('battle_scores') && has('published_battle_score') ? Object.freeze(allBattleScores) : Object.freeze([]),
        roundScores: pages.has('round_scores') && has('published_round_score') ? Object.freeze(allRoundScores) : Object.freeze([]),
      });
    }) : [];
    const schedule = pages.has('event_schedule') ? rows.schedule.map((row) => Object.freeze({
      title: has('phase_name') ? row.title : null,
      description: null,
      startsAt: has('scheduled_at') ? normalizedTimestamp(row.startsAt, 'Schedule start') : null,
      endsAt: has('scheduled_at') && row.endsAt !== null ? normalizedTimestamp(row.endsAt, 'Schedule end') : null,
      timezone: has('event_timezone') ? row.timezone : null,
      status: has('event_status') ? row.status : null,
    })) : [];
    const awards = pages.has('awards') && has('public_award_details')
      ? (rows.publicAwards || []).filter((item) => typeof item.awardName === 'string' && typeof item.publicDescription === 'string')
        .map((item) => Object.freeze({ awardName: item.awardName, description: item.publicDescription, scope: item.awardScope,
          phase: item.tournamentPhase, scoringNight: item.scoringNightKey, status: item.publicStatus || null }))
      : Object.freeze([]);
    if(rows.fourNight && pages.has('awards') && has('public_award_details') && has('player_display_name') && ['closed','archived'].includes(eventRow.status)) {
      const eligible=rows.standings.filter(player=>rows.roundScores.some(score=>score.participantKey===player.participantKey && score.roundNumber===4));
      const finaleScore=player=>rows.roundScores.find(score=>score.participantKey===player.participantKey && score.roundNumber===4).scoreMicrounits;
      if(eligible.length && eligible.length===rows.standings.length) {
        for(const [awardName,score] of [['Grand YOLO winner',finaleScore],['Overall four-night leader',p=>p.scoreTotalMicrounits]]) {
          const ordered=[...eligible].sort((a,b)=>score(b)-score(a)||registrationOrder(a,b));
          const first=ordered[0];
          const shared=ordered.length>1 && score(first)===score(ordered[1]) && !registrationOrder(first,ordered[1]);
          awards.push(Object.freeze({awardName,description:shared?'Shared first place. Placement prize pending organizer review.':first.displayName,scope:'grand_final',phase:'grand_yolo_final',scoringNight:null,status:shared?'pending':'awarded'}));
        }
      }
    }
    const overview = pages.has('event_overview');
    const occurrenceScoped = view.evidenceRequirements?.scope === 'per_occurrence_override';
    const evidenceRequirements = view.evidenceRequirements
      ? Object.freeze({ ...view.evidenceRequirements, ...(occurrenceScoped ? { occurrences: Object.freeze((rows.occurrences || []).map(item=>Object.freeze({gameId:item.gameId,roundNumber:item.roundNumber,gameNumber:item.gameNumber,...(item.logScoreMetric?{logScoreMetric:item.logScoreMetric}:{}),items:item.items?Object.freeze(item.items.map(entry=>Object.freeze({id:entry.id,status:entry.status}))):null}))) } : {}) })
      : null;
    const scoreGames = !occurrenceScoped && evidenceRequirements?.items.some((item) =>
      item.id === 'python_log' && ['required', 'optional'].includes(item.status))
      ? (rows.occurrences || []).filter((item) => item.logScoreMetric).map(({ gameId, roundNumber, gameNumber, logScoreMetric }) =>
        Object.freeze({ gameId, roundNumber, gameNumber, logScoreMetric }))
      : [];
    const snapshot = Object.freeze({
      schemaVersion: pages.has('awards') && has('public_award_details') ? 6 : view.evidenceRequirements ? (occurrenceScoped ? 5 : 4) : 3,
      view: view.evidenceRequirements
        ? Object.freeze({ pageIds: view.pageIds, publicFieldIds: view.publicFieldIds, evidenceRequirements: scoreGames.length
          ? Object.freeze({ ...evidenceRequirements, scoreGames: Object.freeze(scoreGames) }) : evidenceRequirements })
        : pages.has('awards') && has('public_award_details')
          ? Object.freeze({ pageIds: view.pageIds, publicFieldIds: view.publicFieldIds, evidenceRequirements: null })
          : Object.freeze({ pageIds: view.pageIds, publicFieldIds: view.publicFieldIds }),
      event: Object.freeze({ eventCode: code,
        name: overview && has('event_name') ? eventRow.name : null,
        format: null,
        timezone: overview && has('event_timezone') ? eventRow.timezone : null,
        status: overview && has('event_status') ? eventRow.status : null,
        startsAt: overview && has('scheduled_at') && eventRow.starts_at !== null ? normalizedTimestamp(eventRow.starts_at, 'Event start') : null,
        endsAt: overview && has('scheduled_at') && eventRow.ends_at !== null ? normalizedTimestamp(eventRow.ends_at, 'Event end') : null }),
      sourceVersion, dataAsOf: timestamp, publishedAt: timestamp,
      standings: Object.freeze(standings), schedule: Object.freeze(schedule), ...(pages.has('awards') && has('public_award_details') ? { awards } : {}),
    });
    validatePublicTournamentSnapshot(snapshot, { expectedEventCode: code });
    return snapshot;
  }

  function readSnapshot({ eventCode, sourceVersion, publishedAt, destination, endpoint, publicationId, channelId, purpose, visibility } = {}) {
    const code = String(eventCode || '').trim().toUpperCase();
    if (!EVENT_CODE.test(code)) throw new Error('Event code is invalid.');
    if (!Number.isSafeInteger(sourceVersion) || sourceVersion < 1) throw new Error('A positive public feed source version is required.');
    const eventRow = repository.getEventByCode({ eventCode: code });
    if (!eventRow) throw new Error('Event was not found.');
    const target = repository.getFeedTarget({ eventId: eventRow.event_id });
    const discordVersion = repository.getEnabledDiscordSourceVersion({ eventId: eventRow.event_id });
    const feedHasVersion = target?.enabled === 1 && target.source_version === sourceVersion;
    const discordHasVersion = Number(discordVersion || 0) === sourceVersion;
    let matches = feedHasVersion || discordHasVersion;
    if (destination === 'feed') {
      const selected = repository.getPublicationDestination?.({ eventId: eventRow.event_id, destination });
      matches = typeof endpoint === 'string' && endpoint.length > 0 &&
        selected?.enabled === 1 && selected.source_version === sourceVersion && selected.endpoint === endpoint;
    } else if (destination === 'discord') {
      const selected = repository.getPublicationDestination?.({ eventId: eventRow.event_id, destination, publicationId });
      matches = typeof publicationId === 'string' && publicationId.length > 0 &&
        typeof channelId === 'string' && channelId.length > 0 &&
        typeof purpose === 'string' && purpose.length > 0 && typeof visibility === 'string' && visibility.length > 0 &&
        selected?.enabled === 1 && selected.source_version === sourceVersion &&
        selected.channel_id === channelId && selected.purpose === purpose && selected.visibility === visibility;
    } else if (destination !== undefined) {
      throw new Error('Publication destination is invalid.');
    }
    if (!matches) throw Object.assign(new Error('No enabled publication destination has the requested source version.'), { code: 'stale_projection_version' });
    return buildForEvent({ eventRow, code, sourceVersion, publishedAt, requireCoherentRoundRevision:true });
  }

  function readPreview({ eventId, requireCoherentRoundRevision = false } = {}) {
    if (typeof eventId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(eventId)) throw new Error('Event ID is invalid.');
    const eventRow = repository.getEventById({ eventId });
    if (!eventRow) throw new Error('Event was not found.');
    const feed = repository.getFeedTarget({ eventId });
    const discordVersion = repository.getEnabledDiscordSourceVersion({ eventId });
    const highWater = typeof repository.getPublicationRevisionHighWater === 'function'
      ? repository.getPublicationRevisionHighWater({ eventId })
      : Math.max(0, Number(feed?.source_version || 0), Number(discordVersion || 0));
    if (!Number.isSafeInteger(highWater) || highWater < 0 || highWater >= Number.MAX_SAFE_INTEGER) throw new Error('Publication revision range exhausted.');
    const sourceVersion = highWater + 1;
    return buildForEvent({ eventRow, code: eventRow.event_code, sourceVersion, requireCoherentRoundRevision, publishedAt: clock().toISOString() });
  }
  function consistentRead(read) {
    return typeof repository.withReadSnapshot==='function' ? repository.withReadSnapshot(read) : read();
  }
  function buildSnapshot(input) { return consistentRead(()=>readSnapshot(input)); }
  function buildPreview(input) { return consistentRead(()=>readPreview(input)); }
  return Object.freeze({ buildSnapshot, buildPreview });
}
