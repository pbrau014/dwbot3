import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {applyHistoricalSchema} from './helpers/historical-schema.js';
import {copyFile,mkdir,readFile} from 'node:fs/promises';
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
    assert.ok([401,403].includes((await fetch(app.origin+'/api/setup/pilot/rulebooks/pilot')).status));
    assert.equal((await req('pilot/rulebooks/unknown')).status,404);
    assert.equal((await req('pilot/rulebooks/season',{})).status,405);
    const pilotText=await (await req('pilot/rulebooks/pilot')).json();
    const seasonText=await (await req('pilot/rulebooks/season')).json();
    assert.equal(pilotText.title,'Pilot Event');
    assert.equal(seasonText.title,'Full Season');
    assert.notDeepEqual(pilotText.paragraphs,seasonText.paragraphs);
    const readiness=await (await req('application-readiness')).json();
    const checks=readiness.checks.filter(item=>item.id.startsWith('discord-'));
    assert.equal(checks.length,3);
    assert.ok(checks.every(item=>item.status==='not_applicable'));
    assert.deepEqual(calls.filter(k=>/discord|webhook|network/.test(k)),[]);
  } finally {await app.close();}
});

import {communicationResume} from '../src/runtime/communication-resume.js';

test('fresh organizer processes cover every mode pair with network and credential guards',async t=>{
  const {dataDir}=await fixture(t);
  const sequence='00102031121322330'.split('').map(index=>COMMUNICATION_MODES[index]);
  assert.equal(new Set(sequence.slice(1).map((mode,i)=>sequence[i]+'-'+mode)).size,16);
  await writeFile(join(dataDir,'communication-mode.json'),JSON.stringify({version:1,revision:1,mode:sequence[0]}));
  const source=`
    import assert from 'node:assert/strict';
    import {Socket} from 'node:net';
    const [dataDir,mode,next,revision]=process.argv.slice(1);
    const attempts=[];
    const connectSocket=Socket.prototype.connect;
    Socket.prototype.connect=function(...args){
      const options=Array.isArray(args[0])?args[0][0]:args[0];
      if(!['127.0.0.1','::1'].includes(options?.host)){
        attempts.push('nonlocal socket');throw Error('Nonlocal socket');
      }
      return connectSocket.apply(this,args);
    };
    const {startLocalServer}=await import('./src/runtime/http-server.js');
    const {openDatabase}=await import('./src/persistence/database.js');
    const {communicationPolicy}=await import('./src/domain/communication-mode.js');
    const connect=${connect.toString()};
    const opened=openDatabase({dataDir});
    const store={async has(key){await this.get(key);return false;},async delete(){throw Error("Unexpected delete");},async get(key){if(/discord|webhook/.test(key)&&!communicationPolicy(mode).discord)attempts.push('credential');return null;},async set(){}};
    const app=await startLocalServer({opened,dataDir,port:0,credentialStore:store,publicationCredentialStore:store,
      resolveLocalActor:async()=>({role:'administrator',identity:'fixture'}),
      env:{DWBOT_ENABLE_DISCORD_VIEWER_GATEWAY:'1',DWBOT_ENABLE_DISCORD_REPLAY_INTAKE:'1',DWBOT_TEST_MODE:'1'},
      fetchImpl:async()=>{attempts.push('network');throw Error('Unexpected request');}});
    try{
      const req=await connect(app);
      const current=await (await req('communication-mode')).json();
      assert.equal(current.activeMode,mode);
      assert.equal(current.revision,Number(revision));
      if(!communicationPolicy(mode).discord)assert.equal((await req('discord-workspace')).status,409);
      if(!communicationPolicy(mode).tunnel)assert.equal((await req('participant-gateway/verify-route',{})).status,409);
      if(next){
        const result=await (await req('communication-mode',{mode:next,revision:current.revision})).json();
        assert.equal(result.mode,next);
        if(mode==='offline'&&next!=='offline'){
          const approved=await (await req('communication-mode',{approveDigest:result.review.digest})).json();
          assert.equal(approved.review.approved,true);
        }
      }
    }finally{await app.close();opened.close();}
    assert.deepEqual(attempts,[]);
  `;
  for(const [i,mode] of sequence.entries()){
    execFileSync(process.execPath,['--input-type=module','-e',source,dataDir,mode,sequence[i+1]||'',String(i+1)],
      {timeout:60000,windowsHide:true,stdio:['ignore','pipe','pipe']});
  }
});

