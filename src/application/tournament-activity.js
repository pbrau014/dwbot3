import { tournamentDate } from '../context/tournament-clock.js';
import { eveningSchedule, finalRevision, revisionOf } from '../persistence/evening-results.js';
import { readGameMeasurements } from '../persistence/game-measurements.js';
import { readReplayDispute } from './replay-disputes.js';
import { pendingMeasurementPolicy,approveMeasurementPolicy } from '../persistence/measurement-policy.js';
import {readTeamOutcome,resolveTeamOutcome} from '../persistence/team-outcomes.js';
import { createRoundScoringReadinessService } from './round-scoring-readiness.js';
import {createRoundCalculationService} from './round-calculation.js';

function fail(code,status=409) { throw Object.assign(new Error(code),{code,status}); }
const unique=items=>[...new Set(items)];
const names={missing_participant_game:'Match the missing participant result',same_battle_conflict:'Resolve the competing values',
  required_screenshot_missing:'Collect the required screenshot',required_screenshot_pending_review:'Review the required screenshot',
  invalid_or_empty_roster:'Review the eligible roster',games_not_closed:'Finish the games still in play'};
function actionable(code) {return names[code] || 'Check '+code.replaceAll('_',' ');}
function connectionState(value) {
  return ['ready','connected','starting','reconnecting','retrying','pending','disabled','unavailable','failed','not_configured'].includes(value)
    ? value : 'unavailable';
}

