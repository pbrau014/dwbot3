import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createJsonSnapshotStore } from '../src/feed/json-snapshot-store.js';
import { publicSnapshotSha256 } from '../src/feed/public-feed-contract.js';
const stamp='2026-11-08T12:00:00.000Z';
function snapshot(code,version,name='Synthetic Tournament'){
 return {schemaVersion:2,view:{pageIds:['event_overview'],publicFieldIds:['event_name','event_status']},event:{eventCode:code,name,format:null,timezone:null,status:'active',startsAt:null,endsAt:null},sourceVersion:version,dataAsOf:stamp,publishedAt:stamp,standings:[],schedule:[]};
}
async function fixture(t){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-feed-receipt-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 let now=100000;
 const create=()=>createJsonSnapshotStore({directory,clock:()=>now});
 const store=create();
 const publish=(version,code='SYN',name,expiresAt=now+1000,target=store)=>target.publishSnapshot({eventCode:code,snapshot:snapshot(code,version,name),expiresAt});
 const read=()=>store.readSnapshot('SYN');
 return {directory,store,create,publish,read,clock:()=>now,setClock:value=>{now=value;},file:path.join(directory,'SYN.json')};
}
test('real feed storage retains revision after expiry, purge and restart',async t=>{
 const f=await fixture(t);await f.publish(4);f.setClock(101001);assert.equal(await f.read(),null);
 assert.equal(await f.store.purgeExpiredSnapshots(),1);
 const raw=JSON.parse(await fs.readFile(f.file,'utf8'));assert.deepEqual(raw,{snapshot:null,sourceVersion:4,sha256:publicSnapshotSha256(snapshot('SYN',4)),expiresAt:101000});
 const restarted=f.create();assert.equal((await f.publish(3,'SYN',undefined,102000,restarted)).status,'stale');assert.equal((await f.publish(4,'SYN',undefined,102000,restarted)).status,'stale');assert.equal((await f.publish(5,'SYN',undefined,102000,restarted)).status,'published');assert.equal((await restarted.readSnapshot('SYN')).snapshot.sourceVersion,5);
});
test('same revision reuses exact content and does not extend original expiry',async t=>{
 const f=await fixture(t);await f.publish(1);const reused=await f.publish(1,'SYN',undefined,105000);assert.equal(reused.status,'reused');assert.equal((await f.read()).expiresAt,101000);await assert.rejects(f.publish(1,'SYN','Changed'),/different content/);
});
test('concurrent requests within a store cannot regress a revision',async t=>{
 const f=await fixture(t);const results=await Promise.all([f.publish(5),f.publish(4),f.publish(6),f.publish(2)]);assert.deepEqual(results.map(x=>x.status),['published','stale','published','stale']);assert.equal((await f.read()).snapshot.sourceVersion,6);
});
test('separate store instances respect the event lock and can retry',async t=>{
 const f=await fixture(t);await f.publish(1);const lock=f.file+'.lock';await fs.mkdir(lock);const other=f.create();await assert.rejects(f.publish(2,'SYN',undefined,101000,other),{code:'feed_storage_busy'});assert.equal((await f.read()).snapshot.sourceVersion,1);await fs.rmdir(lock);assert.equal((await f.publish(2,'SYN',undefined,101000,other)).status,'published');
});
test('purge cannot remove a newer concurrently queued publication',async t=>{
 const f=await fixture(t);await f.publish(1);f.setClock(101001);await Promise.all([f.store.purgeExpiredSnapshots(),f.publish(2)]);assert.equal((await f.read()).snapshot.sourceVersion,2);
});
test('corrupt record blocks replacement and is retained for investigation',async t=>{
 const f=await fixture(t);await f.publish(1);const raw=JSON.parse(await fs.readFile(f.file,'utf8'));raw.sha256='0'.repeat(64);const bytes=JSON.stringify(raw);await fs.writeFile(f.file,bytes);await assert.rejects(f.publish(2),/integrity/);assert.equal(await f.store.purgeExpiredSnapshots(),0);assert.equal(await fs.readFile(f.file,'utf8'),bytes);
});
test('cross-event record cannot be read or replaced',async t=>{
 const f=await fixture(t);await f.publish(1,'OTHER');await fs.copyFile(path.join(f.directory,'OTHER.json'),f.file);await assert.rejects(f.read(),/mismatched/);await assert.rejects(f.publish(2),/mismatched/);
});
test('entry snapshot is captured before queued write',async t=>{
 const f=await fixture(t);const value=snapshot('SYN',1);const task=f.store.publishSnapshot({eventCode:'SYN',snapshot:value,expiresAt:101000});value.event.name='Mutated after call';await task;assert.equal((await f.read()).snapshot.event.name,'Synthetic Tournament');
});
test('event isolation retains independent snapshots and viewer sessions',async t=>{
 const f=await fixture(t);await f.publish(1);await f.publish(4,'OTHER');const code='synthetic-test-code-123456';await f.store.issueViewerCode({eventCode:'SYN',participantId:'p1',code,expiresAt:100500});const viewer=await f.store.exchangeViewerCode({eventCode:'SYN',code});assert.equal(await f.store.readForViewer({eventCode:'OTHER',token:viewer.token}),null);assert.equal((await f.store.readForViewer({eventCode:'SYN',token:viewer.token})).snapshot.sourceVersion,1);assert.equal(await f.store.exchangeViewerCode({eventCode:'SYN',code}),null);
});
test('public privacy contract rejects unapproved fields before persistence',async t=>{
 const f=await fixture(t);const value=snapshot('SYN',1);value.event.privateToken='SYNTHETIC-PLACEHOLDER';await assert.rejects(f.store.publishSnapshot({eventCode:'SYN',snapshot:value,expiresAt:101000}),/unapproved fields/);assert.equal(await f.read(),null);
});
test('invalid record type and oversized records fail closed',async t=>{
 const f=await fixture(t);await fs.mkdir(f.file);await assert.rejects(f.publish(1),/unsafe/);await fs.rmdir(f.file);await fs.writeFile(f.file,Buffer.alloc(300000,1));await assert.rejects(f.publish(1),/size limit/);assert.equal((await fs.stat(f.file)).size,300000);
});