test('all sixteen restarts preserve roster, submissions and conversation and reject stale offline review',async t=>{
  const {dataDir,open}=await fixture(t);
  const opened=openDatabase({dataDir});
  try {
  const {db}=opened;
  const at=new Date().toISOString();
  db.prepare("INSERT INTO scoring_rule_sets(rule_set_id,version,source_authority_ref,source_sha256,status) VALUES('rules','test','fixture',?,'draft')").run('a'.repeat(64));
  db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES('e','SYN','Synthetic','pilot','UTC','active','test','rules',?,?)").run(at,at);
  db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES('p','pilot:e:p','Captain',?,?,'active')").run(at,at);
  db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e','p','captain',?)").run(at);
  db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES('s','e','p','synthetic-mode-key','received',?)").run(at);
  db.prepare("INSERT INTO reader_messages(event_id,participant_id,kind,content,retry_key,created_at) VALUES('e','p','support','Private fixture','fixture-retry-key',?)").run(at);
  const boot=async mode=>{
    const current=await open();
    await current.save({mode,revision:current.active.revision});
    const settings=await open();
    assert.equal(settings.active.mode,mode);
    const resume=()=>communicationResume({opened,settings,publicOrigin:'https://example.test'});
    let gate=resume();
    if(gate.held){
      const actor={role:'administrator',identity:'fixture'};
      const {review}=await gate.describe();
      assert.doesNotMatch(JSON.stringify(review),/Private fixture/);
      await gate.approve(actor,review.digest);
      db.prepare("UPDATE submissions SET status=CASE status WHEN 'received' THEN 'queued' ELSE 'received' END WHERE submission_id='s'").run();
      gate=resume();
      assert.equal(gate.held,true);
      await assert.rejects(gate.approve(actor,review.digest),{status:409});
      await gate.approve(actor,(await gate.describe()).review.digest);
      assert.equal(resume().held,false);
    }
    assert.equal(db.prepare("SELECT content FROM reader_messages JOIN submissions USING(event_id,participant_id) JOIN event_participants USING(event_id,participant_id) WHERE submission_id='s'").get().content,'Private fixture');
  };
  for(const from of COMMUNICATION_MODES)for(const to of COMMUNICATION_MODES){await boot(from);await boot(to);}
  } finally {opened.close();}
});

