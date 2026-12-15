import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,mkdirSync,writeFileSync,unlinkSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createLogResultReviewService} from '../src/application/log-result-review.js';
const digest=x=>createHash('sha256').update(x).digest('hex');
const actor={role:'administrator',identity:'synthetic-admin'};
const input={actor,recordId:'R',reason:'Reviewed synthetic result'};
function setup(t){
 const db=new DatabaseSync(':memory:');
 const artifactsPath=mkdtempSync(join(tmpdir(),'dwbot-log-approval-'));
 t.after(()=>{db.close();rmSync(artifactsPath,{recursive:true,force:true});});
 const storageKey='participant-logs/ab/abcd.log',file=join(artifactsPath,storageKey),bytes='synthetic battle log';
 mkdirSync(dirname(file),{recursive:true});writeFileSync(file,bytes);
 db.exec(`CREATE TABLE submissions(submission_id TEXT PRIMARY KEY,event_id TEXT,status TEXT);
 CREATE TABLE reconciled_records(record_id TEXT PRIMARY KEY,submission_id TEXT,reconciliation_method TEXT,status TEXT,selected_at TEXT);
 CREATE TABLE reconciled_fields(record_id TEXT,field_name TEXT,selected_value_json TEXT,review_state TEXT);
 CREATE TABLE evidence_records(evidence_id TEXT PRIMARY KEY,submission_id TEXT,evidence_type TEXT,deletion_state TEXT,storage_key TEXT,content_sha256 TEXT,byte_length INTEGER);
 CREATE TABLE audit(action TEXT,details TEXT);
 INSERT INTO submissions VALUES('S','E','review_required');
 INSERT INTO reconciled_records VALUES('R','S','log-only-human-review','incomplete','2026-12-14T00:00:00.000Z');
 INSERT INTO reconciled_fields VALUES('R','damage','0','human_reviewed');`);
 db.prepare('INSERT INTO evidence_records VALUES(?,?,?,?,?,?,?)').run('EV','S','participant_python_log','present',storageKey,digest(bytes),Buffer.byteLength(bytes));
 const state={beforeQueue:()=>{},auditFailure:false};
 const opened={db,artifactsPath,writeQueue:{run:fn=>{state.beforeQueue();return fn();}},repositories:{
 eventConfigurations:{getLatest:()=>({event_configuration_id:'C',configuration:{rulePackage:{scoreFieldPolicy:{requiredCoreFields:['damage']}}}})},
 submissions:{updateStatus:({submissionId,expectedStatus,nextStatus})=>{assert.equal(db.prepare('UPDATE submissions SET status=? WHERE submission_id=? AND status=?').run(nextStatus,submissionId,expectedStatus).changes,1);}},
 adminAudit:{insertInTransaction:entry=>{assert.ok(db.isTransaction);if(state.auditFailure)throw Error('audit failed');db.prepare('INSERT INTO audit VALUES(?,?)').run(entry.action,JSON.stringify(entry.after));}}
 }};
 const service=createLogResultReviewService({opened,authorizeLocalAdministrator:async a=>a===actor,now:()=>new Date('2026-12-15T00:00:00.000Z')});
 return {db,file,bytes,state,service,status:()=>db.prepare('SELECT status FROM submissions').get().status,audits:()=>db.prepare('SELECT COUNT(*) n FROM audit').get().n};
}
test('valid evidence approves once and identical retry does not write again',async t=>{const f=setup(t);assert.equal((await f.service.approve(input)).reused,false);assert.equal(f.status(),'completed');assert.equal((await f.service.approve(input)).reused,true);assert.equal(f.audits(),1);assert.equal(f.db.isTransaction,false);});
function clean(f){assert.equal(f.status(),'review_required');assert.equal(f.audits(),0);assert.equal(f.db.prepare('SELECT status FROM reconciled_records').get().status,'incomplete');assert.equal(f.db.isTransaction,false);}
test('same-length tampering before the queue callback rejects approval',async t=>{const f=setup(t);f.state.beforeQueue=()=>writeFileSync(f.file,'x'.repeat(f.bytes.length));await assert.rejects(f.service.approve(input));clean(f);});
test('retirement and removal before the queue callback reject approval',async t=>{const f=setup(t);f.state.beforeQueue=()=>{unlinkSync(f.file);f.db.exec("UPDATE evidence_records SET deletion_state='deleted'");};await assert.rejects(f.service.approve(input));clean(f);});
test('invalid declared length rejects even when content hash matches',async t=>{const f=setup(t);f.db.exec('UPDATE evidence_records SET byte_length=byte_length+1');await assert.rejects(f.service.approve(input));clean(f);});
test('missing declared length rejects rather than inferring evidence metadata',async t=>{const f=setup(t);f.db.exec('UPDATE evidence_records SET byte_length=NULL');await assert.rejects(f.service.approve(input));clean(f);});
test('duplicate present retained evidence rejects ambiguous authority',async t=>{const f=setup(t);f.db.exec("INSERT INTO evidence_records SELECT 'EV2',submission_id,evidence_type,deletion_state,storage_key,content_sha256,byte_length FROM evidence_records");await assert.rejects(f.service.approve(input));clean(f);});
test('initial tamper rejects approval',async t=>{const f=setup(t);writeFileSync(f.file,'x'.repeat(f.bytes.length));await assert.rejects(f.service.approve(input));clean(f);});
test('audit error rolls back the record and submission together',async t=>{const f=setup(t);f.state.auditFailure=true;await assert.rejects(f.service.approve(input),/audit failed/);clean(f);});
test('newer record before queue callback rejects approval',async t=>{const f=setup(t);f.state.beforeQueue=()=>f.db.exec("INSERT INTO reconciled_records VALUES('R2','S','log-only-human-review','incomplete','2026-12-14T00:00:01.000Z')");await assert.rejects(f.service.approve(input),/Reload the latest review record/);clean(f);});
test('unauthorized actor is denied before queue',async t=>{const f=setup(t);f.state.beforeQueue=()=>assert.fail('queue reached');await assert.rejects(f.service.approve({...input,actor:{role:'administrator',identity:'other'}}),/Verified local administrator/);clean(f);});
