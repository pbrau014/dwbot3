import {createHash} from 'node:crypto';

const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const fromFirstTeam = (team,first,result) => team === first || result === 'draw'
  ? result : result === 'win' ? 'loss' : 'win';

// Only a real pair of teams gives opposite perspectives a shared meaning.
// The scope never crosses event or scheduled-game boundaries, even for a reused arena number.
export function readTeamOutcome(db,eventId,gameId) {
  const rows=db.prepare(`SELECT r.report_id AS reportId,r.participant_id AS participantId,
    r.team_id AS team,r.arena_id AS arenaId,r.outcome,p.display_name AS name
    FROM reader_match_reports r JOIN participants p USING(participant_id)
    WHERE r.event_id=? AND r.game_id=? AND r.team_id IS NOT NULL ORDER BY r.team_id,r.report_id`).all(eventId,gameId);
  if (!rows.length) return null;
  const [first,second,...other] = [...new Set(rows.map(r=>r.team))];
  if (!first || other.length) return null;
  const claims=rows.map(r=>({...r,normalized:fromFirstTeam(r.team,first,r.outcome)}));
  const outcomes=[...new Set(claims.map(r=>r.normalized))];
  const revision=digest([eventId,gameId,claims.map(({name,...claim})=>claim)]);
  const item={gameId,revision,first,second:second??null,claims};
  if (outcomes.length===1) return {...item,outcome:outcomes[0],pending:false};
  const decision=db.prepare(`SELECT redacted_after_json AS details FROM admin_audit_events
    WHERE action='reader.match.outcome' AND target_type='event_game' AND target_id=?
      AND json_extract(redacted_after_json,'$.revision')=? ORDER BY occurred_at DESC LIMIT 1`).get(gameId,revision);
  const override=decision?JSON.parse(decision.details):null;
  if (override?.eventId===eventId && ['win','loss','draw'].includes(override.outcome))
    return {...item,outcome:override.outcome,pending:false,reviewed:true};
  return {...item,outcome:null,pending:true};
}

export function resolveTeamOutcome({opened,eventId,actor,body,occurredAt}) {
  const {db,repositories}=opened;
  const fail=()=>{throw Object.assign(new Error('The match result has changed.'),{code:'match_outcome_changed',status:409});};
  if (!db.isTransaction || actor?.role!=='administrator') fail();
  const current=readTeamOutcome(db,eventId,body.gameId);
  if (!current?.pending || current.revision!==body.revision) fail();
  const accepted=current.claims.find(c=>c.reportId===body.reportId);
  const outcome=accepted?.normalized??body.outcome;
  const reason=accepted?'Accepted the submitted result.':body.reason?.trim();
  if (!['win','loss','draw'].includes(outcome) || !reason || reason.length>500 ||
      (body.reportId!==undefined && !accepted)) fail();
  repositories.adminAudit.insertInTransaction({actor,occurredAt,action:'reader.match.outcome',
    targetType:'event_game',targetId:body.gameId,
    before:{outcomes:current.claims.map(({reportId,outcome,normalized})=>({reportId,outcome,normalized}))},
    after:{eventId,revision:current.revision,team:current.first,outcome,reportId:accepted?.reportId??null,reason}});
}

export function reportScoringEvidence({db,assignment,eventId,gameId,outcome}) {
  const row=db.prepare(`SELECT report_id,measurements_json,request_sha256,team_id,outcome,opening_sha256
    FROM reader_match_reports WHERE event_id=? AND game_id=? AND participant_id=? AND submission_id=?`)
    .get(eventId,gameId,assignment.participant_id,assignment.submission_id);
  if (!row) return;
  if (outcome?.pending) assignment.evidenceBlockers.push({code:'reader_match_conflict',submissionId:assignment.submission_id,gameId});
  const effective=outcome && row.team_id && outcome.outcome ? fromFirstTeam(row.team_id,outcome.first,outcome.outcome) : row.outcome;
  assignment.readerReport={reportId:row.report_id,requestSha256:row.request_sha256,
    values:JSON.parse(row.measurements_json),outcome:effective,openingSha256:row.opening_sha256};
}
