import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { calculateEvidenceExpiry } from '../domain/evidence-retention.js';

const UNDO_WINDOW_MS = 5 * 60 * 1000;

// Cleanup is administrator initiated: the reviewed policy does not authorize automatic deletion.
import { createSubmissionReviewQuarantine } from './submission-review-quarantine.js';

export function createEvidenceRetentionService({ opened, getBackupScheduler = () => null } = {}) {
  if (!opened?.db || !opened.writeQueue || !opened.artifactsPath) throw new Error('Evidence retention needs local persistence.');
  const { db } = opened;
  const root = path.resolve(opened.artifactsPath);
  const quarantineRoot = path.join(opened.dataDir, 'retention-quarantine');
  let running = false;
  function actorRequired(actor) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim()) throw new Error('Administrator access is required.');
  }
  function transaction(task) {
    return opened.writeQueue.run(() => {
      db.exec('BEGIN IMMEDIATE');
      try { const result = task(); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    });
  }
  const submissionQuarantine = createSubmissionReviewQuarantine({ opened, transaction, cleanupRunning: () => running });
  function audit(actor, action, evidenceId, after) {
    opened.repositories.adminAudit.insertInTransaction({ actor, action, targetType: 'evidence', targetId: evidenceId,
      occurredAt: new Date().toISOString(), after });
  }
  async function safePath(base, relative, allowMissing = false) {
    if (typeof relative !== 'string' || !/^[A-Za-z0-9_./-]+$/.test(relative) || relative.split('/').some(s => !s || s === '.' || s === '..')) throw new Error('Unsafe evidence path.');
    let target = base;
    const baseInfo = await fs.lstat(base);
    if (!baseInfo.isDirectory() || baseInfo.isSymbolicLink()) throw new Error('Unsafe evidence directory.');
    for (const segment of relative.split('/')) {
      target = path.join(target, segment);
      const info = await fs.lstat(target).catch(error => { if (allowMissing && error.code === 'ENOENT') return null; throw error; });
      if (info?.isSymbolicLink()) throw new Error('Evidence links are not eligible for deletion.');
    }
    const relativePath = path.relative(base, target);
    if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) throw new Error('Evidence escaped its storage directory.');
    return target;
  }
  async function verifyFile(file, sha256) {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Evidence is not a regular file.');
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(file)) digest.update(chunk);
    if (digest.digest('hex') !== sha256) throw new Error('Evidence hash changed; cleanup stopped.');
  }
  function candidates() {
    return db.prepare(`SELECT e.*,s.event_id,s.status AS submission_status,v.status AS event_status,v.archived_at,
      (SELECT configuration_json FROM event_configuration_versions c WHERE c.event_id=s.event_id ORDER BY configuration_version DESC LIMIT 1) AS configuration_json,
      (SELECT MAX(last_published_at) FROM discord_publications p WHERE p.event_id=s.event_id AND p.status='published') AS result_posted_at,
      j.quarantined_at AS retention_quarantined_at,j.undo_until AS retention_undo_until,
      j.undone_at AS retention_undone_at,j.staged_at AS retention_staged_at
      FROM evidence_records e JOIN submissions s USING(submission_id) JOIN events v ON v.event_id=s.event_id
      LEFT JOIN evidence_retention_jobs j ON j.evidence_id=e.evidence_id
      WHERE e.storage_key IS NOT NULL AND e.evidence_type<>'participant_python_log'
      AND lower(e.storage_key) NOT LIKE 'participant-logs/%' AND lower(e.storage_key) NOT LIKE '%.log'
      AND e.deletion_state IN ('present','pending') ORDER BY e.created_at,e.evidence_id`).all();
  }
  function decision(row) {
    if (submissionQuarantine.holds(row.submission_id)) return { status: 'held', reason: 'submission_review_quarantine' };
    if (db.prepare('SELECT 1 FROM evidence_retention_holds WHERE evidence_id=? AND released_at IS NULL LIMIT 1').get(row.evidence_id)) return {status:'held',reason:'administrator_preservation_hold'};
    if (row.event_status !== 'archived' || !row.archived_at) return { status: 'held', reason: 'event_not_archived' };
    if (row.submission_status === 'review_required' || db.prepare("SELECT 1 FROM participant_appeal_cases WHERE event_id=? AND status IN ('received','under_review') LIMIT 1").get(row.event_id) ||
        db.prepare(`SELECT 1 FROM submissions s,json_each(s.event_metadata_json,'$.automatic_acceptance_assessment.conflict.submissionIds') c
          WHERE s.event_id=? AND s.status='review_required' AND c.value=? LIMIT 1`).get(row.event_id,row.submission_id))
      return { status: 'held', reason: 'review_or_appeal' };
    // Preserve shared files while any other reference is unresolved.
    const refs = db.prepare(`SELECT v.status,s.status AS submission_status FROM evidence_records e JOIN submissions s USING(submission_id)
      JOIN events v ON v.event_id=s.event_id WHERE e.storage_key=? AND e.deletion_state<>'deleted'`).all(row.storage_key);
    if (refs.some(r => r.status !== 'archived' || r.submission_status === 'review_required') || refs.length !== 1) return { status: 'held', reason: 'shared_or_unresolved_reference' };
    const outputs = db.prepare(`SELECT 1 FROM replay_parse_runs r JOIN replay_artifacts a USING(replay_artifact_id) WHERE a.storage_key=? AND r.output_storage_key IS NOT NULL LIMIT 1`).get(row.storage_key);
    if (outputs) return { status: 'held', reason: 'derived_replay_outputs_require_review' };
    if (db.prepare(`SELECT 1 FROM score_results sc JOIN reconciled_records r ON r.record_id=sc.record_id
      WHERE sc.submission_id=? AND (sc.calculated_at<r.selected_at OR EXISTS(SELECT 1 FROM human_corrections c WHERE c.record_id=r.record_id AND c.corrected_at>sc.calculated_at)) LIMIT 1`).get(row.submission_id)) return {status:'held',reason:'score_requires_recalculation'};
    let policy;
    try { policy = JSON.parse(row.configuration_json)?.rulePackage?.evidenceRetentionPolicy; } catch {}
    // Screenshots follow the same post-resolution minimum as log evidence. A missing policy never expires a file.
    const type = row.evidence_type === 'replay' ? 'replay' : db.prepare('SELECT 1 FROM participant_screenshot_evidence WHERE evidence_id=?').get(row.evidence_id) ? 'participant_screenshot' : null;
    if (!type) return { status: 'held', reason: 'unsupported_evidence_type' };
    try {
      const result = calculateEvidenceExpiry({ evidenceType: type, policy, battleAt: row.created_at,
        resultPostedAt: row.result_posted_at, finalResolutionAt: row.archived_at });
      if (!result.expiryAt) return { status: 'held', reason: result.status };
      return { status: Date.parse(result.expiryAt) <= Date.now() ? 'due' : 'retained', expiryAt: result.expiryAt };
    } catch { return { status: 'held', reason: 'unresolved_policy_or_time' }; }
  }
  async function indexReplays(actor) {
    await transaction(() => {
      const replays = db.prepare(`SELECT a.* FROM replay_artifacts a JOIN submissions s USING(submission_id) JOIN events v ON v.event_id=s.event_id
        WHERE v.status='archived' AND a.deletion_state='present' AND NOT EXISTS (SELECT 1 FROM evidence_records e WHERE e.storage_key=a.storage_key)`).all();
      for (const r of replays) {
        const evidenceId = 'ret_' + r.replay_artifact_id;
        db.prepare(`INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length)
          VALUES(?,?,'replay',?,?,'dwbot-retention-replay-lineage-v1',?,?)`).run(evidenceId,r.submission_id,r.storage_key,r.sha256,r.created_at,r.byte_length);
        audit(actor,'evidence.retention.index',evidenceId,{sourceArtifactId:r.replay_artifact_id});
      }
    });
  }
  function synchronize(row, state, expiryAt) {
    db.prepare('UPDATE evidence_records SET deletion_state=?,retention_expires_at=? WHERE evidence_id=?').run(state,expiryAt,row.evidence_id);
    for (const table of ['image_artifacts','replay_artifacts']) db.prepare(`UPDATE ${table} SET deletion_state=?,retention_expires_at=? WHERE storage_key=? AND sha256=?`).run(state,expiryAt,row.storage_key,row.content_sha256);
  }
  async function preview({ actor }) {
    actorRequired(actor);
    const rows = candidates().map(row => {
      const due = decision(row);
      const undoAvailable = row.deletion_state === 'pending' && !!row.retention_quarantined_at && !row.retention_undone_at &&
        Number.isFinite(Date.parse(row.retention_undo_until)) && Date.parse(row.retention_undo_until) > Date.now();
      return { evidenceId:row.evidence_id,eventId:row.event_id,evidenceType:row.evidence_type,
        deletionState:row.deletion_state,status:undoAvailable?'quarantined':due.status,reason:undoAvailable?'undo_window':due.reason,
        ...(due.expiryAt?{expiryAt:due.expiryAt}:{}),...(row.retention_undo_until?{undoUntil:row.retention_undo_until}:{}),
        ...(row.retention_staged_at?{stagedAt:row.retention_staged_at}:{}) };
    });
    // Review due/recoverable work first so older held records cannot starve cleanup.
    rows.sort((a,b) => Number(b.status==='due')-Number(a.status==='due') ||
      Number(b.deletionState==='pending')-Number(a.deletionState==='pending'));
    const replayUnindexed = db.prepare(`SELECT COUNT(*) AS n FROM replay_artifacts a JOIN submissions s USING(submission_id)
      JOIN events v ON v.event_id=s.event_id WHERE v.status='archived' AND a.deletion_state='present'
      AND NOT EXISTS(SELECT 1 FROM evidence_records e WHERE e.storage_key=a.storage_key)`).get().n;
    const result = { mode:'administrator_confirmed', rows:rows.slice(0,1000),
      unindexedReplays:replayUnindexed, truncated:rows.length>1000, totalReviewed:rows.length };
    return {...result,previewFingerprint:createHash('sha256').update(JSON.stringify(result)).digest('hex'),running};
  }
  async function apply({ actor, acknowledgeDeletion, previewFingerprint }) {
    actorRequired(actor);
    if (acknowledgeDeletion !== true) throw new Error('Confirm evidence deletion and backup-copy expiry.');
    if (running) throw new Error('Evidence cleanup is already running.');
    const before = await preview({actor});
    if (running) throw new Error('Evidence cleanup is already running.');
    if (previewFingerprint !== before.previewFingerprint) throw new Error('Evidence preview changed. Review it again before cleanup.');
    const scheduler = getBackupScheduler();
    if (!scheduler?.expireEvidenceCopies || !['scheduled','running'].includes(scheduler.getStatus().state) || scheduler.getStatus().backupExists !== true) throw new Error('A healthy verified local backup schedule is required.');
    running = true;
    const completed = [];
    const quarantinedForUndo = [];
    try {
      await indexReplays(actor);
      if (before.unindexedReplays) return {completed:[],needsNewPreview:true,checkedAt:new Date().toISOString()};
      await fs.mkdir(quarantineRoot,{recursive:true,mode:0o700});
      const approvedIds = new Set(before.rows.filter(row=>row.status==='due').map(row=>row.evidenceId));
      for (const row of candidates().filter(row=>approvedIds.has(row.evidence_id))) {
        const evaluated = decision(row);
        if (evaluated.status !== 'due') continue;
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(row.evidence_id)) throw new Error('Unsafe evidence identity.');
        const source = await safePath(root,row.storage_key,true);
        const quarantined = await safePath(quarantineRoot,row.evidence_id,true);
        let job = db.prepare('SELECT * FROM evidence_retention_jobs WHERE evidence_id=?').get(row.evidence_id);
        if (job?.undone_at) {
          const stagedAt = new Date().toISOString();
          await transaction(()=>{
            synchronize(row,'pending',evaluated.expiryAt);
            db.prepare(`UPDATE evidence_retention_jobs SET expiry_at=?,staged_at=?,quarantined_at=NULL,
              backups_expired_at=NULL,completed_at=NULL,undo_until=NULL,undone_at=NULL WHERE evidence_id=?`).run(evaluated.expiryAt,stagedAt,row.evidence_id);
            audit(actor,'evidence.retention.pending',row.evidence_id,{expiryAt:evaluated.expiryAt});
          });
          job = db.prepare('SELECT * FROM evidence_retention_jobs WHERE evidence_id=?').get(row.evidence_id);
        }
        if (!job) {
          await verifyFile(source,row.content_sha256);
          await transaction(()=>{
            const current = candidates().find(r=>r.evidence_id===row.evidence_id);
            if (!current || decision(current).status !== 'due') throw new Error('Evidence eligibility changed.');
            synchronize(row,'pending',evaluated.expiryAt);
            db.prepare('INSERT INTO evidence_retention_jobs(evidence_id,expiry_at,staged_at) VALUES(?,?,?)').run(row.evidence_id,evaluated.expiryAt,new Date().toISOString());
            audit(actor,'evidence.retention.pending',row.evidence_id,{expiryAt:evaluated.expiryAt});
          });
          job = db.prepare('SELECT * FROM evidence_retention_jobs WHERE evidence_id=?').get(row.evidence_id);
        }
        if (!job.quarantined_at) {
          const moved = await fs.lstat(quarantined).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
          const original = await fs.lstat(source).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
          if (moved && original) throw new Error('Ambiguous evidence recovery state.');
          if (original) { await verifyFile(source,row.content_sha256); await fs.rename(source,quarantined); }
          await verifyFile(quarantined,row.content_sha256);
          await transaction(()=>{db.prepare('UPDATE evidence_retention_jobs SET quarantined_at=? WHERE evidence_id=?').run(new Date().toISOString(),row.evidence_id);audit(actor,'evidence.retention.quarantined',row.evidence_id,{});});
        }
        if (!job.backups_expired_at) {
          if (decision(candidates().find(current=>current.evidence_id===row.evidence_id) || row).status !== 'due') throw new Error('Evidence eligibility changed; its quarantined file remains preserved.');
          await scheduler.expireEvidenceCopies({evidenceId:row.evidence_id,storageKey:row.storage_key,sha256:row.content_sha256,deletionCommittedAt:job.staged_at});
          await transaction(()=>{db.prepare('UPDATE evidence_retention_jobs SET backups_expired_at=? WHERE evidence_id=?').run(new Date().toISOString(),row.evidence_id);audit(actor,'evidence.retention.backups_expired',row.evidence_id,{});});
          job = db.prepare('SELECT * FROM evidence_retention_jobs WHERE evidence_id=?').get(row.evidence_id);
        }
        const latest = candidates().find(current=>current.evidence_id===row.evidence_id);
        if (!latest || decision(latest).status !== 'due') throw new Error('Evidence eligibility changed; its quarantined file remains preserved.');
        if (await fs.lstat(source).catch(e=>{if(e.code==='ENOENT')return null;throw e;})) throw new Error('Evidence source reappeared.');
        const remaining=await fs.lstat(quarantined).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
        if (!job.undo_until) {
          const undoUntil = new Date(Date.now() + UNDO_WINDOW_MS).toISOString();
          await transaction(()=>{db.prepare('UPDATE evidence_retention_jobs SET undo_until=? WHERE evidence_id=?').run(undoUntil,row.evidence_id);audit(actor,'evidence.retention.undo_window',row.evidence_id,{undoUntil});});
          quarantinedForUndo.push({evidenceId:row.evidence_id,undoUntil});
          continue;
        }
        if (Date.parse(job.undo_until) > Date.now()) {
          quarantinedForUndo.push({evidenceId:row.evidence_id,undoUntil:job.undo_until});
          continue;
        }
        if (remaining) {await verifyFile(quarantined,row.content_sha256);await fs.unlink(quarantined);}
        await transaction(()=>{synchronize(row,'deleted',job.expiry_at);db.prepare('UPDATE evidence_retention_jobs SET completed_at=? WHERE evidence_id=?').run(new Date().toISOString(),row.evidence_id);audit(actor,'evidence.retention.deleted',row.evidence_id,{localFileAbsent:true,priorBackupCopiesExpired:true});});
        completed.push(row.evidence_id);
      }
      return {completed,quarantined:quarantinedForUndo,checkedAt:new Date().toISOString()};
    } finally {running=false;}
  }
  async function undo({actor,evidenceId}={}) {
    actorRequired(actor);
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(evidenceId||'')) throw new Error('Evidence identity is invalid.');
    if (running) throw new Error('Wait for the current evidence cleanup to finish before undoing it.');
    const row=candidates().find(item=>item.evidence_id===evidenceId);
    if (!row || row.deletion_state!=='pending' || !row.retention_quarantined_at || row.retention_undone_at ||
        !row.retention_undo_until || Date.parse(row.retention_undo_until)<=Date.now()) throw new Error('The evidence undo window has expired or is no longer available.');
    running=true;
    try {
      const source=await safePath(root,row.storage_key,true);
      const quarantined=await safePath(quarantineRoot,row.evidence_id,true);
      const sourceInfo=await fs.lstat(source).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      const quarantineInfo=await fs.lstat(quarantined).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if (sourceInfo && quarantineInfo) throw new Error('Evidence recovery state is ambiguous.');
      if (quarantineInfo) { await verifyFile(quarantined,row.content_sha256); await fs.rename(quarantined,source); }
      else if (!sourceInfo) throw new Error('The quarantined evidence file is missing.');
      await verifyFile(source,row.content_sha256);
      const restoredAt=new Date().toISOString();
      await transaction(()=>{
        const current=candidates().find(item=>item.evidence_id===evidenceId);
        if (!current || current.deletion_state!=='pending' || current.retention_undone_at || Date.parse(current.retention_undo_until)<=Date.now()) throw new Error('The evidence undo window expired during recovery.');
        synchronize(row,'present',row.retention_expires_at);
        db.prepare('UPDATE evidence_retention_jobs SET undone_at=? WHERE evidence_id=?').run(restoredAt,evidenceId);
        audit(actor,'evidence.retention.undo',evidenceId,{restoredAt,localFileRestored:true,priorBackupCopiesExpired:!!row.retention_quarantined_at});
      });
      let backupRefresh='not_available';
      const scheduler=getBackupScheduler();
      if (typeof scheduler?.runNow==='function') {
        try { const result=await scheduler.runNow(); backupRefresh=result?.state==='error'?'warning':'refreshed'; }
        catch { backupRefresh='warning'; }
      }
      return {evidenceId,restored:true,backupRefresh};
    } finally {running=false;}
  }
  async function preserve({actor,evidenceId,reason,release=false}) {
    actorRequired(actor);
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(evidenceId||'') || typeof reason!=='string' || !reason.trim() || reason.length>500) throw new Error('Evidence identity and a brief preservation reason are required.');
    if (running) throw new Error('Wait for the current evidence cleanup to finish before changing holds.');
    return transaction(()=>{
      const evidence=db.prepare("SELECT deletion_state FROM evidence_records WHERE evidence_id=? AND evidence_type<>'participant_python_log'").get(evidenceId);
      if (!evidence || !['present','pending'].includes(evidence.deletion_state)) throw new Error('Only retained or quarantined evidence can receive or release preservation holds.');
      if(release)db.prepare('UPDATE evidence_retention_holds SET released_at=?,release_reason=? WHERE evidence_id=? AND released_at IS NULL').run(new Date().toISOString(),reason.trim(),evidenceId);
      else db.prepare('INSERT INTO evidence_retention_holds(hold_id,evidence_id,reason,created_by,created_at) VALUES(?,?,?,?,?)').run(randomUUID(),evidenceId,reason.trim(),actor.identity,new Date().toISOString());
      audit(actor,release?'evidence.retention.hold_release':'evidence.retention.hold',evidenceId,{reason:reason.trim()});
      return {evidenceId,preserved:!release};
    });
  }
  return Object.freeze({preview,apply,undo,preserve,submissionQuarantine,getStatus:()=>({state:typeof getBackupScheduler()?.expireEvidenceCopies==='function'?'available':'backup_required',mode:'administrator_confirmed',running})});
}