export function createTournamentActivity({opened,now=tournamentDate,connections=()=>({}),readiness}={}) {
  const {db,repositories:repos}=opened;
  const check=readiness||createRoundScoringReadinessService({eventGamesRepository:repos.eventGames,
    eventConfigurationsRepository:repos.eventConfigurations,eventScoringCoefficientsRepository:repos.eventScoringCoefficients,
    eventsRepository:repos.events,scoreResultsRepository:repos.scoreResults});

  function snapshot(eventId,actor) {
    if(actor?.role!=='administrator')fail('not_authorized',403);
    const event=db.prepare('SELECT event_id AS id,name,status,timezone FROM events WHERE event_id=?').get(eventId);
    if(!event)fail('event_not_found',404);
    const at=now().toISOString(), games=eveningSchedule(db,eventId);
    const route=connections(eventId);
    const reader=route.readerEnabled?connectionState(route.reader):'disabled';
    const discord=route.discordEnabled?connectionState(route.discord):'disabled';
    const roster=db.prepare(`SELECT p.participant_id AS id,p.display_name AS name,m.team_assignment AS team,
      m.roster_assignment AS assignment,m.event_role AS role,m.first_eligible_round AS firstRound,
      m.withdrawn_from_round AS withdrawnFrom FROM event_participants m JOIN participants p USING(participant_id)
      WHERE m.event_id=? AND m.event_role IN ('captain','participant') ORDER BY m.team_assignment,p.display_name,p.participant_id`).all(eventId);
    const items=new Map();
    const add=(code,control,label,context={},waiting=false)=>{
      const game=games.find(g=>g.gameId===context.gameId);
      const player=roster.find(p=>p.id===context.participantId);
      const details={...context,...(game?{round:game.round,number:game.number,night:game.night}:{}),...(player?{name:player.name}:{})};
      const id=revisionOf([eventId,code,control,details]);
      if(event.status!=='archived')items.set(id,{id,code,control,label,waiting,...details});
    };
    const configured=Boolean(repos.eventConfigurations.getLatest({eventId}));
    if(!configured)add('configuration','setup','Confirm tournament settings and scoring rules');
    if(!games.length)add('no_schedule','schedule','Schedule the first match');
    if(!roster.length)add('roster','roster','Assign participants to the event');
    if(roster.some(p=>p.team))for(const p of roster)if(!p.team&&!p.withdrawnFrom)add('missing_team','roster','Assign a team',{participantId:p.id});
    if(['failed','unavailable','not_configured'].includes(reader))add('reader','reader','Check the Reader gateway and public connection');
    if(['failed','unavailable','not_configured'].includes(discord))add('discord','discord','Check the Discord connection and event channel');
    for(const g of games){
      if(['open','closed'].includes(g.status)&&event.status!=='archived'){
        const outcome=readTeamOutcome(db,eventId,g.gameId);
        if(outcome?.pending)add('reader_match_conflict','outcome','Resolve the teams’ reported results',outcome);
        try{
          const pending=pendingMeasurementPolicy(db,eventId,g.gameId);
          if(pending)add('measurement_policy','policy','Approve verified battle measurements in place of the original log',
            {gameId:g.gameId,revision:pending.revision});
        }catch{add('policy_unavailable','readiness','Verify the frozen evidence policy before scoring',{gameId:g.gameId});}
      }
      if(g.status==='planned'&&g.startsAt<=at)add('late_game','game','Open the scheduled game or correct the schedule',{gameId:g.gameId});
      if(g.status==='open'&&g.endsAt<=at)add('still_open','game','Check actual play before closing this game',{gameId:g.gameId});
    }
    const contests=new Set();
    const pending=db.prepare(`SELECT s.submission_id AS id,s.participant_id AS participantId,
      json_extract(s.event_metadata_json,'$.automatic_acceptance_assessment.reason_code') AS reason,
      coalesce(json_extract(s.event_metadata_json,'$.automatic_acceptance_assessment.conflict.gameId'),
        json_extract(s.event_metadata_json,'$.occurrence_game_id')) AS gameId FROM submissions s
      WHERE s.event_id=? AND s.status='review_required'
      AND EXISTS(SELECT 1 FROM replay_artifacts a WHERE a.submission_id=s.submission_id)
      OR (s.event_id=? AND s.status='review_required' AND json_extract(s.event_metadata_json,'$.automatic_acceptance_assessment.reason_code')='same_battle_conflict')
      ORDER BY s.received_at,s.submission_id`).all(eventId,eventId);
    for(const row of pending){
      const context={submissionId:row.id,participantId:row.participantId,gameId:row.gameId};
      if(row.reason!=='same_battle_conflict'){add('review_replay','evidence','Review replay and game assignment',context);continue;}
      let dispute;
      try {dispute=readReplayDispute(opened,row.id);}catch{ /* Inconsistent claims still need a visible blocker. */ }
      const originals=dispute?.claims.filter(c=>!c.competing)||[];
      for(const c of originals)contests.add(c.id);
      context.gameId ||=originals.find(c=>c.gameId)?.gameId||null;
      const values=dispute?.fields.map(field=>field+': '+dispute.claims.map(c=>{
        const item=c.values.find(v=>v.field===field);
        return c.source+' '+c.id+' = '+(item.value??'missing');
      }).join(' / ')).join(' · ');
      const waiting=originals.some(c=>c.values.some(v=>v.screenshot?.requested && ['missing','rejected'].includes(v.screenshot.state)));
      add('same_battle_conflict','evidence',values||'Check the conflicting game records',context,waiting);
    }
    for(const row of db.prepare(`SELECT p.related_submission_id AS submissionId,s.participant_id AS participantId,
      coalesce(l.game_id,a.game_id) AS gameId,p.screenshot_kind AS field FROM participant_screenshot_evidence p
      JOIN submissions s ON s.submission_id=p.submission_id LEFT JOIN evidence_occurrence_links l ON l.evidence_submission_id=s.submission_id
      LEFT JOIN submission_game_assignments a ON a.submission_id=p.related_submission_id
      WHERE s.event_id=? AND p.review_state='pending_review'`).all(eventId))
      add('screenshot','screenshots','Review '+row.field.replaceAll('_',' '),row);
    for(const c of db.prepare(`SELECT c.claim_id AS claimId,c.metric_code AS field,c.participant_id AS participantId,
      c.submission_id AS submissionId,coalesce(a.game_id,json_extract(s.event_metadata_json,'$.occurrence_game_id')) AS gameId
      FROM participant_manual_metric_claims c JOIN submissions s ON s.submission_id=c.submission_id
      LEFT JOIN participant_manual_metric_claim_reviews r ON r.claim_id=c.claim_id
      LEFT JOIN submission_game_assignments a ON a.submission_id=c.submission_id
      WHERE c.event_id=? AND r.claim_id IS NULL AND s.status NOT IN ('cancelled','failed')`).all(eventId))
      add('manual_claim','claims','Review '+c.field.replaceAll('_',' '),c);
    // A new draft has no approved manifest yet. Its setup actions must still
    // be visible, while publication and scoring stay unavailable.
    const rows=configured ? organizerProjection(eventId) : {pendingRoundRevisions:[],standings:[],roundScores:[],battleScores:[]};
    const final=finalRevision(db,eventId,rows,games);
    const finished=db.prepare(`SELECT json_extract(redacted_after_json,'$.revision') AS revision,occurred_at AS at
      FROM admin_audit_events WHERE action='evening.finish' AND target_type='event' AND target_id=?
      AND json_extract(redacted_after_json,'$.night')=? ORDER BY rowid DESC LIMIT 1`);
    const active=games.filter(g=>g.status!=='void');
    const nights=unique(active.map(g=>g.night)).map(night=>{
      const schedule=games.filter(g=>g.night===night).map(g=>({...g,scoreLabel:readGameMeasurements(db,g.gameId)?.label}));
      const matches=schedule.filter(g=>g.status!=='void');
      const played=matches.every(g=>g.status==='closed' && g.closedAt && g.closedAt<=at);
      const rounds=unique(matches.map(g=>g.round));
      const summaries=[];
      let ready=played && ['active','paused','closed'].includes(event.status);
      for(const round of rounds){
        const roundGames=matches.filter(g=>g.round===round);
        if(!roundGames.every(g=>g.status==='closed'))continue;
        const result=check.get({eventId,roundNumber:round,actor,insideTransaction:true});
        const current=result.authoritativeScoreAvailable && !rows.pendingRoundRevisions.includes(round);
        if(!current)ready=false;
        if(!current&&result.calculationReady)add('recalculate','calculate','Calculate and review the confirmed scores',{round,night});
        for(const b of result.calculationBlockers){
          if(b.code==='same_battle_conflict'&&contests.has(b.submissionId))continue;
          if(b.code==='reader_match_conflict' && [...items.values()].some(item=>item.control==='outcome' && item.gameId===b.gameId))continue;
          const context={night,round,gameId:b.gameId,participantId:b.participantId,submissionId:b.submissionId,field:b.fieldName||b.category};
          const control=b.code==='missing_participant_game'?'assignment':b.code==='required_screenshot_pending_review'?'screenshots':
            b.submissionId?'evidence':'readiness';
          if(control==='screenshots'&&[...items.values()].some(item=>item.control==='screenshots'&&item.submissionId===b.submissionId))continue;
          add(b.code,control,actionable(b.code),context,['required_screenshot_missing','missing_participant_game'].includes(b.code));
        }
        summaries.push({round,participants:result.participantCount,calculatedAt:result.scoreCalculatedAt,current});
      }
      if([...items.values()].some(item=>['same_battle_conflict','measurement_policy','policy_unavailable'].includes(item.code)&&(!item.night||item.night===night)))ready=false;
      const scores=rows.roundScores.filter(r=>rounds.includes(r.roundNumber));
      if(!scores.length)ready=false;
      const revision=revisionOf([eventId,night,schedule,summaries,scores]);
      const prior=finished.get(eventId,night);
      const closed=ready&&prior?.revision===revision;
      return {night,schedule,summaries,revision,finishedAt:closed?prior.at:null,canFinish:event.status!=='archived'&&ready&&!closed,
        live:matches.some(g=>g.status==='open'||(g.status==='planned'&&g.startsAt<=at)),played,closed};
    });
    const allClosed=nights.length>0 && nights.every(n=>n.closed);
    const publication=repos.publicationOutbox.getEventPublicationStatus({eventId});
    const enabledDiscord=publication.discord.filter(d=>d.enabled&&d.visibility==='public');
    const destinations={reader:Boolean(route.readerEnabled),discord:route.discordEnabled?enabledDiscord.map(d=>d.purpose):[],
      feed:Boolean(route.readerEnabled&&publication.feed?.enabled)};
    if (route.manualPublication && !route.readerEnabled && !route.discordEnabled) destinations.offline = true;
    const hasDestination=destinations.reader || destinations.discord.length>0 || destinations.offline === true;
    const canPublish=Boolean(event.status!=='archived'&&allClosed&&final.allPlayed&&!final.approved&&rows.standings.length&&
      !rows.pendingRoundRevisions.length&&hasDestination&&!publication.reconciliationHolds.length);
    if(allClosed&&!final.approved&&!hasDestination)add('offline_publication','publication','Choose a connection, then review synchronization before publishing');
    for (const hold of publication.reconciliationHolds) {
      add('pending_publication','publication','Check the existing Discord message for '+
        hold.purpose.replaceAll('_',' ')+' version '+hold.sourceVersion+' before retrying',
        {outboxId:hold.outboxId});
    }
    if(enabledDiscord.some(d=>d.status==='failed' && d.issue) && !publication.reconciliationHolds.length)
      add('failed_publication','publication','Check the failed Discord delivery and follow the recovery instructions');
    const decisions=db.prepare(`SELECT a.target_id AS submissionId,a.occurred_at AS at,
      json_extract(a.redacted_after_json,'$.originalId') AS originalId,json_extract(a.redacted_after_json,'$.changes') AS changes
      FROM admin_audit_events a JOIN submissions s ON s.submission_id=a.target_id WHERE s.event_id=?
      AND a.target_type='submission' AND a.action='replay.conflict.resolve' ORDER BY a.rowid DESC`).all(eventId)
      .map(row=>({...row,changes:JSON.parse(row.changes||'[]')}));
    const reviewRevision=revisionOf([final.revision,publication.previewToken,destinations,nights.map(n=>[n.revision,n.closed])]);
    const outcomeDecisions=db.prepare(`SELECT a.occurred_at AS at,g.round_number AS round,g.game_number AS game,
      json_extract(a.redacted_after_json,'$.outcome') AS result,json_extract(a.redacted_after_json,'$.team') AS team,
      json_extract(a.redacted_after_json,'$.reason') AS reason FROM admin_audit_events a
      JOIN event_games g ON g.game_id=a.target_id WHERE a.action='reader.match.outcome'
      AND a.target_type='event_game' AND g.event_id=? ORDER BY a.rowid DESC`).all(eventId);
    return {event,roster,reader,discord,at,items:[...items.values()],nights,decisions,outcomeDecisions,
      final:{revision:reviewRevision,canPublish,destinations,publishedAt:final.publishedAt,standings:rows.standings,
        pendingRounds:rows.pendingRoundRevisions,approved:final.approved}};
  }
  function organizerProjection(eventId) {
    return repos.publicTournamentProjection.getPublicProjectionRows({eventId,organizerPreview:true});
  }
  async function execute({eventId,actor,body}) {
    if(actor?.role!=='administrator')fail('not_authorized',403);
    const writing=body!==undefined;
    if(writing && (!body || body.confirmed!==true ||
       !(body.action==='resolve_outcome' && typeof body.gameId==='string' && typeof body.revision==='string' &&
           ((typeof body.reportId==='string' && Object.keys(body).sort().join(',')==='action,confirmed,gameId,reportId,revision') ||
            (typeof body.reason==='string' && Object.keys(body).sort().join(',')==='action,confirmed,gameId,outcome,reason,revision')) ||
         body.action==='approve_measurements' && typeof body.gameId==='string' && Object.keys(body).sort().join(',')==='action,confirmed,gameId,revision' ||
         body.action==='finish' && typeof body.night==='string' && Object.keys(body).sort().join(',')==='action,confirmed,night,revision' ||
         body.action==='publish' && Object.keys(body).sort().join(',')==='action,confirmed,revision')))fail('invalid_evening_action',400);
    return opened.writeQueue.run(()=>{
      db.exec(writing?'BEGIN IMMEDIATE':'BEGIN');
      try {
        const state=snapshot(eventId,actor);
        if(!writing){db.exec('COMMIT');return state;}
        if(state.event.status==='archived')fail('archive_read_only');
        const occurredAt=state.at;
        const audit={actor,occurredAt,targetType:'event',targetId:eventId};
        let delivery=null;
        if(body.action==='resolve_outcome'){
          resolveTeamOutcome({opened,eventId,actor,body,occurredAt});
          const game=db.prepare('SELECT round_number AS roundNumber FROM event_games WHERE event_id=? AND game_id=?')
            .get(eventId,body.gameId);
          const result=createRoundCalculationService({opened,now}).calculateLocked({eventId,roundNumber:game.roundNumber,actor});
          db.exec('COMMIT');
          return {saved:true,recalculated:result.stored,round:game.roundNumber};
        } else if(body.action==='approve_measurements'){
          approveMeasurementPolicy({opened,eventId,actor,gameId:body.gameId,revision:body.revision,occurredAt});
        } else if(body.action==='finish'){
          const night=state.nights.find(n=>n.night===body.night);
          if(!night?.canFinish || night.revision!==body.revision)fail('evening_changed');
          repos.adminAudit.insertInTransaction({...audit,action:'evening.finish',after:{night:night.night,revision:night.revision}});
        } else {
          if(!state.final.canPublish || state.final.revision!==body.revision)fail('publication_changed');
          const {destinations}=state.final;
          const current=finalRevision(db,eventId,organizerProjection(eventId));
          repos.adminAudit.insertInTransaction({...audit,action:'evening.publish',after:{revision:current.revision,destinations}});
          delivery=repos.publicationOutbox.queueEventRefresh({eventId,now:occurredAt,insideTransaction:true,
            includeFeed:destinations.feed,includeDiscord:destinations.discord.length>0,publicOnly:true});
        }
        db.exec('COMMIT');
        return {saved:true,delivery};
      } catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
    });
  }
  return {execute};
}