for(const metric of ['kills','spotting_damage']) test('pilot starts with '+metric+' without provisioning a guild or publishing to Discord',async t=>{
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
    const initial=await pilot.get(actor);
    const {draft,revision}=initial;
    assert.equal(draft.rulebook,'pilot');
    assert.equal(pilot.readRulebook('unknown'),null);
    await assert.rejects(pilot.save(actor,{revision,draft:{...draft,rulebook:'unknown'}}),/pilot_invalid_draft/);
    draft.rulebook='season';
    assert.equal(draft.discord.server,'');
    assert.equal(draft.publish,false);
    assert.equal(initial.discordEnabled,false);
    const storedDraft=()=>JSON.parse(opened.db.prepare('SELECT draft_json FROM pilot_setup ORDER BY id DESC LIMIT 1').get().draft_json);
    const previous=storedDraft();
    draft.extra.no_show_restart_faults='';
    const incomplete=await pilot.save(actor,{revision,draft});
    assert.ok(incomplete.issues.some(issue=>issue.field==='no_show_restart_faults'));
    assert.equal(incomplete.draft.extra.no_show_restart_faults,'');
    assert.equal(storedDraft().publish,previous.publish);
    draft.extra.no_show_restart_faults='Contact the organizer about restart requests.';
    const readerReview=await pilot.save(actor,{revision:incomplete.revision,draft});
    assert.deepEqual(readerReview.issues,[]);
    assert.equal(readerReview.artifacts.rulePackage.evidenceCollectionPolicy.pairedReplayLogUploadSupported,false);
    assert.equal(readerReview.artifacts.rulePackage.evidenceCollectionPolicy.independentReplayLogUploadSupported,false);
    assert.equal(storedDraft().extra.signed_update_publish_location.choiceId,previous.extra.signed_update_publish_location.choiceId);
    Object.assign(draft,{name:'Local tournament',reader:false,metric});
    if (metric==='spotting_damage') {
      draft.perGameEvidence=true;
      draft.gameEvidence={python_log:'optional'};
      draft.requiredMetrics=['fires'];
      draft.pool=1200;
      for (const invalid of [['fires','fires'],['unknown'],['capture_points']]) {
        await assert.rejects(pilot.save(actor,{revision:readerReview.revision,draft:{...draft,requiredMetrics:invalid}}),/pilot_invalid_draft/);
      }
    }
    const saved=await pilot.save(actor,{revision:readerReview.revision,draft});
    assert.deepEqual(saved.issues,[]);
    const result=await pilot.start(actor,{revision:saved.revision,reviewKey:saved.reviewKey});
    assert.equal(result.event.status,'active');
    assert.equal(result.event.game.metric,metric);
    assert.equal(result.event.rulebook,'season');
    assert.equal(result.event.rulebookSha256,pilot.readRulebook('season').sourceSha256);
    assert.equal((await pilot.get(actor)).event.rulebook,'season');
    const {answers}=JSON.parse(opened.db.prepare('SELECT accepted_json FROM pilot_setup ORDER BY id DESC LIMIT 1').get().accepted_json);
    if (metric==='spotting_damage') {
      assert.equal(answers.score_damage_pool,1200);
      assert.equal(answers.metric_collection_policy.defaults.fires,'required');
      assert.equal(answers.metric_collection_policy.defaults.damage,'optional');
      assert.equal(storedDraft().metricSettings.spotting_damage.pool,1200);
    }
    assert.doesNotMatch(answers.evidence_policy,/in Discord/);
    assert.doesNotMatch(answers.viewer_hosting_details||'',/Discord provides/);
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

for(const source of ['0107','0109','0110','0111'])test(source+' to 0112 preserves populated data through backup, restart and restore',async t=>{
  const {dataDir}=await fixture(t);
  await mkdir(join(dataDir,'db'));
  const prior=new DatabaseSync(join(dataDir,'db','dwbot.sqlite3'));
  const at=new Date().toISOString();
  try{
    await applyHistoricalSchema(prior,source,at);
    prior.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES('legacy','pilot:legacy:1','Synthetic prior',?,?)").run(at,at);
    prior.prepare("INSERT INTO scoring_rule_sets(rule_set_id,version,source_authority_ref,source_sha256,status) VALUES('rules','test','fixture',?,'draft')").run('a'.repeat(64));
    prior.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES('e','SYN','Synthetic','pilot','UTC','active','test','rules',?,?)").run(at,at);
    prior.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES('p','pilot:e:p','Captain',?,?,'active')").run(at,at);
    prior.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e','p','captain',?)").run(at);
    prior.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES('s','e','p','synthetic-mode-key','received',?)").run(at);
    prior.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e','legacy','captain',?)").run(at);
    prior.prepare("INSERT INTO score_results(score_result_id,event_id,submission_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES('result','e','s','rules','fixture',?,'{}',2500000,?)").run('b'.repeat(64),at);
    if(source==='0109')prior.prepare("INSERT INTO reader_result_posts(event_id,result_hash,posted_at) VALUES('e',?,?)").run('c'.repeat(64),at);
    prior.prepare("INSERT INTO discord_publications(publication_id,event_id,channel_id,purpose,visibility,source_version,created_at,updated_at) VALUES('pub','e',?,'standings','public',2,?,?)").run('1'.repeat(18),at,at);
    prior.prepare("INSERT INTO discord_publication_outbox(outbox_id,publication_id,event_id,source_version,idempotency_key,state,next_attempt_at,created_at) VALUES('out','pub','e',2,'fixture-queued','queued',?,?)").run(at,at);
  }finally{prior.close();}
  const dbFile=join(dataDir,'db','dwbot.sqlite3');
  const capture=async label=>{
    const file=join(dataDir,label+'.sqlite3');
    await copyFile(dbFile,file);
    return file;
  };
  const original=await capture('original');
  function verifyRows(db){
    assert.equal(db.prepare('SELECT COUNT(*) n FROM event_participants').get().n,2);
    assert.equal(db.prepare("SELECT score_total_microunits n FROM score_results JOIN submissions USING(submission_id) WHERE submissions.participant_id='p'").get().n,2500000);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM discord_publication_outbox WHERE state='queued' AND source_version=2 AND attempt_count=0").get().n,1);
  }
  const mode=JSON.stringify({version:1,mode:'tunnel',revision:4});
  await writeFile(join(dataDir,'communication-mode.json'),mode);
  const opened=openDatabase({dataDir});
  try{
    assert.ok(opened.migrationBackupPath);
    const backup=new DatabaseSync(opened.migrationBackupPath,{readOnly:true});
    try{
      for(const db of [backup,opened.db]){
        verifyRows(db);
        assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
        assert.equal(db.prepare("SELECT display_name FROM participants WHERE participant_id='legacy'").get().display_name,'Synthetic prior');
      }
      const ledger=db=>db.prepare('SELECT * FROM schema_migrations ORDER BY migration_id').all();
      assert.equal(ledger(backup).length,Number(source));
      assert.equal(opened.db.prepare("SELECT COUNT(*) n FROM pragma_table_info('reader_result_posts') WHERE name IN ('snapshot_sha256','snapshot_at')").get().n,2);
      assert.deepEqual(ledger(opened.db).slice(0,Number(source)),ledger(backup));
      for(const table of ['reader_messages','screenshot_receipt_aliases']){
        assert.equal(backup.prepare('SELECT COUNT(*) n FROM sqlite_master WHERE type=? AND name=?').get('table',table).n,source==='0107'?0:1);
        assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM '+table).get().n,0);
      }
      assert.equal(backup.prepare('SELECT MAX(migration_id) AS id FROM schema_migrations').get().id,source);
      assert.equal(opened.db.prepare("SELECT COUNT(*) n FROM schema_migrations WHERE migration_id='0109'").get().n,1);
      assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM reader_messages').get().n,0);
      assert.equal(await readFile(join(dataDir,'communication-mode.json'),'utf8'),mode);
    }finally{backup.close();}
  }finally{opened.close();}
  const upgrade=await capture('upgrade');
  const restarted=openDatabase({dataDir});
  try{
    assert.ok(!restarted.migrationBackupPath);
    verifyRows(restarted.db);
    assert.equal(restarted.db.prepare('SELECT COUNT(*) n FROM schema_migrations').get().n,112);
    assert.equal(restarted.db.prepare("SELECT COUNT(*) n FROM participants WHERE participant_id='legacy'").get().n,1);
    assert.equal(await readFile(join(dataDir,'communication-mode.json'),'utf8'),mode);
  }finally{restarted.close();}
  const repeat=await capture('repeat');
  const retained=await capture('retained');
  const restored=await fixture(t);
  const restoredDir=restored.dataDir;
  await mkdir(join(restoredDir,'db'));
  const restoredPath=join(restoredDir,'db','dwbot.sqlite3');
  await copyFile(opened.migrationBackupPath,restoredPath);
  const rollback=new DatabaseSync(restoredPath,{readOnly:true});
  try{
    verifyRows(rollback);
    assert.equal(rollback.prepare('SELECT COUNT(*) n FROM schema_migrations').get().n,Number(source));
    assert.deepEqual(rollback.prepare('PRAGMA foreign_key_check').all(),[]);
  }finally{rollback.close();}
  const {verifyUpgrade}=await import('../scripts/verify-communication-upgrade.mjs');
  const paths=[original,opened.migrationBackupPath,upgrade,repeat,retained,restoredPath];
  assert.equal(verifyUpgrade(paths).preserved,true);
  if(source==='0109'){
    for(const file of [upgrade,repeat,retained]){
      const snapshot=new DatabaseSync(file);
      try{snapshot.exec('INSERT INTO communication_resume(singleton) VALUES(1)');}finally{snapshot.close();}
    }
    assert.equal(verifyUpgrade(paths).preserved,true);
    function setApproval(value){
      const initialized=new DatabaseSync(upgrade);
      try{initialized.prepare('UPDATE communication_resume SET approved_by=?').run(value);}
      finally{initialized.close();}
    }
    setApproval('unexpected');
    assert.throws(()=>verifyUpgrade(paths),/communication_resume/);
    setApproval(null);
  }
  const changed=new DatabaseSync(retained);
  try{changed.exec('UPDATE score_results SET score_total_microunits=1');}finally{changed.close();}
  assert.throws(()=>verifyUpgrade(paths),/score_results/);
  const altered=new DatabaseSync(restoredPath);
  try{altered.exec("UPDATE events SET name='Unexpected change'");}finally{altered.close();}
  // Use intact migrated copies so this failure is specific to the rollback.
  await copyFile(repeat,retained);
  assert.throws(()=>verifyUpgrade(paths),/rollback differs/);
});
