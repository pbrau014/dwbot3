import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { inspectRequiredScreenshot, inspectRetainedPythonLog } from '../src/persistence/physical-evidence-integrity.js';
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dwbot-evidence-sql-'));
 const db=new DatabaseSync(':memory:');
 t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
 db.exec(`CREATE TABLE submissions(submission_id TEXT PRIMARY KEY,event_id TEXT,participant_id TEXT);
 CREATE TABLE image_artifacts(artifact_id TEXT,submission_id TEXT,storage_key TEXT,sha256 TEXT,byte_length INTEGER,deletion_state TEXT,artifact_kind TEXT,media_type TEXT);
 CREATE TABLE evidence_records(evidence_id TEXT,submission_id TEXT,evidence_type TEXT,storage_key TEXT,content_sha256 TEXT,byte_length INTEGER,deletion_state TEXT);
 CREATE TABLE participant_screenshot_evidence(upload_id TEXT,submission_id TEXT,artifact_id TEXT,evidence_id TEXT,request_sha256 TEXT,related_submission_id TEXT,screenshot_kind TEXT,review_state TEXT,received_at TEXT);
 CREATE TABLE evidence_occurrence_links(evidence_submission_id TEXT,event_id TEXT,participant_id TEXT,game_id TEXT,evidence_category TEXT,evidence_kind TEXT);
 INSERT INTO submissions VALUES('s1','e1','p1'),('screen1','e1','p1');
 INSERT INTO evidence_occurrence_links VALUES('screen1','e1','p1','g1','personal_score','screenshot');`);
 const bytes=Buffer.from('synthetic image'),key='originals/ab/ab1.png',target=path.join(root,...key.split('/'));
 fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes);
 const sha=createHash('sha256').update(bytes).digest('hex');
 db.prepare('INSERT INTO image_artifacts VALUES(?,?,?,?,?,?,?,?)').run('ab1','screen1',key,sha,bytes.length,'present','original_image','image/png');
 db.prepare('INSERT INTO evidence_records VALUES(?,?,?,?,?,?,?)').run('ev1','screen1','participant_screenshot',key,sha,bytes.length,'present');
 db.prepare('INSERT INTO participant_screenshot_evidence VALUES(?,?,?,?,?,?,?,?,?)').run('upload1','screen1','ab1','ev1',sha,'s1','personal_score','accepted','2026-11-08T10:00:00.000Z');
 const input={db,artifactsPath:root,eventId:'e1',participantId:'p1',submissionId:'s1',gameId:'g1',category:'personal_score',scope:'per_occurrence_override'};
 return {db,root,key,target,bytes,sha,input,read:()=>inspectRequiredScreenshot(input)};
}
test('real SQLite screenshot joins and physical digest produce a sanitized receipt',t=>{
 const f=fixture(t);assert.deepEqual(f.read(),{receipt:{category:'personal_score',artifactId:'ab1',evidenceId:'ev1',sha256:f.sha,byteLength:f.bytes.length},reason:null});
});
for(const [name,sql] of [
 ['wrong evidence type',"UPDATE evidence_records SET evidence_type='participant_python_log'"],
 ['wrong occurrence evidence kind',"UPDATE evidence_occurrence_links SET evidence_kind='replay_python_log'"],
 ['foreign related submission event',"UPDATE submissions SET event_id='e2' WHERE submission_id='s1'"],
 ['foreign related submission participant',"UPDATE submissions SET participant_id='p2' WHERE submission_id='s1'"],
 ['wrong screenshot owner',"UPDATE submissions SET participant_id='p2' WHERE submission_id='screen1'"],
 ['wrong linked occurrence',"UPDATE evidence_occurrence_links SET game_id='g2'"],
 ['wrong linked category',"UPDATE evidence_occurrence_links SET evidence_category='team_score'"],
 ['wrong stored image digest',"UPDATE image_artifacts SET sha256='wrong'"],
 ['wrong evidence length',"UPDATE evidence_records SET byte_length=1"],
 ['deleted evidence',"UPDATE evidence_records SET deletion_state='deleted'"],
 ['pending screenshot review',"UPDATE participant_screenshot_evidence SET review_state='pending_review'"],
 ['rejected screenshot review',"UPDATE participant_screenshot_evidence SET review_state='rejected'"],
])test(name+' cannot satisfy required screenshot',t=>{const f=fixture(t);f.db.exec(sql);assert.equal(f.read().receipt,null);});
test('corrupt same-size screenshot bytes cannot satisfy required evidence',t=>{const f=fixture(t);fs.writeFileSync(f.target,Buffer.alloc(f.bytes.length,1));assert.equal(f.read().receipt,null);});
test('retained Python log is independently bound to submission, bytes and metadata',t=>{
 const f=fixture(t);const key='logs/ab/ab2.log',target=path.join(f.root,...key.split('/'));fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,f.bytes);
 f.db.prepare('INSERT INTO evidence_records VALUES(?,?,?,?,?,?,?)').run('log1','s1','participant_python_log',key,f.sha,f.bytes.length,'present');
 const read=()=>inspectRetainedPythonLog({db:f.db,artifactsPath:f.root,submissionId:'s1',expectedSha256:f.sha});
 assert.deepEqual(read(),{category:'python_log',evidenceId:'log1',sha256:f.sha,byteLength:f.bytes.length});
 f.db.exec("UPDATE evidence_records SET submission_id='other' WHERE evidence_id='log1'");assert.equal(read(),null);
 f.db.exec("UPDATE evidence_records SET submission_id='s1' WHERE evidence_id='log1'");fs.rmSync(target);assert.equal(read(),null);
});
