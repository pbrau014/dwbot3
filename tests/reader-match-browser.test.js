import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {matchEvent} from './helpers/reader-match-event.js';
import {createParticipantReadOnlyGateway} from '../src/application/participant-read-only-gateway.js';
import {createSignedPublicSnapshot} from '../src/feed/signed-public-snapshot.js';
import {startParticipantReadOnlyGatewayServer} from '../src/runtime/participant-read-only-gateway-server.js';
import {startParticipantViewer} from '../src/participant-viewer/server.js';
import {createPublicTournamentProjectionService} from '../src/application/public-tournament-projection.js';
import {createReaderMatchReports} from '../src/application/reader-match-reports.js';
import {createRoundCalculationService} from '../src/application/round-calculation.js';

const browser=process.env.DWBOT_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
].find(existsSync);

async function drive(installed) {
  const el=id=>document.getElementById(id);
  const wait=async (check,stage)=>{
    for(let i=0;i<250;i++) {
      if(check()) return;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    throw Error(stage+' (visible controls: '+[...el('reader-match').querySelectorAll('button')].map(n=>n.textContent).join('/')+')');
  };
  if(document.title!=='We should all be living into our hundreds!!!')throw Error('Reader tab title');
  const entry=await (await fetch('/entry')).json();
  if (installed) {
    await new Promise(r=>setTimeout(r,300));
    el('event-code').value=entry.eventCode;
    el('viewer-code').value=entry.code;
    el('viewer-code').form.dispatchEvent(new Event('submit',{cancelable:true}));
    await wait(()=>el('reader-tab-submissions') && !el('reader-tab-submissions').disabled,'installed connect');
    el('reader-tab-submissions').click();
  } else {
    await wait(()=>el('connect').onsubmit,'hosted connect');
    el('event').value=entry.eventCode;
    el('code').value=entry.code;
    await el('connect').onsubmit({preventDefault(){}});
  }
  await wait(()=>el('match-value-damage'),'report form');
  if(installed)el('reader-tab-submissions').click();
  const root=el('reader-match');
  const find=text=>[...root.querySelectorAll('button')].find(node=>node.textContent===text);
  const click=text=>{const b=find(text);if (!b) throw Error('Missing '+text+' during '+(root.querySelector('[role=status]')?.textContent?.split(' · ')[0]||'refresh'));b.click();};
  const set=(id,value,type='input')=>{
    el(id).value=String(value);el(id).dispatchEvent(new Event(type,{bubbles:true}));
  };
  if(!root.getClientRects().length)throw Error('hidden report');
  Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
  set('match-arena','2092681662513669');
  const data=new DataTransfer();
  data.items.add(new File(["private-sentinel\n[SysMessagesFactory] Got message: {'type':'BattleResults','data':{'arenaUniqueID':2092681662513669,'damage':37194,'shipsKilled':1,'account':'private-sentinel'}}"],'python_4.log'));
  el('match-log').files=data.files;
  await el('match-log').onchange();
  if(el('match-value-damage').value!=='37194'||el('match-value-kills').value!=='1')throw Error('prefill');
  set('match-value-damage',40000);set('match-value-kills',0);
  set('match-outcome',installed?'loss':'win','change');
  click('Review match');
  if(!root.textContent.includes('37194')||!root.textContent.includes('40000'))throw Error('correction preview');
  click('Accept and Send');
  await wait(()=>find('Cancel and reopen draft'),'offline queue');
  click('Cancel and reopen draft');
  if(el('match-value-kills').value!=='0'||el('match-value-damage').value!=='40000')throw Error('reopen');
  if(JSON.stringify(localStorage).includes('private-sentinel'))throw Error('privacy');
  click('Review match');
  const check=await (await fetch('/before')).text();
  if(check!=='empty')throw Error('premature');
  click('Accept and Send');
  function reconnect() {
    Object.defineProperty(navigator,'onLine',{configurable:true,value:true});
    window.dispatchEvent(new Event('online'));
  }
  if (installed) reconnect();
  else click('Check delivery'); // Loopback can work even when Windows reports offline.
  await wait(()=>document.body.dataset.lost==='yes','response was suppressed');
  if (!installed) reconnect();
  // The installed helper can reconcile automatically on its next heartbeat.
  await wait(()=>find('Check delivery')||find('Review a correction'),'receipt recovery');
  if (find('Cancel and reopen draft')) throw Error('unsafe cancellation');
  if (find('Check delivery')) click('Check delivery');
  await wait(()=>root.textContent.includes('Received ·'),'receipt');
  click('Review a correction');
  const correction=el(installed?'direct-correct-record':'correct-record');
  if(!correction.value || !correction.getClientRects().length)throw Error('correction link');
  await fetch('/show-request');
  const inbox=el(installed?'direct-inbox':'messages');
  inbox.open=true;
  el(installed?'direct-refresh':'read-messages').click();
  const evidenceButton=()=>[...inbox.querySelectorAll('button')].find(b=>b.textContent.startsWith('Prepare ')&&b.textContent.includes('Round 1'));
  await wait(evidenceButton,'open evidence request');
  await fetch('/resolve-request');
  evidenceButton().click();
  await wait(()=>!evidenceButton()&&inbox.textContent.includes('request has changed or is complete'),'reject stale evidence request');
  if (installed) {
    el('signout').click();
    await wait(()=>root.hidden&&!root.childElementCount,'signout clears the previous match');
  }
  document.body.dataset.match='passed';
}

test('hosted and installed Readers confirm two perspectives through loopback into one scored game',{skip:!browser,timeout:80000},async t=>{
  const {opened,clock,participants,actor,eventCode,eventId,game,close}=await matchEvent(t,{requiredMetrics:['kills']});
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const publicDer=publicKey.export({type:'spki',format:'der'});
  const keyId=createHash('sha256').update(publicDer).digest('hex').slice(0,24);
  const projection=createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection,clock});
  const reports=createReaderMatchReports(opened,clock);
  let sequence=0;
  let openRequest=false;
  const calls=[];
  const gateway=createParticipantReadOnlyGateway({
    eventsRepository:opened.repositories.events,projection,
    auditRepository:opened.repositories.adminAudit,
    signer:{sign:snapshot=>createSignedPublicSnapshot(snapshot,{privateKey,keyId,updateSequence:++sequence})},
    acceptReplaySubmission:()=>assert.fail('unexpected raw evidence'),
    getRouteStatus:()=>({state:'ready',routeState:'ready'}),
    readerMessages:{published(){return [];},async participant({participantId}){
      const submissionId=opened.db.prepare('SELECT submission_id FROM reader_match_reports WHERE event_id=? AND participant_id=?')
        .get(eventId,participantId)?.submission_id;
      return {appeals:[],messages:[],requests:openRequest && submissionId ?
        [{kind:'team_score',submissionId,gameId:game.game_id,round:1,game:1,field:'damage'}]:[]};
    }},
    readerReports:(context,data,authorize)=>{calls.push(data);return reports(context,data,authorize);}
  });
  const server=await startParticipantReadOnlyGatewayServer({gateway});
  t.after(()=>server.close());
  const anon=await fetch(server.baseUrl+'/v1/match-reports',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({eventCode})});
  assert.equal(anon.status,401);
  for(const installed of [false,true]) {
    const viewer=installed?await startParticipantViewer({eventCode,gatewayUrl:'https://reader.example.test',
      snapshotKeyId:keyId,snapshotPublicKeyPem:publicKey.export({type:'spki',format:'pem'}).toString(),
      fetchImpl:(url,init)=>fetch(server.baseUrl+new URL(url).pathname,init)}):null;
    if(viewer)t.after(()=>viewer.close());
    const invite=await gateway.issueInvite({actor,eventId,participantId:participants[Number(installed)].participantId});
    const origin=viewer?.origin??server.baseUrl;
    const finished=Promise.withResolvers();
    const before=calls.length;
    let lost=false;
    const requests=[];
    const proxy=createServer(async(req,res)=>{
      try{
        if(req.url==='/entry') {res.end(JSON.stringify({eventCode,code:invite.code}));return;}
        if(req.url==='/before') {res.end(calls.slice(before).some(c=>c.confirmed)?'sent':'empty');return;}
        if(req.url==='/show-request'){openRequest=true;res.end();return;}
        if(req.url==='/resolve-request'){openRequest=false;res.end();return;}
        if(req.url==='/done'){finished.resolve();res.end();return;}
        if(req.url==='/hold.js'){await finished.promise;res.writeHead(200,{'content-type':'application/javascript'}).end();return;}
        const headers={...req.headers};delete headers.host;delete headers['accept-encoding'];
        if(headers.origin)headers.origin=origin;
        const answer=await fetch(origin+req.url,{method:req.method,headers,...(req.method==='POST'?{body:req,duplex:'half'}:{})});
        let content=await answer.text();
        if (req.url.includes('match-reports') || req.url.startsWith('/api/snapshot')) {
          const info=JSON.parse(content);
          requests.push([req.url.split('?')[0],answer.status,info.error??info.status??info.matches?.[0]?.state,
            info.viewerSessionActive,info.replayUploadAvailable]);
        }
        if(req.url.endsWith('match-reports')&&!lost && content.includes('"reportId"') && !content.includes('"matches"')){
          lost=true;res.writeHead(503,{'content-type':'application/json','x-test-lost':'1'}).end('{}');return;
        }
        if(req.url==='/viewer'||req.url==='/reader')content+='<script async src="/hold.js"></script>';
        if(req.url==='/viewer.js'||req.url==='/reader.js'){
          const shim='const originalFetch=window.fetch;window.fetch=async(...args)=>{const r=await originalFetch(...args);if(r.headers.get("x-test-lost"))setTimeout(()=>document.body.dataset.lost="yes",120);return r;};';
          content=shim+'\n'+content+'\n('+drive.toString()+')('+installed+').catch(e=>document.body.dataset.match=e.message).finally(()=>fetch("/done"));';
        }
        res.writeHead(answer.status,{'content-type':answer.headers.get('content-type')||'text/plain'}).end(content);
      }catch{res.writeHead(500).end();}
    });
    await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
    t.after(()=>{finished.resolve();proxy.close();});
    const profile=await mkdtemp(join(tmpdir(),'dwbot-match-reader-'));
    t.after(()=>rm(profile,{recursive:true,force:true,maxRetries:5}));
    const page=installed?'/viewer'+new URL(viewer.launchUrl).hash:'/reader#key='+encodeURIComponent(publicDer.toString('base64'));
    const {stdout}=await promisify(execFile)(browser,['--headless','--no-first-run','--disable-background-networking',
      '--disable-component-update','--disable-sync','--disable-extensions','--disable-gpu',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--user-data-dir='+profile,
      '--dump-dom','http://127.0.0.1:'+proxy.address().port+page],{timeout:30000,windowsHide:true})
      .catch(()=>{throw Error('Match Reader test did not finish');});
    assert.equal(stdout.match(/data-match="([^"]*)"/)?.[1],'passed',JSON.stringify({installed,lost,requests:requests.slice(-12),writes:calls.slice(before).filter(c=>c.confirmed).length}));
    assert.ok(lost);
    const submissions=calls.slice(before).filter(call=>call.confirmed);
    assert.equal(submissions.length,1);
    assert.deepEqual(submissions[0].values,[{id:'damage',value:40000,source:'participant_correction',original:37194},
      {id:'kills',value:0,source:'participant_correction',original:1}]);
    assert.doesNotMatch(JSON.stringify(calls),/private-sentinel|python_4|account|fileName|playerName/);
  }
  close();
  const result=await createRoundCalculationService({opened,now:clock}).calculate({eventId,roundNumber:game.round_number,actor});
  assert.equal(result.stored,true,JSON.stringify(result.blockers));
  assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM reader_match_reports').get().n,2);
});
