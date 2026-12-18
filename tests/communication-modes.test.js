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
