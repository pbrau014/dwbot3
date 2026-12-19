import { matchesCurrentRoundEvidence, commonRoundEvidence } from './round-evidence-receipt.js';
import { gameMeasurements } from './game-measurements.js';
import { publicationRevisionHighWater } from './publication-revision.js';
import { readClosedRoundOpeningAuthority, matchesRoundOpeningInputs } from './round-opening-authority.js';
import { fourNightScoringRosterPredicate } from './scoring-roster.js';
import { finalRevision, usesReviewedFinals } from './evening-results.js';

const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const EVENT_ID = /^[A-Za-z0-9_-]{1,80}$/;

function validEventId(value) {
  if (typeof value !== 'string' || !EVENT_ID.test(value)) throw new Error('Event ID is invalid.');
  return value;
}
function validEventCode(value) {
  if (typeof value !== 'string' || !EVENT_CODE.test(value)) throw new Error('Event code is invalid.');
  return value;
}

/** Persistence-only query boundary for sanitized tournament publication projections. */
export function createPublicTournamentProjectionRepository({ db, eventGames } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('An open DWBOT database is required.');
  const eventByCode = db.prepare('SELECT event_id,event_code,name,format,timezone,status,starts_at,ends_at FROM events WHERE event_code=?');
  const eventById = db.prepare('SELECT event_id,event_code,name,format,timezone,status,starts_at,ends_at FROM events WHERE event_id=?');
  const latestConfiguration = db.prepare('SELECT configuration_json,configuration_sha256 FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1');
  const feedTarget = db.prepare('SELECT source_version,enabled FROM participant_feed_targets WHERE event_id=?');
  const discordVersion = db.prepare('SELECT MAX(source_version) AS source_version FROM discord_publications WHERE event_id=? AND enabled=1');
  const standings = db.prepare(
    `WITH ranked_scores AS (
       SELECT sr.submission_id,s.participant_id,sr.score_total_microunits,sr.calculated_at,
              ROW_NUMBER() OVER (PARTITION BY sr.submission_id,sr.record_id ORDER BY sr.calculated_at DESC,sr.score_result_id DESC) AS score_rank
       FROM score_results sr JOIN submissions s ON s.submission_id=sr.submission_id AND s.event_id=sr.event_id
       JOIN reconciled_records rr ON rr.record_id=sr.record_id AND rr.submission_id=s.submission_id
       JOIN events score_event ON score_event.event_id=sr.event_id AND score_event.scoring_rule_set_id=sr.rule_set_id
       JOIN scoring_rule_sets score_authority ON score_authority.rule_set_id=sr.rule_set_id AND score_authority.status='active'
       WHERE sr.event_id=? AND s.status='completed' AND rr.status IN ('complete','corrected') AND sr.calculated_at>=rr.selected_at
       AND NOT EXISTS (SELECT 1 FROM reconciled_records newer WHERE newer.submission_id=rr.submission_id AND newer.record_id<>rr.record_id AND newer.selected_at>=rr.selected_at)
       AND NOT EXISTS (
         SELECT 1 FROM score_results round_result JOIN events current_event ON current_event.event_id=round_result.event_id AND current_event.scoring_rule_set_id=round_result.rule_set_id
         JOIN scoring_rule_sets active_rule ON active_rule.rule_set_id=round_result.rule_set_id AND active_rule.status='active'
         WHERE round_result.event_id=sr.event_id AND round_result.participant_id=s.participant_id AND round_result.round_number IS NOT NULL
         AND round_result.event_configuration_id=(SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=sr.event_id ORDER BY configuration_version DESC LIMIT 1)
         AND (NOT EXISTS (SELECT 1 FROM submission_game_assignments a WHERE a.submission_id=s.submission_id)
          OR round_result.round_number=(SELECT g.round_number FROM submission_game_assignments a JOIN event_games g ON g.game_id=a.game_id WHERE a.submission_id=s.submission_id))
       )
     )
     SELECT ep.participant_id,p.display_name,ep.team_assignment,
            COALESCE(SUM(CASE WHEN rs.score_rank=1 THEN rs.score_total_microunits ELSE 0 END),0) AS score_total_microunits,
            COUNT(DISTINCT CASE WHEN rs.score_rank=1 THEN rs.submission_id END) AS battle_count
     FROM event_participants ep JOIN participants p ON p.participant_id=ep.participant_id AND p.deletion_state IN ('active','anonymized')
     LEFT JOIN ranked_scores rs ON rs.participant_id=ep.participant_id AND rs.score_rank=1
     WHERE ep.event_id=? AND ep.event_role IN ('participant','captain')
       AND ${fourNightScoringRosterPredicate('ep','p')}
     GROUP BY ep.participant_id,p.display_name,ep.team_assignment
     ORDER BY score_total_microunits DESC,p.display_name COLLATE NOCASE ASC,ep.participant_id ASC`);
  const battleScores = db.prepare(
    `WITH ranked_scores AS (
       SELECT sr.score_result_id,sr.submission_id,s.participant_id,sr.score_total_microunits,sr.calculated_at,
              (SELECT g.round_number FROM submission_game_assignments a JOIN event_games g USING(game_id) WHERE a.submission_id=sr.submission_id) AS round_number,
              ROW_NUMBER() OVER (PARTITION BY sr.submission_id,sr.record_id ORDER BY sr.calculated_at DESC,sr.score_result_id DESC) AS score_rank
       FROM score_results sr JOIN submissions s ON s.submission_id=sr.submission_id AND s.event_id=sr.event_id
       JOIN reconciled_records rr ON rr.record_id=sr.record_id AND rr.submission_id=s.submission_id
       JOIN events score_event ON score_event.event_id=sr.event_id AND score_event.scoring_rule_set_id=sr.rule_set_id
       JOIN scoring_rule_sets score_authority ON score_authority.rule_set_id=sr.rule_set_id AND score_authority.status='active'
       WHERE sr.event_id=? AND s.status='completed' AND rr.status IN ('complete','corrected') AND sr.calculated_at>=rr.selected_at
       AND NOT EXISTS (SELECT 1 FROM reconciled_records newer WHERE newer.submission_id=rr.submission_id AND newer.record_id<>rr.record_id AND newer.selected_at>=rr.selected_at)
       AND NOT EXISTS (
         SELECT 1 FROM score_results round_result JOIN events current_event ON current_event.event_id=round_result.event_id AND current_event.scoring_rule_set_id=round_result.rule_set_id
         JOIN scoring_rule_sets active_rule ON active_rule.rule_set_id=round_result.rule_set_id AND active_rule.status='active'
         WHERE round_result.event_id=sr.event_id AND round_result.participant_id=s.participant_id AND round_result.round_number IS NOT NULL
         AND round_result.event_configuration_id=(SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=sr.event_id ORDER BY configuration_version DESC LIMIT 1)
         AND (NOT EXISTS (SELECT 1 FROM submission_game_assignments a WHERE a.submission_id=s.submission_id)
          OR round_result.round_number=(SELECT g.round_number FROM submission_game_assignments a JOIN event_games g ON g.game_id=a.game_id WHERE a.submission_id=s.submission_id))
       )
     ) SELECT score_result_id,submission_id,round_number,participant_id,score_total_microunits,calculated_at FROM ranked_scores WHERE score_rank=1 ORDER BY participant_id,calculated_at,submission_id`);
  const roundScoreGroups = `WITH event_scope AS (SELECT ? AS event_id), scoped AS (
    SELECT sr.*
    FROM score_results sr JOIN events e ON e.event_id=sr.event_id AND e.scoring_rule_set_id=sr.rule_set_id
    JOIN scoring_rule_sets rules ON rules.rule_set_id=sr.rule_set_id AND rules.status='active'
    WHERE sr.event_id=(SELECT event_id FROM event_scope) AND sr.round_number IS NOT NULL
      AND sr.event_configuration_id=(SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=sr.event_id ORDER BY configuration_version DESC LIMIT 1)
    ), known_cohort AS (
      SELECT DISTINCT g.event_id,g.round_number,json_extract(member.value,'$.participantId') AS participant_id
      FROM event_games g JOIN game_opening_snapshots opening ON opening.game_id=g.game_id AND opening.event_id=g.event_id
      JOIN json_each(opening.snapshot_json,'$.roster') member
      WHERE g.status!='void' AND EXISTS (SELECT 1 FROM scoped sr WHERE sr.event_id=g.event_id AND sr.round_number=g.round_number)
    ), eligible AS (
      SELECT sr.* FROM scoped sr WHERE 1=1
      AND (NOT EXISTS(SELECT 1 FROM event_games g WHERE g.event_id=sr.event_id AND g.round_number=sr.round_number AND g.status='void')
        OR EXISTS(SELECT 1 FROM event_games g WHERE g.event_id=sr.event_id AND g.round_number=sr.round_number AND g.status='closed' AND g.closed_at<=sr.calculated_at))
      AND NOT EXISTS (SELECT 1 FROM submissions s
        JOIN submission_game_assignments a ON a.submission_id=s.submission_id JOIN event_games g ON g.game_id=a.game_id
        WHERE s.event_id=sr.event_id AND s.status='completed' AND g.event_id=sr.event_id
          AND g.round_number=sr.round_number AND g.status!='void'
          AND NOT EXISTS (SELECT 1 FROM reconciled_records rr WHERE rr.submission_id=s.submission_id
            AND rr.status IN ('complete','corrected') AND rr.selected_at<=sr.calculated_at
            AND NOT EXISTS (SELECT 1 FROM reconciled_records competing WHERE competing.submission_id=rr.submission_id
              AND competing.record_id<>rr.record_id AND competing.selected_at>=rr.selected_at)))
    ), complete_groups AS (
      SELECT event_id,round_number,calculation_version,inputs_sha256,calculated_at
      FROM eligible e
      GROUP BY event_id,round_number,calculation_version,inputs_sha256,calculated_at
      HAVING COUNT(*)=COUNT(DISTINCT participant_id)
        AND COUNT(*)=(SELECT COUNT(*) FROM known_cohort k WHERE k.event_id=e.event_id AND k.round_number=e.round_number)
    ), selected_groups AS (
      SELECT c.* FROM complete_groups c
      WHERE 1=(SELECT COUNT(*) FROM complete_groups competing WHERE competing.event_id=c.event_id
        AND competing.round_number=c.round_number AND competing.calculated_at>=c.calculated_at)
    )`;
  const roundScores = db.prepare(`${roundScoreGroups} SELECT e.score_result_id,e.participant_id,e.round_number,e.score_total_microunits,e.calculated_at,e.event_configuration_id,e.structured_result_json
      FROM eligible e JOIN selected_groups g ON g.event_id=e.event_id AND g.round_number=e.round_number
        AND g.calculation_version=e.calculation_version AND g.inputs_sha256=e.inputs_sha256 AND g.calculated_at=e.calculated_at
      ORDER BY e.participant_id,e.round_number`);
  function verifiedRoundScores(eventId) {
    const candidates=roundScores.all(eventId);
    const rounds=new Map(),rejected=[];
    for(const row of candidates) {
      if(!rounds.has(row.round_number))rounds.set(row.round_number,[]);
      rounds.get(row.round_number).push(row);
    }
    const accepted=[];
    for(const [roundNumber,rows] of rounds) {
      const authority=readClosedRoundOpeningAuthority({db,eventId,roundNumber});
      const ids=authority.participants.map(p=>p.participant_id).sort();
      const receipt=commonRoundEvidence(rows);
      if(authority.blockers.length||JSON.stringify(ids)!==JSON.stringify(rows.map(r=>r.participant_id).sort())||
         !matchesRoundOpeningInputs(authority,receipt)||
         !matchesCurrentRoundEvidence(eventGames?.getRoundEvidenceForReceipt({eventId,roundNumber}),receipt)) {
        rejected.push(roundNumber);continue;
      }
      accepted.push(...rows.map(({structured_result_json,...publicRow})=>publicRow));
    }
    return {accepted,rejected};
  }
  const pendingRoundRevisions = db.prepare(`${roundScoreGroups}
    SELECT DISTINCT sr.round_number FROM score_results sr
    WHERE sr.event_id=(SELECT event_id FROM event_scope) AND sr.round_number IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM selected_groups g WHERE g.event_id=sr.event_id AND g.round_number=sr.round_number)
      AND NOT EXISTS (SELECT 1 FROM current_tournament_decisions d WHERE d.event_id=sr.event_id AND d.kind='drop_round' AND d.subject=CAST(sr.round_number AS TEXT))
      AND (NOT EXISTS (SELECT 1 FROM event_games g WHERE g.event_id=sr.event_id AND g.round_number=sr.round_number)
        OR EXISTS (SELECT 1 FROM event_games g WHERE g.event_id=sr.event_id AND g.round_number=sr.round_number AND g.status!='void'))
    ORDER BY sr.round_number`);
  const schedule = db.prepare("SELECT title,description,starts_at,ends_at,event_timezone,status FROM event_schedule_items WHERE event_id=? AND visibility='public' ORDER BY starts_at,display_order,schedule_item_id LIMIT 100");
  // Approved game planning is the schedule when no separately curated schedule
  // exists. An explicit private schedule must never trigger a public fallback.
  const plannedSchedule = db.prepare(`SELECT g.round_number,g.score_kind,g.primary_metric,g.scoring_night_key,'Round '||g.round_number||' · Game '||g.game_number AS title,
    NULL AS description,g.starts_at,g.ends_at,e.timezone AS event_timezone,
    CASE g.status WHEN 'planned' THEN 'scheduled' WHEN 'open' THEN 'active'
      WHEN 'closed' THEN 'completed' WHEN 'void' THEN 'cancelled' END AS status
    FROM event_games g JOIN events e ON e.event_id=g.event_id
    WHERE g.event_id=? AND g.event_configuration_id=(SELECT event_configuration_id
      FROM event_configuration_versions WHERE event_id=g.event_id ORDER BY configuration_version DESC LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM event_schedule_items explicit WHERE explicit.event_id=g.event_id)
    ORDER BY g.starts_at,g.round_number,g.game_number LIMIT 100`);
  const publicAwards = db.prepare(`SELECT d.award_name AS award_name,d.public_description AS public_description,d.award_scope AS award_scope,
      d.tournament_phase AS tournament_phase,d.scoring_night_key AS scoring_night_key,
      CASE WHEN f.public_status_approved=1 THEN f.fulfillment_state ELSE NULL END AS public_status
    FROM event_side_award_definition_versions d
    JOIN (SELECT award_id,MAX(definition_version) AS definition_version FROM event_side_award_definition_versions WHERE event_id=? GROUP BY award_id) latest
      ON latest.award_id=d.award_id AND latest.definition_version=d.definition_version
    LEFT JOIN event_side_award_fulfillment_versions f ON f.award_id=d.award_id AND f.fulfillment_version=(
      SELECT MAX(f2.fulfillment_version) FROM event_side_award_fulfillment_versions f2 WHERE f2.award_id=d.award_id AND f2.definition_version=d.definition_version)
    WHERE d.event_id=? AND d.public_display_approved=1 AND d.public_description IS NOT NULL
    ORDER BY d.created_at,d.award_id`);
  const dataAsOf = db.prepare(
    `SELECT MAX(changed_at) AS data_as_of FROM (
       SELECT updated_at AS changed_at FROM events WHERE event_id=?
       UNION ALL SELECT p.updated_at FROM participants p JOIN event_participants ep ON ep.participant_id=p.participant_id WHERE ep.event_id=?
       UNION ALL SELECT received_at FROM submissions WHERE event_id=?
       UNION ALL SELECT sr.calculated_at FROM score_results sr WHERE sr.event_id=?
       UNION ALL SELECT rr.selected_at FROM reconciled_records rr JOIN submissions s ON s.submission_id=rr.submission_id WHERE s.event_id=?
       UNION ALL SELECT updated_at FROM event_schedule_items WHERE event_id=?
       UNION ALL SELECT COALESCE(closed_at,created_at) FROM event_games WHERE event_id=?
       UNION ALL SELECT a.occurred_at FROM admin_audit_events a JOIN event_games g ON g.game_id=a.target_id
         WHERE a.target_type='event_game' AND g.event_id=?
       UNION ALL SELECT d.created_at FROM event_side_award_definition_versions d WHERE d.event_id=?
         AND d.definition_version=(SELECT MAX(current.definition_version) FROM event_side_award_definition_versions current WHERE current.award_id=d.award_id)
         AND EXISTS (SELECT 1 FROM event_side_award_definition_versions approved WHERE approved.award_id=d.award_id AND approved.public_display_approved=1)
       UNION ALL SELECT f.created_at FROM event_side_award_fulfillment_versions f WHERE f.event_id=?
         AND f.fulfillment_version=(SELECT MAX(current.fulfillment_version) FROM event_side_award_fulfillment_versions current WHERE current.award_id=f.award_id)
         AND EXISTS (SELECT 1 FROM event_side_award_definition_versions d WHERE d.award_id=f.award_id AND d.definition_version=f.definition_version AND d.public_display_approved=1)
         AND EXISTS (SELECT 1 FROM event_side_award_fulfillment_versions approved WHERE approved.award_id=f.award_id AND approved.definition_version=f.definition_version AND approved.public_status_approved=1)
     )`);

  return Object.freeze({
    getParticipantRoundScore({ eventId, participantId, submissionId }) {
      return this.withReadSnapshot(() => {
        const game = db.prepare(`SELECT g.round_number FROM submissions s
          JOIN submission_game_assignments a ON a.submission_id=s.submission_id
          JOIN event_games g ON g.game_id=a.game_id AND g.event_id=s.event_id
          WHERE s.event_id=? AND s.participant_id=? AND s.submission_id=?
          AND s.status='completed' AND g.status='closed'`).get(eventId, participantId, submissionId);
        if (!game) return null;
        // Use the same verified revisions, overrides and exclusions as standings.
        const rows = this.getPublicProjectionRows({ eventId });
        if (rows.pendingRoundRevisions.includes(game.round_number)) return { status: 'needs_review' };
        const row = rows.roundScores.find(r => r.participantKey === participantId && r.roundNumber === game.round_number);
        if (!row || !Number.isSafeInteger(row.scoreMicrounits)) return null;
        return { status: 'current', roundNumber: game.round_number, totalMicrounits: row.scoreMicrounits,
          calculatedAt: row.calculatedAt };
      });
    },
    withReadSnapshot(read) {
      if (typeof read !== 'function') throw new Error('A synchronous publication read is required.');
      const run=()=>{
        const value=read();
        if(value && typeof value.then==='function') throw new Error('A synchronous publication read is required.');
        return value;
      };
      if(db.isTransaction) return run();
      db.exec('BEGIN');
      try { const value=run(); db.exec('COMMIT'); return value; }
      catch(error) { if(db.isTransaction) db.exec('ROLLBACK'); throw error; }
    },
    getEventByCode({ eventCode } = {}) { return eventByCode.get(validEventCode(eventCode)) || null; },
    getEventById({ eventId } = {}) { return eventById.get(validEventId(eventId)) || null; },
    getFeedTarget({ eventId } = {}) { return feedTarget.get(validEventId(eventId)) || null; },
    getPublicationDestination({ eventId, destination, publicationId } = {}) {
      const id = validEventId(eventId);
      if (destination === 'feed') return db.prepare('SELECT endpoint,source_version,enabled FROM participant_feed_targets WHERE event_id=?').get(id) || null;
      if (destination === 'discord') return db.prepare('SELECT channel_id,purpose,visibility,source_version,enabled FROM discord_publications WHERE event_id=? AND publication_id=?').get(id, publicationId) || null;
      throw new Error('Publication destination is invalid.');
    },
    getEnabledDiscordSourceVersion({ eventId } = {}) { return discordVersion.get(validEventId(eventId))?.source_version ?? null; },
    getPublicationRevisionHighWater({ eventId } = {}) { return publicationRevisionHighWater(db,validEventId(eventId)); },
    getJudgeScoreTargets(eventId) {
      const id=validEventId(eventId);
      const names=new Map(standings.all(id,id).map(r=>[r.participant_id,r.display_name]));
      return [...verifiedRoundScores(id).accepted,...battleScores.all(id)].filter(r=>names.has(r.participant_id))
        .map(r=>({id:r.score_result_id,name:names.get(r.participant_id),round:r.round_number,score:r.score_total_microunits}));
    },
    getPublicProjectionRows({ eventId, organizerPreview=false } = {}) {
      const id = validEventId(eventId);
      const configurationRow = latestConfiguration.get(id);
      if (!configurationRow || createHash('sha256').update(configurationRow.configuration_json, 'utf8').digest('hex') !== configurationRow.configuration_sha256) {
        throw new Error('A current, hash-valid participant view manifest is required for publication.');
      }
      let configuration;
      try { configuration = JSON.parse(configurationRow.configuration_json); }
      catch { throw new Error('The current participant view configuration is invalid.'); }
      const freshness = dataAsOf.get(id,id,id,id,id,id,id,id,id,id);
      const decisions=db.prepare('SELECT * FROM current_tournament_decisions WHERE event_id=? ORDER BY revision').all(id);
      const overrides=new Map(decisions.filter(d=>d.kind==='override').map(d=>[d.subject,d]));
      const drops=new Map(decisions.filter(d=>d.kind==='drop_round').map(d=>[Number(d.subject),d]));
      const excluded=new Set(decisions.filter(d=>d.kind==='disqualify').map(d=>d.subject));
      const notes=new Map();
      function note(person,message) {
        if (!notes.has(person)) notes.set(person,new Set());
        notes.get(person).add(message);
      }
      for (const d of decisions.filter(d=>d.kind==='tie_note')) note(d.subject,'Tie-break: '+d.public_note);
      function effective(scores) {
        return scores.filter(s=>{
          if(excluded.has(s.participant_id)) return false;
          const drop=drops.get(s.round_number);
          if(drop) note(s.participant_id,'Round '+s.round_number+' excluded'+(drop.public_note?' — '+drop.public_note:''));
          return !drop;
        }).map(s=>{
          const change=overrides.get(s.score_result_id);
          if(!change) return s;
          note(s.participant_id,'Judge-adjusted score'+(change.public_note?' — '+change.public_note:''));
          return {...s, score_total_microunits:change.score_microunits};
        });
      }
      const frozen = db.prepare('SELECT results_json FROM championship_archives WHERE event_id=?').get(id);
      if(eventById.get(id)?.status==='archived' && !frozen) {
        throw Object.assign(new Error('Archived tournament has no preserved championship receipt; historical reconciliation is required.'), {code:'archive_authority_missing',status:409});
      }
      const championship = frozen && JSON.parse(frozen.results_json);
      // A frozen championship remains historical authority after lawful evidence retention.
      const verified=championship?{accepted:[],rejected:[]}:verifiedRoundScores(id);
      const latestRounds=effective(verified.accepted);
      const latestBattles=effective(battleScores.all(id));
      const pilot=db.prepare('SELECT accepted_json FROM pilot_setup WHERE event_id=?').get(id);
      const fourNight=pilot?.accepted_json && JSON.parse(pilot.accepted_json).format==='four_night_beta';
      function scheduledTitle(row) {
        if(!row.round_number || !row.score_kind)return row.title;
        const measurement=gameMeasurements(row,configuration);
        if(measurement.custom) return (fourNight?'Night '+row.round_number:row.title)+' · '+measurement.label;
        return fourNight?'Night '+row.round_number+' · '+({damage:'Damage',kills:'Kills',race:'Race',grand:'Grand YOLO'}[row.score_kind]||row.score_kind):row.title;
      }
      const registrations=fourNight ? new Map(db.prepare('SELECT participant_id, joined_at, registration_sequence AS sequence FROM event_participants WHERE event_id=?').all(id).map(r=>[r.participant_id,r])) : null;
      const registrationOrder=(a,b)=>{
        if(!registrations)return 0;
        const left=registrations.get(a.participant_id), right=registrations.get(b.participant_id);
        return left && right ? left.joined_at.localeCompare(right.joined_at) || (left.sequence ?? 0)-(right.sequence ?? 0) : 0;
      };
      const mergedStandings=standings.all(id,id).map(row=>{
        const rounds=latestRounds.filter(score=>score.participant_id===row.participant_id);
        const extraBattles=rounds.reduce((count,score)=>count+Number(db.prepare("SELECT count(*) AS n FROM submission_game_assignments a JOIN submissions s ON s.submission_id=a.submission_id JOIN event_games g ON g.game_id=a.game_id WHERE s.event_id=? AND s.participant_id=? AND s.status='completed' AND g.round_number=? AND g.status!='void'").get(id,row.participant_id,score.round_number).n),0);
        const battles=latestBattles.filter(s=>s.participant_id===row.participant_id);
        return {...row,score_total_microunits:[...battles,...rounds].reduce((sum,s)=>sum+Number(s.score_total_microunits),0),battle_count:new Set(battles.map(s=>s.submission_id)).size+extraBattles};
      }).sort((a,b)=>b.score_total_microunits-a.score_total_microunits||registrationOrder(a,b)||a.display_name.localeCompare(b.display_name)||a.participant_id.localeCompare(b.participant_id));
      const identities = championship && db.prepare('SELECT display_name FROM participants WHERE participant_id=?');
      const rows=Object.freeze({
        pendingRoundRevisions: Object.freeze(championship?[]:[...new Set([...pendingRoundRevisions.all(id).map(row=>row.round_number),...verified.rejected.filter(round=>!drops.has(round))])].sort((a,b)=>a-b)),
        dataAsOf: freshness.data_as_of || null,
        fourNight,
        participantViewManifest: configuration.participantViewManifest || null,
        occurrences: Object.freeze(db.prepare('SELECT g.game_id,g.round_number,g.game_number,g.primary_metric,g.score_kind,p.statuses_json FROM event_games g LEFT JOIN event_game_evidence_policies p ON p.game_id=g.game_id WHERE g.event_id=? AND g.status IN (\'open\',\'closed\') ORDER BY g.round_number,g.game_number').all(id).map(row=>Object.freeze({gameId:row.game_id,roundNumber:row.round_number,gameNumber:row.game_number,logScoreMetric:['damage','kills'].includes(row.primary_metric||row.score_kind)?(row.primary_metric||row.score_kind):null,items:row.statuses_json?JSON.parse(row.statuses_json):null}))),
        standings: championship ? championship.standings.map(row => ({...row, displayName: identities.get(row.participantKey)?.display_name ?? 'Anonymous'})) : Object.freeze(mergedStandings.map((row) => Object.freeze({
          registrationTime: registrations?.get(row.participant_id)?.joined_at, registrationSequence: registrations?.get(row.participant_id)?.sequence, participantKey: row.participant_id, displayName: row.display_name, team: row.team_assignment,
          scoreTotalMicrounits: Number(row.score_total_microunits), battleCount: Number(row.battle_count),
          adjustmentNote: Array.from(notes.get(row.participant_id)||[]).join('; ').slice(0,600),
        }))),
        battleScores: championship?.battleScores ?? Object.freeze(latestBattles.map((row) => Object.freeze({
          participantKey: row.participant_id, roundNumber: row.round_number, scoreMicrounits: Number(row.score_total_microunits), calculatedAt: row.calculated_at,
        }))),
        roundScores: championship?.roundScores ?? Object.freeze(latestRounds.map(row => Object.freeze({ participantKey: row.participant_id, roundNumber: row.round_number, scoreMicrounits: Number(row.score_total_microunits), calculatedAt: row.calculated_at, configurationId: row.event_configuration_id }))),
        schedule: Object.freeze([...schedule.all(id), ...plannedSchedule.all(id)].map((row) => Object.freeze({
          title: scheduledTitle(row), description: row.description, startsAt: row.starts_at, endsAt: row.ends_at,
          timezone: row.event_timezone, status: row.status,
        }))),
        publicAwards: Object.freeze(publicAwards.all(id,id).map((row) => Object.freeze({ awardName:row.award_name,publicDescription:row.public_description,
          awardScope:row.award_scope,tournamentPhase:row.tournament_phase,scoringNightKey:row.scoring_night_key,publicStatus:row.public_status }))),
      });
      // Authorized live standings remain available while play continues.
      // Never expose the unapproved final revision or its component scores.
      if(!championship && !organizerPreview && usesReviewedFinals(db,id)){
        const final=finalRevision(db,id,rows);
        if(final.allPlayed && !final.approved) {
          const empty=Object.freeze([]);
          return Object.freeze({...rows,standings:empty,roundScores:empty,battleScores:empty,publicAwards:empty});
        }
      }
      return rows;
    },
  });
}


import { createHash } from 'node:crypto';

