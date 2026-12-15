import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const HASH=/^[a-f0-9]{64}$/;
const MAX_BYTES=64*1024*1024;
const KEY=/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/;

// Read at most the declared bounded length through a single descriptor.
// Never follow artifact symlinks or junctions outside the canonical store.
export function verifyPhysicalEvidence({artifactsPath,storageKey,sha256,byteLength,deletionState,maxBytes=MAX_BYTES}={}) {
  if(typeof artifactsPath!=='string'||!artifactsPath||typeof storageKey!=='string'||storageKey.length>512||
     !KEY.test(storageKey)||!HASH.test(sha256||'')||deletionState!=='present'||
     !Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_BYTES||
     !Number.isSafeInteger(byteLength)||byteLength<1||byteLength>maxBytes)return false;
  let fd;
  try {
    const root=fs.realpathSync(path.resolve(artifactsPath));
    const parts=storageKey.split('/');
    let target=root;
    for(let index=0;index<parts.length;index++){
      target=path.join(target,parts[index]);
      const info=fs.lstatSync(target);
      if(info.isSymbolicLink()||(index===parts.length-1?!info.isFile():!info.isDirectory()))return false;
    }
    const actual=fs.realpathSync(target);
    if(path.relative(root,actual)!==parts.join(path.sep))return false;
    fd=fs.openSync(actual,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    const before=fs.fstatSync(fd);
    if(!before.isFile()||before.size!==byteLength)return false;
    const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(Math.min(byteLength,1024*1024));
    let total=0;
    while(total<byteLength){
      const count=fs.readSync(fd,buffer,0,Math.min(buffer.length,byteLength-total),total);
      if(count<=0)return false;
      hash.update(buffer.subarray(0,count));total+=count;
    }
    const after=fs.fstatSync(fd),current=fs.lstatSync(actual);
    if(!current.isFile()||current.isSymbolicLink()||after.size!==byteLength||after.mtimeMs!==before.mtimeMs||
       after.ctimeMs!==before.ctimeMs||current.dev!==after.dev||current.ino!==after.ino||
       current.size!==after.size||current.mtimeMs!==after.mtimeMs||current.ctimeMs!==after.ctimeMs)return false;
    return hash.digest('hex')===sha256;
  }catch{return false;}
  finally{if(fd!==undefined)fs.closeSync(fd);}
}

// Metadata is not physical evidence. Return sanitized verification lineage,
// without storage paths or source bytes.
export function inspectRequiredReplay({db,artifactsPath,submissionId}){
  const rows=db.prepare("SELECT replay_artifact_id,storage_key,sha256,byte_length,deletion_state FROM replay_artifacts WHERE submission_id=? ORDER BY replay_artifact_id").all(submissionId);
  if(rows.length!==1)return null;
  const row=rows[0];
  const expected='replays/'+row.replay_artifact_id.slice(0,2)+'/'+row.replay_artifact_id+'.wowsreplay';
  if(row.storage_key!==expected||!verifyPhysicalEvidence({artifactsPath,storageKey:row.storage_key,sha256:row.sha256,byteLength:row.byte_length,deletionState:row.deletion_state}))return null;
  return Object.freeze({category:'replay',artifactId:row.replay_artifact_id,sha256:row.sha256,byteLength:row.byte_length});
}

export function inspectRequiredScreenshot({db,artifactsPath,eventId,participantId,submissionId,gameId,category,scope}){
  const rows=db.prepare(`SELECT p.review_state,p.artifact_id,p.evidence_id,p.request_sha256,
    a.storage_key,a.sha256,a.byte_length,a.deletion_state,a.artifact_kind,a.media_type,
    e.storage_key AS evidence_key,e.content_sha256,e.byte_length AS evidence_length,e.deletion_state AS evidence_state
    FROM participant_screenshot_evidence p
    JOIN submissions s ON s.submission_id=p.submission_id AND s.event_id=? AND s.participant_id=?
    JOIN submissions related ON related.submission_id=p.related_submission_id AND related.event_id=s.event_id AND related.participant_id=s.participant_id
    JOIN image_artifacts a ON a.artifact_id=p.artifact_id AND a.submission_id=p.submission_id
    JOIN evidence_records e ON e.evidence_id=p.evidence_id AND e.submission_id=p.submission_id AND e.evidence_type='participant_screenshot'
    WHERE p.related_submission_id=? AND p.screenshot_kind=? AND
      (?<>'per_occurrence_override' OR EXISTS(SELECT 1 FROM evidence_occurrence_links l WHERE
       l.evidence_submission_id=p.submission_id AND l.event_id=s.event_id AND l.participant_id=s.participant_id AND l.game_id=? AND l.evidence_category=? AND l.evidence_kind='screenshot'))
    ORDER BY p.received_at,p.upload_id`).all(eventId,participantId,submissionId,category,scope||'',gameId,category);
  for(const row of rows.filter(r=>r.review_state==='accepted')){
    const ext=row.media_type==='image/png'?'png':row.media_type==='image/jpeg'?'jpg':null;
    if(!ext||row.artifact_kind!=='original_image'||row.storage_key!=='originals/'+row.artifact_id.slice(0,2)+'/'+row.artifact_id+'.'+ext||
       row.evidence_key!==row.storage_key||row.request_sha256!==row.sha256||row.content_sha256!==row.sha256||
       row.evidence_length!==row.byte_length||row.evidence_state!=='present')continue;
    if(verifyPhysicalEvidence({artifactsPath,storageKey:row.storage_key,sha256:row.sha256,byteLength:row.byte_length,deletionState:row.deletion_state,maxBytes:20*1024*1024}))
      return {receipt:Object.freeze({category,artifactId:row.artifact_id,evidenceId:row.evidence_id,sha256:row.sha256,byteLength:row.byte_length}),reason:null};
  }
  return {receipt:null,reason:rows.some(r=>r.review_state==='accepted')?'required_screenshot_integrity_invalid':
    rows.some(r=>r.review_state==='pending_review')?'required_screenshot_pending_review':
    rows.some(r=>r.review_state==='rejected')?'required_screenshot_rejected':'required_screenshot_missing'};
}

export function inspectRetainedPythonLog({db,artifactsPath,submissionId,expectedSha256}){
  if(!HASH.test(expectedSha256||''))return null;
  const rows=db.prepare("SELECT evidence_id,storage_key,content_sha256,byte_length,deletion_state FROM evidence_records WHERE submission_id=? AND evidence_type='participant_python_log' AND content_sha256=?").all(submissionId,expectedSha256);
  if(rows.length!==1)return null;
  const row=rows[0];
  if(!verifyPhysicalEvidence({artifactsPath,storageKey:row.storage_key,sha256:row.content_sha256,byteLength:row.byte_length,deletionState:row.deletion_state,maxBytes:16*1024*1024}))return null;
  return Object.freeze({category:'python_log',evidenceId:row.evidence_id,sha256:row.content_sha256,byteLength:row.byte_length});
}
