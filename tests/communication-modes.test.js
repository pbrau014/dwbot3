import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdir,readdir,readFile} from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {communicationPolicy, detectCommunicationMode, COMMUNICATION_MODES} from '../src/domain/communication-mode.js';
import {openCommunicationSettings} from '../src/runtime/communication-settings.js';
import {createWriteQueue} from '../src/persistence/write-queue.js';
import {startLocalServer} from '../src/runtime/http-server.js';
import {openDatabase} from '../src/persistence/database.js';
import {createOrganizerSetupDraftService} from '../src/application/organizer-setup-drafts.js';
import {createOrganizerSetupReadinessService} from '../src/application/organizer-setup-readiness.js';
import {createPilotSetupService} from '../src/application/pilot-setup.js';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(),'dwbot-modes-'));
  t.after(() => rm(dataDir,{recursive:true,force:true}));
  const open = () => openCommunicationSettings({dataDir,defaults:{},writeQueue:createWriteQueue()});
  return {open,dataDir};
}

test('upgrade uses configuration and never overrides a saved mode',()=>{
  for(const [discord,tunnel,expected] of [[true,false,'discord'],[true,true,'hybrid'],[false,true,'tunnel'],[false,false,'offline']]){
    assert.equal(detectCommunicationMode({existing:true,discord,tunnel}).mode,expected);
    for(const saved of COMMUNICATION_MODES) assert.equal(detectCommunicationMode({saved,discord,tunnel}).mode,saved);
  }
  assert.equal(detectCommunicationMode({}).mode,'hybrid');
  assert.throws(()=>communicationPolicy('other'));
});

test('all mode transitions take effect at restart and reject stale concurrent saves',async t=>{
  const {open,dataDir}=await fixture(t);
  for(const from of COMMUNICATION_MODES) for(const mode of COMMUNICATION_MODES) {
    const initial=await open();
    await initial.save({mode:from,revision:initial.active.revision});
    const app=await open();
    const input={mode,revision:app.active.revision};
    const [ok,stale]=await Promise.allSettled([app.save(input),app.save(input)]);
    assert.equal(ok.value.restartRequired,from!==mode);
    assert.equal(stale.reason.status,409);
    assert.equal(app.active.mode,from);
    assert.equal((await open()).active.mode,mode);
  }
  await writeFile(join(dataDir,'communication-mode.json'),'{}');
  await assert.rejects(open,/Invalid communication/);
});

async function connect(app) {
  const res=await fetch(app.origin+'/api/session',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},body:JSON.stringify({launchToken:app.launchToken})});
  assert.equal(res.status,201);
  const headers={origin:app.origin,'content-type':'application/json','x-dwbot-session-token':(await res.json()).sessionToken};
  return (path,body)=>fetch(app.origin+'/api/setup/'+path,{headers,...(body?{method:'POST',body:JSON.stringify(body)}:{})});
}

for(const mode of ['tunnel','offline']) test(mode+' disables Discord credentials and gateways on restart',async t=>{
  const {dataDir}=await fixture(t);
  const resolveLocalActor=async()=>({role:'administrator',identity:'test'});
  let app=await startLocalServer({dataDir,resolveLocalActor,port:0});
  try {
    const req=await connect(app);
    const current=await (await req('communication-mode')).json();
    assert.equal(current.mode,'hybrid');
    assert.equal((await req('communication-mode',{mode:'bad',revision:current.revision})).status,400);
    assert.equal((await req('communication-mode',{mode,revision:current.revision})).status,200);
    assert.equal((await req('communication-mode',{mode,revision:current.revision})).status,409);
  } finally { await app.close(); }
  const calls=[];
  const store={get:async key=>{calls.push(key);return null;},set:async()=>{}};
  app=await startLocalServer({dataDir,resolveLocalActor,port:0,credentialStore:store,publicationCredentialStore:store,
    env:{...process.env,DWBOT_ENABLE_DISCORD_VIEWER_GATEWAY:'1',DWBOT_ENABLE_DISCORD_REPLAY_INTAKE:'1'},
    fetchImpl:async()=>{calls.push('network');throw Error('unexpected request');}});
  try {
    const req=await connect(app);
    assert.equal((await (await req('communication-mode')).json()).activeMode,mode);
    assert.equal((await req('credentials')).status,409);
    assert.equal((await req('discord-workspace')).status,409);
    if(mode==='offline')assert.equal((await req('participant-gateway/verify-route',{})).status,409);
    assert.equal((await req('pilot')).status,200);
    const readiness=await (await req('application-readiness')).json();
    const checks=readiness.checks.filter(item=>item.id.startsWith('discord-'));
    assert.equal(checks.length,3);
    assert.ok(checks.every(item=>item.status==='not_applicable'));
    assert.deepEqual(calls.filter(k=>/discord|webhook|network/.test(k)),[]);
  } finally {await app.close();}
});

