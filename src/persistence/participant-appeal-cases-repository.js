import { randomUUID } from 'node:crypto';

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const STATUS = new Set(['received','under_review','upheld','denied','withdrawn','invalid']);
const FINAL = new Set(['upheld','denied','withdrawn','invalid']);
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function text(value, max, label) { if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error(label + ' is invalid.'); return value.trim(); }
function time(value, label, nullable = false) {
  if (nullable && value == null) return null;
  if (typeof value !== 'string' || !UTC.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(label + ' must be normalized UTC.');
  return value;
}
function map(row) {
  if (!row) return null;
  let deadlineGraceOutageIds;
  try { deadlineGraceOutageIds = JSON.parse(row.deadline_grace_outage_ids_json ?? '[]'); }
  catch { throw new Error('Saved appeal deadline-grace evidence is invalid.'); }
  if (!Array.isArray(deadlineGraceOutageIds) || deadlineGraceOutageIds.some((id) => typeof id !== 'string' || !/^dgo_[a-f0-9]{32}$/.test(id))) {
    throw new Error('Saved appeal deadline-grace evidence is invalid.');
  }
  const deadlineGraceMs=row.deadline_grace_ms??0;
  if(!Number.isSafeInteger(deadlineGraceMs)||deadlineGraceMs<0||deadlineGraceMs>180*24*60*60*1000||new Set(deadlineGraceOutageIds).size!==deadlineGraceOutageIds.length||
     (deadlineGraceMs===0)!==(deadlineGraceOutageIds.length===0))throw new Error('Saved appeal deadline-grace evidence is invalid.');
  return Object.freeze({ appealId:row.appeal_id,eventId:row.event_id,participantId:row.participant_id,submissionId:row.submission_id,
  reference:row.reference,details:row.details,status:row.status,resultPostedAt:row.result_posted_at,deadlineAt:row.deadline_at,
  originalDeadlineAt:row.original_deadline_at ?? row.deadline_at, deadlineGraceMs,
  deadlineGraceOutageIds:Object.freeze(deadlineGraceOutageIds), receivedAt:row.received_at,
  adjudicator:row.adjudicator,decisionReason:row.decision_reason,decidedAt:row.decided_at,impartialityConfirmed:Boolean(row.impartiality_confirmed),
  notificationStatus:row.notification_status,discordMessageId:row.discord_message_id||null });
}

export function createParticipantAppealCasesRepository({ db } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') throw new Error('An open appeal-case database is required.');
  const byKey = db.prepare(`SELECT a.*,g.original_deadline_at,g.deadline_grace_ms,g.outage_ids_json AS deadline_grace_outage_ids_json
    FROM participant_appeal_cases a LEFT JOIN participant_appeal_deadline_grace g ON g.appeal_id=a.appeal_id
    WHERE a.event_id=? AND a.participant_id=? AND a.idempotency_key=?`);
  const byId = db.prepare(`SELECT a.*,g.original_deadline_at,g.deadline_grace_ms,g.outage_ids_json AS deadline_grace_outage_ids_json
    FROM participant_appeal_cases a LEFT JOIN participant_appeal_deadline_grace g ON g.appeal_id=a.appeal_id WHERE a.appeal_id=?`);
  const insert = db.prepare(`INSERT INTO participant_appeal_cases(appeal_id,event_id,participant_id,submission_id,reference,details,request_hash,idempotency_key,result_posted_at,deadline_at,received_at,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,'received',?,?)`);
  const history = db.prepare('INSERT INTO participant_appeal_case_history(history_id,appeal_id,previous_status,next_status,actor_type,actor_reference,reason,created_at) VALUES(?,?,?,?,?,?,?,?)');
  const insertDeadlineGrace = db.prepare('INSERT INTO participant_appeal_deadline_grace(appeal_id,original_deadline_at,deadline_grace_ms,outage_ids_json) VALUES(?,?,?,?)');
  function create(input={}) {
    const eventId=text(input.eventId,80,'Event ID'); const participantId=text(input.participantId,80,'Participant ID');
    if (!ID.test(eventId)||!ID.test(participantId)) throw new Error('Appeal scope is invalid.');
    const idempotencyKey=text(input.idempotencyKey,100,'Idempotency key'); if(idempotencyKey.length<16) throw new Error('Appeal idempotency key is invalid.');
    const requestHash=text(input.requestHash,64,'Request hash'); if(!/^[a-f0-9]{64}$/.test(requestHash)) throw new Error('Appeal request hash is invalid.');
    const posted=time(input.resultPostedAt,'Result publication time'); const received=time(input.receivedAt,'Appeal receipt time');
    if(Date.parse(received)<Date.parse(posted)) throw new Error('An appeal cannot be received before its result is published.');
    const deadline=time(input.deadlineAt,'Appeal deadline',true);
    if(deadline && Date.parse(received)>Date.parse(deadline)) throw new Error('The appeal window has expired.');
    const originalDeadline=time(input.originalDeadlineAt ?? deadline,'Original appeal deadline',true);
    const deadlineGraceMs=input.deadlineGraceMs ?? 0;
    const deadlineGraceOutageIds=input.deadlineGraceOutageIds ?? [];
    if(!Number.isSafeInteger(deadlineGraceMs)||deadlineGraceMs<0||deadlineGraceMs>180*24*60*60*1000||
       !Array.isArray(deadlineGraceOutageIds)||deadlineGraceOutageIds.length>1000||
       deadlineGraceOutageIds.some((id)=>typeof id!=='string'||!/^dgo_[a-f0-9]{32}$/.test(id))||new Set(deadlineGraceOutageIds).size!==deadlineGraceOutageIds.length||
       (deadlineGraceMs===0)!==(deadlineGraceOutageIds.length===0)||
       (originalDeadline===null)!==(deadline===null)||
       (deadlineGraceMs===0&&originalDeadline!==deadline)||
       (deadlineGraceMs>0&&Date.parse(deadline)-Date.parse(originalDeadline)!==deadlineGraceMs)||
       (originalDeadline&&deadline&&Date.parse(deadline)<Date.parse(originalDeadline))) throw new Error('Appeal deadline-grace evidence is invalid.');
    const submissionId=input.submissionId==null?null:text(input.submissionId,100,'Submission ID');
    const existing=byKey.get(eventId,participantId,idempotencyKey);
    if(existing) { if(existing.request_hash!==requestHash) throw new Error('Appeal idempotency conflict.'); return map(existing); }
    const appealId='apl_'+randomUUID().replaceAll('-',''); const reference=text(input.reference,100,'Appeal reference'); const details=text(input.details,1600,'Appeal details');
    db.exec('BEGIN IMMEDIATE');
    try { insert.run(appealId,eventId,participantId,submissionId,reference,details,requestHash,idempotencyKey,posted,deadline,received,received,received);
      if(deadlineGraceMs>0)insertDeadlineGrace.run(appealId,originalDeadline,deadlineGraceMs,JSON.stringify(deadlineGraceOutageIds));
      history.run('aph_'+randomUUID().replaceAll('-',''),appealId,null,'received','participant',participantId,'Appeal submitted',received);
      db.exec('COMMIT'); return map(byId.get(appealId));
    } catch(error) { db.exec('ROLLBACK'); throw error; }
  }
  function transition({appealId,nextStatus,actorType,actorReference,reason,at,impartialityConfirmed=false}={}) {
    const id=text(appealId,36,'Appeal ID'); if(!/^apl_[A-Fa-f0-9]{32}$/.test(id)) throw new Error('Appeal ID is invalid.');
    if(!STATUS.has(nextStatus)||!['administrator','system','participant'].includes(actorType)) throw new Error('Appeal transition is invalid.');
    const actor=text(actorReference,100,'Appeal actor'); const why=text(reason,800,'Appeal decision reason'); const when=time(at,'Appeal transition time');
    db.exec('BEGIN IMMEDIATE');
    try { const before=byId.get(id); if(!before) throw new Error('Appeal case was not found.');
      const participantWithdrawal=nextStatus==='withdrawn'&&actorType==='participant'&&before.participant_id===actor;
      const adminDecision=actorType==='administrator'&&['under_review','upheld','denied','invalid'].includes(nextStatus);
      if(FINAL.has(before.status)||!['received','under_review'].includes(before.status)||(!participantWithdrawal&&!adminDecision)) throw new Error('Appeal case cannot make that transition.');
      if(FINAL.has(nextStatus)&&actorType==='administrator'&&impartialityConfirmed!==true) throw new Error('An independent appeal reviewer must confirm impartiality before deciding the case.');
      const adjudicator=FINAL.has(nextStatus)?actor:null, decisionReason=FINAL.has(nextStatus)?why:null, decidedAt=FINAL.has(nextStatus)?when:null;
      db.prepare('UPDATE participant_appeal_cases SET status=?,adjudicator=?,decision_reason=?,decided_at=?,updated_at=?,impartiality_confirmed=? WHERE appeal_id=? AND status=?')
        .run(nextStatus,adjudicator,decisionReason,decidedAt,when,FINAL.has(nextStatus)&&actorType==='administrator'?1:0,id,before.status);
      history.run('aph_'+randomUUID().replaceAll('-',''),id,before.status,nextStatus,actorType,actor,why,when);
      db.exec('COMMIT'); return map(byId.get(id));
    } catch(error) { db.exec('ROLLBACK'); throw error; }
  }
  function listForEvent({eventId,status,limit=100,after=null}={}) {
    const event=text(eventId,80,'Event ID'); if(!ID.test(event)||!Number.isSafeInteger(limit)||limit<1||limit>500) throw new Error('Appeal list scope is invalid.');
    if(status!==undefined&&!STATUS.has(status)) throw new Error('Appeal status is invalid.');
    const cursor=after===null?null:byId.get(text(after,36,'Appeal cursor'));
    if(after!==null&&cursor?.event_id!==event)throw new Error('Appeal cursor is invalid.');
    const rows=db.prepare(`SELECT a.*,g.original_deadline_at,g.deadline_grace_ms,g.outage_ids_json AS deadline_grace_outage_ids_json
      FROM participant_appeal_cases a LEFT JOIN participant_appeal_deadline_grace g ON g.appeal_id=a.appeal_id
      WHERE a.event_id=? AND (? IS NULL OR a.status=?) AND (? IS NULL OR (a.received_at,a.appeal_id)>(?,?))
      ORDER BY a.received_at,a.appeal_id LIMIT ?`).all(event,status??null,status??null,after,cursor?.received_at??null,cursor?.appeal_id??null,limit+1);
    return Object.freeze({items:Object.freeze(rows.slice(0,limit).map(map)),hasMore:rows.length>limit});
  }
  function listImplementationOptions({appealId,at=new Date().toISOString()}={}) {
    const id=text(appealId,36,'Appeal ID'),when=time(at,'Options time');
    const appeal=byId.get(id);
    if(!appeal||appeal.status!=='upheld'||!appeal.submission_id)return Object.freeze([]);
    const rows=db.prepare(`SELECT c.correction_id,c.field_name,c.corrected_at,s.score_result_id,s.calculated_at
      FROM human_corrections c JOIN reconciled_records r ON r.record_id=c.record_id JOIN score_results s ON s.record_id=r.record_id
      WHERE r.submission_id=? AND s.submission_id=r.submission_id AND s.event_id=? AND c.actor_role='administrator'
      AND c.corrected_at>=? AND s.calculated_at>=c.corrected_at AND s.calculated_at>=r.selected_at AND s.calculated_at<=?
      AND NOT EXISTS(SELECT 1 FROM reconciled_records newer WHERE newer.submission_id=r.submission_id AND newer.selected_at>s.calculated_at)
      AND NOT EXISTS(SELECT 1 FROM human_corrections newer WHERE newer.record_id=r.record_id AND newer.corrected_at>s.calculated_at)
      ORDER BY s.calculated_at DESC,s.score_result_id,c.corrected_at DESC,c.correction_id LIMIT 50`).all(appeal.submission_id,appeal.event_id,appeal.decided_at,when);
    return Object.freeze(rows.map(row=>Object.freeze({correctionId:row.correction_id,fieldName:row.field_name,correctedAt:row.corrected_at,scoreResultId:row.score_result_id,calculatedAt:row.calculated_at})));
  }
  function completeImplementation({appealId,actor,outcome,reason,correctionId=null,scoreResultId=null,at}={}) {
    if(actor?.role!=='administrator')throw new Error('Appeal implementation requires an administrator.');
    const actorReference=text(actor.identity,100,'Administrator identity');
    const id=text(appealId,36,'Appeal ID'),why=text(reason,400,'Implementation reason'),when=time(at,'Implementation time');
    if(!['non_score','corrected_score'].includes(outcome))throw new Error('Choose a supported appeal implementation outcome.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const appeal=byId.get(id);
      if(!appeal||appeal.status!=='upheld'||when<appeal.decided_at)throw new Error('Only an upheld appeal can have its implementation recorded after the ruling.');
      if(outcome==='corrected_score') {
        const correction=db.prepare('SELECT c.*,r.submission_id,r.selected_at FROM human_corrections c JOIN reconciled_records r ON r.record_id=c.record_id WHERE c.correction_id=?').get(text(correctionId,100,'Correction ID'));
        const score=db.prepare('SELECT * FROM score_results WHERE score_result_id=?').get(text(scoreResultId,100,'Score result ID'));
        if(!appeal.submission_id||!correction||!score||correction.submission_id!==appeal.submission_id||score.submission_id!==appeal.submission_id||
           score.event_id!==appeal.event_id||score.record_id!==correction.record_id||correction.corrected_at<appeal.decided_at||score.calculated_at<correction.corrected_at||
           correction.actor_role!=='administrator'||score.calculated_at<correction.selected_at||score.calculated_at>when||
           db.prepare('SELECT 1 FROM reconciled_records WHERE submission_id=? AND selected_at>? LIMIT 1').get(appeal.submission_id,score.calculated_at)||
           db.prepare('SELECT 1 FROM human_corrections WHERE record_id=? AND corrected_at>? LIMIT 1').get(score.record_id,score.calculated_at))throw new Error('An upheld score appeal requires its own post-ruling correction and current recalculated score.');
      } else if(correctionId!==null||scoreResultId!==null)throw new Error('Non-score implementation cannot carry score references.');
      const evidence=JSON.stringify({kind:'appeal_implementation_v1',outcome,reason:why,correctionId,scoreResultId});
      history.run('aph_'+randomUUID().replaceAll('-',''),id,'upheld','upheld','administrator',actorReference,evidence,when);
      db.exec('COMMIT');return Object.freeze({appealId:id,outcome,completedAt:when});
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  function listForParticipant({eventId,participantId,limit=10}={}) {
    const event=text(eventId,80,'Event ID'),participant=text(participantId,80,'Participant ID');
    if(!ID.test(event)||!ID.test(participant)||!Number.isSafeInteger(limit)||limit<1||limit>50)throw new Error('Appeal participant list scope is invalid.');
    const rows=db.prepare('SELECT * FROM participant_appeal_cases WHERE event_id=? AND participant_id=? ORDER BY received_at DESC,appeal_id LIMIT ?').all(event,participant,limit+1);
    return Object.freeze({items:Object.freeze(rows.slice(0,limit).map(map)),hasMore:rows.length>limit});
  }
  function markNotificationDelivered({appealId,discordMessageId}={}) {
    const id=text(appealId,36,'Appeal ID'),messageId=text(discordMessageId,24,'Discord message ID');
    if(!/^apl_[A-Fa-f0-9]{32}$/.test(id)||!/^\d{17,24}$/.test(messageId))throw new Error('Appeal notification receipt is invalid.');
    const row=byId.get(id);if(!row)throw new Error('Appeal case was not found.');
    if(row.notification_status==='delivered'){
      if(row.discord_message_id!==messageId)throw new Error('Appeal notification receipt conflicts with the saved message.');
      return map(row);
    }
    db.prepare("UPDATE participant_appeal_cases SET notification_status='delivered',discord_message_id=? WHERE appeal_id=? AND notification_status='pending'").run(messageId,id);
    return map(byId.get(id));
  }
  function listHistory({appealId}={}) { const id=text(appealId,36,'Appeal ID'); if(!/^apl_[A-Fa-f0-9]{32}$/.test(id)) throw new Error('Appeal ID is invalid.');
    return Object.freeze(db.prepare('SELECT previous_status,next_status,actor_type,actor_reference,reason,created_at FROM participant_appeal_case_history WHERE appeal_id=? ORDER BY created_at,history_id').all(id).map(row=>Object.freeze({previousStatus:row.previous_status,nextStatus:row.next_status,actorType:row.actor_type,actorReference:row.actor_reference,reason:row.reason,createdAt:row.created_at}))); }
  return Object.freeze({create,findById({appealId}={}){const id=text(appealId,36,'Appeal ID');return /^apl_[A-Fa-f0-9]{32}$/.test(id)?map(byId.get(id)):null;},
    findByIdempotencyKey({eventId,participantId,idempotencyKey}={}) { const event=text(eventId,80,'Event ID'),participant=text(participantId,80,'Participant ID'),key=text(idempotencyKey,100,'Appeal idempotency key'); const row=byKey.get(event,participant,key); return row ? Object.freeze({...map(row),requestHash:row.request_hash}) : null; },
    listForEvent,listForParticipant,listHistory,transition,markNotificationDelivered,completeImplementation,listImplementationOptions});
}
