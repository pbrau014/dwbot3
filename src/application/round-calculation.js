import { createRoundScoringPreviewService } from './round-scoring-preview.js';
import { applyReplayDecision } from './replay-disputes.js';
export function createRoundCalculationService({opened,now=()=>new Date()}={}) {
 if(!opened?.writeQueue || !opened.repositories?.scoreResults || typeof opened.db?.exec!=='function') throw new Error('Round calculation persistence is required.');
 const preview=createRoundScoringPreviewService({eventGamesRepository:opened.repositories.eventGames,eventConfigurationsRepository:opened.repositories.eventConfigurations,eventScoringCoefficientsRepository:opened.repositories.eventScoringCoefficients});
 async function calculate({eventId,roundNumber,actor}={}) {
  if(actor?.role!=='administrator') throw new Error('Round score calculation requires an administrator.');
  return opened.writeQueue.run(()=>{
   const db=opened.db;
   db.exec('BEGIN IMMEDIATE');
   try {
    const result=calculateLocked({eventId,roundNumber,actor});
    db.exec(result.stored?'COMMIT':'ROLLBACK');
    return result;
   } catch(error) { if(db.isTransaction) db.exec('ROLLBACK'); throw error; }
  });
 }
 function calculateLocked({eventId,roundNumber,actor}) {
    if(!opened.db.isTransaction||actor?.role!=='administrator') throw new Error('An administrator calculation transaction is required.');
    const prepared=preview.previewConfirmed({eventId,roundNumber,actor,insideTransaction:true});
    if(!prepared.ready) { return Object.freeze({stored:false,blockers:prepared.blockers}); }
   const event=opened.repositories.events.getEventDetails({eventId})?.event;
   const calculatedAt=now().toISOString();
   const selectedTimes=(prepared.inputEvidence?.players||[]).flatMap(player=>player.games||[])
    .map(game=>game.selectedAt).filter(value=>typeof value==='string'&&!Number.isNaN(Date.parse(value)));
   if(selectedTimes.some(value=>value>calculatedAt)) { return Object.freeze({stored:false,blockers:Object.freeze([{code:'calculation_precedes_latest_selected_record'}])}); }
   const stored=opened.repositories.scoreResults.saveRoundCalculation({eventId,roundNumber,configurationId:prepared.configurationId,ruleSetId:event?.scoringRuleSetId,calculation:prepared.calculation,inputEvidence:prepared.inputEvidence,calculatedAt,actor,insideTransaction:true});
   return Object.freeze({stored:true,eventId,roundNumber,calculation:prepared.calculation,results:stored.results});
 }
 // Only the organizer may trigger an authoritative refresh. A correction may
 // have committed even when the round is not ready, so allow an explicit retry.
 async function refreshReviewed({submissionId,recordId,actor,originalId,reviewedIds,decision}={}) {
  if(actor?.role!=='administrator') throw new Error('Administrator required.');
  const db=opened.db;
  return opened.writeQueue.run(()=>{
   db.exec('BEGIN IMMEDIATE');
   try {
    if(recordId) submissionId=db.prepare('SELECT submission_id FROM reconciled_records WHERE record_id=?').get(recordId)?.submission_id;
    if(!submissionId) throw new Error('Missing submission.');
    if(decision !== undefined && (!originalId || recordId)) throw new Error('Conflict target required.');
    if(originalId){
     const row=db.prepare(`SELECT s.status,s.event_metadata_json FROM submissions s JOIN submissions prior
       ON prior.event_id=s.event_id AND prior.participant_id=s.participant_id
       JOIN events e ON e.event_id=s.event_id AND e.status<>'archived'
       WHERE s.submission_id=? AND prior.submission_id=? AND prior.status='completed'
       AND NOT EXISTS(SELECT 1 FROM submission_game_assignments WHERE submission_id=s.submission_id)`).get(submissionId,originalId);
     const metadata=JSON.parse(row?.event_metadata_json||'{}');
     const assessment=metadata.automatic_acceptance_assessment;
     const ids=assessment?.conflict?.submissionIds;
     if(assessment?.reason_code!=='same_battle_conflict'||!Array.isArray(ids)||!ids.includes(originalId)||
        ids.length!==new Set(ids).size||ids.includes(submissionId)||
        (ids.length>1 && (!Array.isArray(reviewedIds)||reviewedIds.length!==ids.length||
          ids.some((id,index)=>id!==reviewedIds[index]))))
      throw new Error('Conflict changed.');
     if(assessment.conflict.replayRunId && !decision) throw new Error('Review current conflict values first.');
     if(row.status==='review_required'){
      const occurredAt=now().toISOString();
      const changes=decision===undefined ? [] : applyReplayDecision({opened,submissionId,originalId,actor,decision,occurredAt});
      const retiredIds=ids.filter(id=>id!==originalId);
      // Never displace a game assignment or retire previously scored evidence.
      for(const id of retiredIds){
       const retired=db.prepare(`UPDATE submissions SET status='cancelled',event_metadata_json=json_set(event_metadata_json,
         '$.duplicate_of_submission_id',?,'$.conflict_resolution','superseded_original')
         WHERE submission_id=? AND status='completed'
          AND (event_id,participant_id)=(SELECT event_id,participant_id FROM submissions WHERE submission_id=?)
          AND NOT EXISTS(SELECT 1 FROM submission_game_assignments WHERE submission_id=?)
          AND NOT EXISTS(SELECT 1 FROM score_results WHERE submission_id=?)
          AND NOT EXISTS(SELECT 1 FROM score_results sr,
            json_each(sr.structured_result_json,'$.inputEvidence.players') player,
            json_each(player.value,'$.games') game
            WHERE sr.event_id=submissions.event_id AND sr.round_number IS NOT NULL
              AND json_extract(game.value,'$.submissionId')=?)`).run(originalId,id,submissionId,id,id,id);
       if(retired.changes!==1)throw new Error('Review the other assigned or scored originals first.');
      }
      db.prepare(`UPDATE submissions SET status='cancelled',event_metadata_json=json_set(event_metadata_json,
       '$.duplicate_of_submission_id',?,'$.conflict_resolution','retain_original') WHERE submission_id=?`).run(originalId,submissionId);
      opened.repositories.adminAudit.insertInTransaction({actor,action:'replay.conflict.resolve',targetType:'submission',targetId:submissionId,occurredAt,after:{originalId,retiredIds,decision:'retain_original',...(changes.length?{changes}:{})}});
     } else if(decision!==undefined||row.status!=='cancelled'||metadata.conflict_resolution!=='retain_original'||metadata.duplicate_of_submission_id!==originalId)
      throw new Error('Conflict no longer pending.');
     submissionId=originalId;
    }
    const scope=db.prepare(`SELECT s.event_id AS eventId,g.round_number AS roundNumber FROM submissions s
     JOIN submission_game_assignments a ON a.submission_id=s.submission_id
     JOIN event_games g ON g.game_id=a.game_id AND g.event_id=s.event_id
     WHERE s.submission_id=? AND s.status='completed'`).get(submissionId);
    const result=scope ? calculateLocked({...scope,actor}) : null;
    const status=!scope?'unassigned':!result.stored?'blocked':
      result.results.every(item=>item.reused)?'current':'recalculated';
    db.exec('COMMIT');
    return {status};
   } catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
  });
 }
 return Object.freeze({calculate,refreshReviewed,calculateLocked});
}