test('pilot starts without provisioning a guild or publishing to Discord',async t=>{
  const {dataDir}=await fixture(t);
  const opened=openDatabase({dataDir});
  const actor={identity:'test-admin',role:'administrator'};
  const now=()=> '2026-11-23T16:30:00.000Z';
  try {
    const {repositories,writeQueue}=opened;
    const setup=createOrganizerSetupDraftService({repository:repositories.organizerSetupDrafts,writeQueue,authorize:()=>true,now});
    const readiness=createOrganizerSetupReadinessService({setupDraftService:setup,repository:repositories.organizerSetupReadiness,
      authorize:()=>true,now,prerequisitesProvider:()=>({checks:[{id:'discord-workspace',label:'Discord',required:true,status:'not_applicable'}]})});
    const unexpected=()=>assert.fail('Discord call');
    const pilot=createPilotSetupService({opened,setup,readiness,discordEnabled:false,now,
      applicationReadiness:{getStatus:async()=>({ready:true})},checkAccess:unexpected,provisionWorkspace:unexpected});
    const {draft,revision}=await pilot.get(actor);
    assert.equal(draft.discord.server,'');
    assert.equal(draft.publish,false);
    Object.assign(draft,{name:'Local tournament',reader:false,metric:'kills'});
    const saved=await pilot.save(actor,{revision,draft});
    assert.deepEqual(saved.issues,[]);
    const result=await pilot.start(actor,{revision:saved.revision,reviewKey:saved.reviewKey});
    assert.equal(result.event.status,'active');
    assert.equal(opened.db.prepare('SELECT count(*) n FROM discord_publications').get().n,0);
  } finally {opened.close();}
});


test('custom HTTPS port survives restart and still requires external verification',async t=>{
  const {dataDir}=await fixture(t);
  const urls=[];
  const options={dataDir,port:0,resolveLocalActor:async()=>({role:'administrator',identity:'test'}),
    participantGatewayFetchImpl:async(url,init)=>{ urls.push([url,init.redirect]); throw Error('unreachable'); }};
  const publicUrl='https://reader.example.test:8443';
  for(const restart of [false,true]){
    const app=await startLocalServer(options);
    try {
      const req=await connect(app);
      const settings = await (await req('communication-mode')).json();
      assert.equal(settings.activeMode, 'hybrid');
      assert.equal(settings.revision, 1);
      if(!restart){
        for(const invalid of ['http://invalid.test','https://localhost:8443','https://127.0.0.1:8443','https://[::1]:8443','https://viewer.test:0','https://name@viewer.test:8443','https://viewer.test:8443/admin']){
          assert.equal((await req('participant-gateway/configure-route',{publicUrl:invalid,custom:true})).status,400);
        }
        assert.equal((await req('participant-gateway/configure-route',{publicUrl})).status,400);
        assert.equal((await req('participant-gateway/configure-route',{publicUrl,custom:true})).status,200);
      }
      const status=await (await req('participant-gateway/verify-route',{})).json();
      assert.equal(status.routeHost,'reader.example.test:8443');
      assert.notEqual(status.routeState,'ready');
    } finally {await app.close();}
  }
  assert.deepEqual(urls,Array(2).fill([publicUrl+'/healthz','error']));
});

test('offline synchronization holds on restart until an administrator approves the unchanged destination revision',async t=>{
  const {dataDir}=await fixture(t);
  const opened=openDatabase({dataDir});
  const start=()=>startLocalServer({opened,dataDir,port:0,resolveLocalActor:async()=>({role:'administrator',identity:'test'})});
  await writeFile(join(dataDir,'communication-mode.json'),JSON.stringify({version:1,revision:1,mode:'offline'}));
  let app=await start();
  try{
    let req=await connect(app);
    const next=await (await req('communication-mode',{revision:1,mode:'tunnel'})).json();
    assert.equal(next.review.approved,false);
    await app.close();app=await start();req=await connect(app);
    const held=await (await req('communication-mode')).json();
    assert.equal(held.activeMode,'offline');
    assert.equal((await req('participant-gateway/verify-route',{})).status,409);
    assert.equal((await req('communication-mode',{approveDigest:'wrong'})).status,409);
    const approved=await (await req('communication-mode',{approveDigest:held.review.digest})).json();
    assert.equal(approved.review.approved,true);
    const changed=await (await req('communication-mode',{mode:'hybrid',revision:2})).json();
    assert.equal(changed.review.approved,false);
    await app.close();app=await start();req=await connect(app);
    assert.equal((await (await req('communication-mode')).json()).activeMode,'offline');
    assert.equal((await req('communication-mode',{approveDigest:changed.review.digest})).status,200);
    await app.close();app=await start();req=await connect(app);
    assert.equal((await (await req('communication-mode')).json()).activeMode,'hybrid');
  }finally{await app.close();opened.close();}
});

