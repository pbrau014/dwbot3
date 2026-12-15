import {verifyPhysicalEvidence} from '../persistence/physical-evidence-integrity.js';
import {validateCorrectionValue} from '../domain/correction-value-contract.js';

export function createLogResultReviewService({opened,authorizeLocalAdministrator=async()=>false,now=()=>new Date()}={}) {
 async function replaceAssignment({recordId,actor,reason,previousSubmissionId=null}) {
  const id = /^[A-Za-z0-9_-]{1,80}$/;
  if(actor?.role!=='administrator'||await authorizeLocalAdministrator(actor)!==true||
     !id.test(recordId||'')||(previousSubmissionId!==null&&!id.test(previousSubmissionId))||
     typeof reason!=='string'||!reason.trim()||reason.length>500) throw Error('Verified administrator and reason required. Provide a valid previous submission ID when replacing.');
  return opened.writeQueue.run(()=>{
   const db=opened.db;
   db.exec('BEGIN IMMEDIATE');
   try {
    const replacement=db.prepare(`SELECT s.submission_id,s.participant_id,l.game_id
      FROM reconciled_records r JOIN submissions s USING(submission_id)
      JOIN evidence_occurrence_links l ON l.evidence_submission_id=s.submission_id
      JOIN event_games g ON g.game_id=l.game_id AND g.event_id=s.event_id
      JOIN events e ON e.event_id=s.event_id
      WHERE r.record_id=? AND r.reconciliation_method='log-only-human-review'
      AND r.status IN ('complete','corrected') AND s.status='completed'
      AND g.status IN ('open','closed') AND e.status IN ('active','paused')
      AND r.record_id=(SELECT record_id FROM reconciled_records WHERE submission_id=s.submission_id ORDER BY selected_at DESC,record_id DESC LIMIT 1)`).get(recordId);
    if(!replacement||replacement.submission_id===previousSubmissionId) throw Error('Select a different approved log linked to an available game.');
    const prior=db.prepare(`SELECT a.* FROM submission_game_assignments a
      JOIN submissions s USING(submission_id)
      WHERE a.game_id=? AND s.participant_id=?`).get(replacement.game_id,replacement.participant_id);
    if((prior?.submission_id ?? null)!==previousSubmissionId) throw Error('The current scoring assignment changed. Enter its submission ID to replace it.');
    const at=now().toISOString();
    if(prior) db.prepare('DELETE FROM submission_game_assignments WHERE submission_id=?').run(previousSubmissionId);
    db.prepare(`INSERT INTO submission_game_assignments
      (submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference)
      VALUES (?,?,'administrator_assignment',?,?,?)`).run(replacement.submission_id,replacement.game_id,actor.identity,at,reason.trim());
    opened.repositories.adminAudit.insertInTransaction({actor,action:prior?'event.game.replace_submission':'event.game.assign_submission',targetType:'submission',
      targetId:replacement.submission_id,occurredAt:at,before:prior??null,
      after:{gameId:replacement.game_id,submissionId:replacement.submission_id,reason:reason.trim()}});
    db.exec('COMMIT');
    return {submissionId:replacement.submission_id,gameId:replacement.game_id};
   } catch(error){db.exec('ROLLBACK');throw error;}
  });
 }
 return Object.freeze({replaceAssignment,async approve({recordId,actor,reason}={}) {
  if(actor?.role!=='administrator'||await authorizeLocalAdministrator(actor)!==true||!/^[A-Za-z0-9_-]{1,80}$/.test(recordId||'')||typeof reason!=='string'||!reason.trim()||reason.length>500)throw Error('Verified local administrator and review reason required.');
  return opened.writeQueue.run(()=>{
   opened.db.exec('BEGIN IMMEDIATE');
   try{
    const target=opened.db.prepare('SELECT r.*,s.status AS submission_status,s.event_id FROM reconciled_records r JOIN submissions s ON s.submission_id=r.submission_id WHERE r.record_id=?').get(recordId);
    if(!target||target.reconciliation_method!=='log-only-human-review')throw Error('A log-only review record is required.');
    const evidenceRows=opened.db.prepare("SELECT * FROM evidence_records WHERE submission_id=? AND evidence_type='participant_python_log' AND deletion_state='present' LIMIT 2").all(target.submission_id);
    const evidence=evidenceRows[0];
    if(evidenceRows.length!==1||!/^participant-logs\/[a-f0-9]{2}\/[a-f0-9-]+\.log$/.test(evidence.storage_key))throw Error('Retained original log is required.');
    if(!verifyPhysicalEvidence({artifactsPath:opened.artifactsPath,storageKey:evidence.storage_key,sha256:evidence.content_sha256,byteLength:evidence.byte_length,deletionState:evidence.deletion_state,maxBytes:16*1024*1024}))throw Error('Original log integrity does not match.');
   const latest=opened.db.prepare('SELECT record_id FROM reconciled_records WHERE submission_id=? ORDER BY selected_at DESC,record_id DESC LIMIT 1').get(target.submission_id);
   if(latest?.record_id!==recordId)throw Error('Reload the latest review record.');
   const active=opened.repositories.eventConfigurations.getLatest({eventId:target.event_id});
   const required=active?.configuration?.rulePackage?.scoreFieldPolicy?.requiredCoreFields;
   if(!Array.isArray(required)||!required.length)throw Error('Current required field policy is unavailable.');
   const fields=opened.db.prepare('SELECT * FROM reconciled_fields WHERE record_id=?').all(recordId);
   for(const name of required){const field=fields.find(f=>f.field_name===name);if(!field||!['populated','human_reviewed'].includes(field.review_state)||field.selected_value_json===null)throw Error('Required field still needs review: '+name);validateCorrectionValue(name,JSON.parse(field.selected_value_json));}
   if(fields.some(f=>['conflicting','invalid'].includes(f.review_state)))throw Error('Resolve conflicting or invalid fields first.');
   const current=opened.db.prepare('SELECT status FROM submissions WHERE submission_id=?').get(target.submission_id);
   if(current?.status==='completed'){opened.db.exec('COMMIT');return {recordId,submissionId:target.submission_id,reused:true};}
   if(current?.status!=='review_required')throw Error('Submission is not awaiting review.');
   const at=now().toISOString();
    opened.db.prepare("UPDATE reconciled_records SET status='complete',selected_at=? WHERE record_id=?").run(at,recordId);
    opened.repositories.submissions.updateStatus({submissionId:target.submission_id,expectedStatus:'review_required',nextStatus:'completed'});
    opened.repositories.adminAudit.insertInTransaction({actor,action:'log_result.approved',targetType:'submission',targetId:target.submission_id,occurredAt:at,after:{recordId,reason:reason.trim(),evidenceId:evidence.evidence_id,eventConfigurationId:active.event_configuration_id}});
    opened.db.exec('COMMIT');
    return {recordId,submissionId:target.submission_id,reused:false,approvedAt:at};
   }catch(error){opened.db.exec('ROLLBACK');throw error;}
  });
 }});
}
