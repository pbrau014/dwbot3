import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {openDatabase} from '../src/persistence/database.js';
import {readDataBackupManifest,restoreDataBackupBundle} from '../src/persistence/backup.js';
import {createBackupScheduler} from '../src/runtime/backup-scheduler.js';
import {createEvidenceRetentionService} from '../src/application/evidence-retention.js';

test('physical retention preserves plaintext backups on interruption and resumes through verified replacement backup',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-retention-physical-'));
 const opened=openDatabase({dataDir:path.join(root,'data')});
 const actor={identity:'synthetic-retention-admin',role:'administrator'};
 const at='2026-01-01T00:00:00.000Z';
 const storageKey='replays/synthetic.wowsreplay';
 const bytes=Buffer.from('SYNTHETIC RETENTION EVIDENCE ONLY');
 const hash=createHash('sha256').update(bytes).digest('hex');
 const scheduler=createBackupScheduler({opened,destinationDirectory:path.join(root,'backups'),
  setTimeoutImpl:()=>1,clearTimeoutImpl:()=>{}});
 try{
  const db=opened.db;
  db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES('p','synthetic','Synthetic',?,?)").run(at,at);
  db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at,archived_at) VALUES('e','SYN_RET','Synthetic retention','pilot','UTC','archived','v1',?,?,?)").run(at,at,at);
  db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e','p','participant',?)").run(at);
  db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES('s','e','p','s','completed',?)").run(at);
  db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES('d','v1','{}','in_progress',1,'admin','admin',?,?)").run(at,at);
  const configuration={rulePackage:{evidenceRetentionPolicy:{status:'host_selected_draft_policy_not_enforced',automaticDeletionEnabled:false,
   appealWindow:{choiceId:'one_hour_after_last_game'},replay:{choiceId:'48_hours_minimum'}}}};
  const json=JSON.stringify(configuration);const digest=createHash('sha256').update(json).digest('hex');
  db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('r','d',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(digest,at);
  db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('c','d',1,'v1','v1',?,'r',?,'admin',?)").run(digest,'a'.repeat(64),at);
  opened.repositories.eventConfigurations.activate({eventId:'e',confirmationId:'c',artifacts:configuration,actor,reason:'Synthetic retention fixture',activatedAt:at});
  await fs.mkdir(path.join(opened.artifactsPath,'replays'),{recursive:true});
  const source=path.join(opened.artifactsPath,...storageKey.split('/'));
  await fs.writeFile(source,bytes);
  db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length) VALUES('ret-replay','s','replay',?,?,'synthetic',?,?)").run(storageKey,hash,at,bytes.length);
  // A historical log deliberately has no corresponding file. None of these
  // operations may require that file to be present, read or removed.
  const rawKey='participant-logs/older/python.log';
  db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length) VALUES('historical','s','participant_python_log',?,?,'synthetic',?,?)").run(rawKey,'1'.repeat(64),at,100);
  await scheduler.start();await scheduler.runNow();
  assert.equal(scheduler.getStatus().backupExists,true,JSON.stringify(scheduler.getStatus()));
  let interrupt=true;
  const service=createEvidenceRetentionService({opened,getBackupScheduler:()=>({getStatus:()=>scheduler.getStatus(),
   expireEvidenceCopies:async args=>{if(interrupt){interrupt=false;throw Error('Synthetic interruption before backup maintenance');}return scheduler.expireEvidenceCopies(args);}})});
  await assert.rejects(service.preview({actor:{identity:'p',role:'participant'}}),/Administrator/);
  await service.preserve({actor,evidenceId:'ret-replay',reason:'Synthetic preservation check'});
  assert.equal((await service.preview({actor})).rows[0].reason,'administrator_preservation_hold');
  await service.preserve({actor,evidenceId:'ret-replay',reason:'Synthetic release',release:true});
  let preview=await service.preview({actor});assert.equal(preview.rows[0].status,'due');
  await assert.rejects(service.apply({actor,acknowledgeDeletion:true,previewFingerprint:'0'.repeat(64)}),/preview changed/);
  await assert.rejects(service.apply({actor,acknowledgeDeletion:true,previewFingerprint:preview.previewFingerprint}),/Synthetic interruption/);
  assert.equal(db.prepare("SELECT deletion_state FROM evidence_records WHERE evidence_id='ret-replay'").get().deletion_state,'pending');
  await assert.rejects(fs.access(source),{code:'ENOENT'});
  const quarantined=path.join(opened.dataDir,'retention-quarantine','ret-replay');assert.deepEqual(await fs.readFile(quarantined),bytes);
  preview=await service.preview({actor});
  const result=await service.apply({actor,acknowledgeDeletion:true,previewFingerprint:preview.previewFingerprint});
  assert.deepEqual(result.completed,[]);assert.deepEqual(result.quarantined.map(item=>item.evidenceId),['ret-replay']);
  assert.deepEqual(await fs.readFile(quarantined),bytes);
  preview=await service.preview({actor});assert.equal(preview.rows[0].status,'quarantined');
  const undone=await service.undo({actor,evidenceId:'ret-replay'});assert.equal(undone.restored,true);
  assert.deepEqual(await fs.readFile(source),bytes);await assert.rejects(fs.access(quarantined),{code:'ENOENT'});
  preview=await service.preview({actor});assert.equal(preview.rows[0].status,'due');
  const restaged=await service.apply({actor,acknowledgeDeletion:true,previewFingerprint:preview.previewFingerprint});
  assert.deepEqual(restaged.completed,[]);assert.deepEqual(restaged.quarantined.map(item=>item.evidenceId),['ret-replay']);
  db.prepare("UPDATE evidence_retention_jobs SET undo_until='2026-01-01T00:00:00.000Z' WHERE evidence_id='ret-replay'").run();
  preview=await service.preview({actor});
  const resultAfterUndo=await service.apply({actor,acknowledgeDeletion:true,previewFingerprint:preview.previewFingerprint});
  assert.deepEqual(resultAfterUndo.completed,['ret-replay']);await assert.rejects(fs.access(quarantined),{code:'ENOENT'});
  assert.equal(db.prepare("SELECT deletion_state FROM evidence_records WHERE evidence_id='ret-replay'").get().deletion_state,'deleted');
  const job=db.prepare("SELECT * FROM evidence_retention_jobs WHERE evidence_id='ret-replay'").get();assert.ok(job.backups_expired_at&&job.completed_at);
  const bundles=await fs.readdir(path.join(root,'backups'));assert.ok(bundles.length>0);
  for(const name of bundles){const manifest=await readDataBackupManifest(path.join(root,'backups',name));
   assert.ok(!manifest.artifacts.some(item=>item.storageKey===storageKey));}
  assert.deepEqual((await service.preview({actor})).rows,[]);
  assert.equal(db.prepare("SELECT deletion_state FROM evidence_records WHERE evidence_id='historical'").get().deletion_state,'present');
  const oldBundle=path.join(root,'backups',bundles[0]);
  const manifest=await readDataBackupManifest(oldBundle);
  assert.equal(manifest.artifacts.some(item=>item.storageKey===rawKey),false);
  manifest.artifacts.push({storageKey:rawKey,fileName:'artifacts/'+rawKey,sha256:'1'.repeat(64),byteLength:100});
  manifest.artifactCount++;
  await fs.writeFile(path.join(oldBundle,'manifest.json'),JSON.stringify(manifest));
  await assert.rejects(readDataBackupManifest(oldBundle),/reserved for isolated restore/);
  const restore=await restoreDataBackupBundle({bundlePath:oldBundle,targetDataDir:path.join(root,'restored')});
  assert.equal(restore.artifactCount,manifest.artifactCount-1);
  await assert.rejects(fs.access(path.join(root,'restored','artifacts',rawKey)),{code:'ENOENT'});
 }finally{await scheduler.stop();opened.close();
  const resolved=path.resolve(root);assert.equal(path.dirname(resolved),path.resolve(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('dwbot-retention-physical-'));await fs.rm(resolved,{recursive:true,force:true});}
});