test('upgrade detects a legacy publication and saved tunnel once, then preserves an explicit offline choice',async t=>{
  const {dataDir}=await fixture(t);
  const opened=openDatabase({dataDir});
  const {db}=opened;
  const at=new Date().toISOString();
  const start=()=>startLocalServer({opened,dataDir,port:0,resolveLocalActor:async()=>({role:'administrator',identity:'test'})});
  let app;
  try{
    db.prepare("INSERT INTO scoring_rule_sets(rule_set_id,version,source_authority_ref,source_sha256,status) VALUES('rules','test','fixture',?,'draft')").run('a'.repeat(64));
    db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES('legacy','LEGACY','Synthetic','pilot','UTC','active','test','rules',?,?)").run(at,at);
    const target={eventId:'legacy',publicationId:'previous',channelId:'22345678901234567',purpose:'standings'};
    opened.repositories.publicationOutbox.configureDiscordPublication(target);
    const route={schemaVersion:1,publicUrl:'https://reader.example.test:8443',custom:true};
    await writeFile(join(dataDir,'participant-gateway-route.json'),JSON.stringify(route));
    app=await start();
    let req=await connect(app);
    const state=await (await req('communication-mode')).json();
    assert.equal(state.activeMode,'hybrid');
    assert.equal((await req('communication-mode',{mode:'offline',revision:state.revision})).status,200);
    await app.close();app=await start();req=await connect(app);
    const offline=await (await req('communication-mode')).json();
    assert.equal(offline.activeMode,'offline');
    const online=await (await req('communication-mode',{mode:'hybrid',revision:offline.revision})).json();
    assert.equal(online.review.origin,route.publicUrl);
    assert.equal(online.review.targets[0].destination,target.channelId);
    db.prepare("UPDATE discord_publications SET source_version=source_version+1 WHERE publication_id='previous'").run();
    assert.equal((await req('communication-mode',{approveDigest:online.review.digest})).status,409);
    assert.equal((await (await req('communication-mode')).json()).review.approved,false);
  }finally{await app?.close();opened.close();}
});

test('0107 to 0109 makes a readable backup and preserves the legacy participant and mode',async t=>{
  const {dataDir}=await fixture(t);
  await mkdir(join(dataDir,'db'));
  const prior=new DatabaseSync(join(dataDir,'db','dwbot.sqlite3'));
  const directory=new URL('../src/persistence/migrations/',import.meta.url);
  const at=new Date().toISOString();
  try{
    prior.exec('PRAGMA foreign_keys=ON');
    for(const name of (await readdir(directory)).sort()){
      if(!/^\d{4}_.*\.sql$/.test(name)||name.slice(0,4)>'0107')continue;
      const sql=(await readFile(new URL(name,directory),'utf8')).replace(/^\uFEFF/,'');
      prior.exec('BEGIN IMMEDIATE');
      prior.exec(sql);
      prior.prepare('INSERT INTO schema_migrations(migration_id,checksum,applied_at,migration_tool_version) VALUES(?,?,?,?)')
        .run(name.slice(0,4),createHash('sha256').update(sql).digest('hex'),at,'0.1.0');
      prior.exec('COMMIT');
    }
    prior.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES('legacy','pilot:legacy:1','Synthetic prior',?,?)").run(at,at);
  }finally{prior.close();}
  const mode=JSON.stringify({version:1,mode:'tunnel',revision:4});
  await writeFile(join(dataDir,'communication-mode.json'),mode);
  const opened=openDatabase({dataDir});
  try{
    assert.ok(opened.migrationBackupPath);
    const backup=new DatabaseSync(opened.migrationBackupPath,{readOnly:true});
    try{
      for(const db of [backup,opened.db]){
        assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
        assert.equal(db.prepare("SELECT display_name FROM participants WHERE participant_id='legacy'").get().display_name,'Synthetic prior');
      }
      assert.equal(backup.prepare('SELECT MAX(migration_id) AS id FROM schema_migrations').get().id,'0107');
      assert.equal(opened.db.prepare("SELECT COUNT(*) n FROM schema_migrations WHERE migration_id='0109'").get().n,1);
      assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM reader_messages').get().n,0);
      assert.equal(await readFile(join(dataDir,'communication-mode.json'),'utf8'),mode);
    }finally{backup.close();}
  }finally{opened.close();}
});
