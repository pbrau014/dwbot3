import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp,mkdir,realpath,rm,writeFile,readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';

test('only the local organizer opens the existing replay archive and manages evening readiness',async()=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'dwbot-activity-'));
  const opened=openDatabase({dataDir}),launched=[];
  let app;
  try{
    const now=new Date().toISOString();
    opened.db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES('test','TEST','Sample','pilot','UTC','draft','test',?,?)").run(now,now);
    app=await startLocalServer({opened,dataDir,env:{},resolveLocalActor:async()=>({identity:'windows:'+os.userInfo().username,role:'administrator'}),
      openArchiveFolder:folder=>launched.push(folder)});
    const headers={origin:app.origin,'content-type':'application/json'};
    const post=(url,body)=>fetch(app.origin+url,{method:'POST',headers,body:JSON.stringify(body)});
    const archive='/api/admin/open-replay-archive',activity='/api/events/test/activity';
    assert.equal((await post(archive,{})).status,403);
    assert.equal((await fetch(app.origin+activity)).status,403);
    const login=await post('/api/session',{launchToken:app.launchToken});
    assert.equal(login.status,201);
    headers['x-dwbot-session-token']=(await login.json()).sessionToken;
    const action=await fetch(app.origin+activity,{headers});
    const result=await action.json();
    assert.equal(action.status,200,JSON.stringify(result));
    assert.equal(result.final.canPublish,false);
    assert.ok(result.items.some(item=>item.code==='no_schedule'));
    assert.equal(new Set(result.items.map(item=>item.id)).size,result.items.length);
    assert.equal((await post(activity,{action:'finish',night:'unplayed',revision:'stale',confirmed:true})).status,409);
    assert.equal((await post(activity,{action:'publish',revision:result.final.revision,confirmed:true})).status,409);
    assert.equal((await post(activity,{action:'publish',revision:result.final.revision,confirmed:false})).status,400);
    assert.equal((await post(archive,{path:dataDir})).status,400);
    assert.deepEqual(await (await post(archive,{})).json(),{opened:false,reason:'archive_missing'});
    assert.deepEqual(launched,[]);
    const directory=path.join(dataDir,'archived_replays');
    await mkdir(directory);await writeFile(path.join(directory,'synthetic.wowsreplay'),'fixture');
    assert.deepEqual(await (await post(archive,{})).json(),{opened:true});
    assert.deepEqual(launched,[await realpath(directory)]);
    assert.equal((await fetch(app.origin+'/assets/tournament-activity.js')).status,200);
  }finally{await app?.close();opened.close();await rm(dataDir,{recursive:true,force:true});}
});

const browser=process.env.DWBOT_TEST_BROWSER||['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
test('Activity rechecks a stale item before navigation and asks before closing or publishing',{skip:!browser},async()=>{
  const profile=await mkdtemp(path.join(os.tmpdir(),'dwbot-activity-browser-'));
  const source=await readFile(new URL('../src/ui/tournament-activity.js',import.meta.url));
  const server=createServer((req,res)=>{
    if(req.url==='/activity.js'){res.writeHead(200,{'content-type':'text/javascript'}).end(source);return;}
    res.writeHead(200,{'content-type':'text/html'}).end(`<main id="live"></main><section id="activity"></section>
      <input id="field"><script type="module">
      import {installTournamentActivity} from '/activity.js';
      const state={at:'2026-12-03T12:00:00.000Z',event:{id:'a',name:'Test',timezone:'UTC'},reader:'ready',discord:'retrying',
       roster:[],decisions:[],items:[{id:'a-1',control:'evidence',label:'Check the score'},{id:'a-2',waiting:true,label:'Awaiting result'}],
       nights:[{night:'One',live:true,revision:'old',schedule:[],summaries:[],canFinish:false}],
       final:{standings:[],pendingRounds:[],destinations:{reader:true,discord:[]}}};
      const posts=[];
      let opened=0;
      const ui=installTournamentActivity({panel:document.getElementById('activity'),live:document.getElementById('live'),eventId:()=>'a',
       onPanel(){},openControl(){opened++;return document.getElementById('field')},
       async requestJson(url,options){
        if(options?.method==='POST'){
          const body=JSON.parse(options.body);
          if(!body.confirmed)throw Error();
          posts.push(body.action);
          state.nights[0].canFinish=false;
          state.final.canPublish=body.action==='finish';state.final.revision='current';
        }
        return structuredClone(state);
       }});
      const button=text=>[...document.querySelectorAll('button')].find(b=>b.textContent===text);
      const settle=()=>new Promise(resolve=>setTimeout(resolve,5));
      await ui.refresh();
      if(button('Finish Evening')||button('Publish Final Results')||!document.body.innerText.includes('Waiting on participant (1)'))throw Error();
      state.items.shift();button('Review').click();await settle();
      if(opened!==0||!document.body.innerText.includes('Already resolved'))throw Error();
      button('Review').click();await settle();
      if(opened!==1||document.activeElement.id!=='field')throw Error();
      state.items=[];state.nights[0].canFinish=true;await ui.refresh();
      window.confirm=()=>false;button('Finish Evening').click();await settle();if(posts.length)throw Error();
      window.confirm=()=>true;button('Finish Evening').click();await settle();
      button('Publish Final Results').click();await settle();
      if(posts.join(',')==='finish,publish')document.body.dataset.passed='yes';
      </script>`);
  });
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const {stdout}=await promisify(execFile)(browser,['--headless','--disable-background-networking','--disable-extensions',
      '--no-first-run','--disable-sync','--disable-gpu','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--user-data-dir='+profile,'--virtual-time-budget=3000','--dump-dom','http://127.0.0.1:'+server.address().port+'/'],
      {windowsHide:true,timeout:30000});
    assert.match(stdout,/data-passed="yes"/);
  }finally{server.close();await rm(profile,{recursive:true,force:true,maxRetries:3});}
});
