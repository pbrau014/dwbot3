import test from 'node:test';
import assert from 'node:assert/strict';
import { extractBattleMeasurements, extractScoreFromLog } from '../src/participant-viewer/log-score-extract.js';

const line = (battle, kills) =>
  `[SysMessagesFactory] Got message: {'type': 'BattleResults', 'data': {'arenaUniqueID': ${battle}L, 'account': 'private', 'machine': {'damage': 999}, 'damage': 123, 'shipsKilled': ${kills}}}\n`;

test('one local stream returns only supported battle measurements and rejects conflicts', async () => {
  let reads = 0;
  const file = new File([line(99, 2), line(42, 0)], 'python.log');
  const source = { name: file.name, size: file.size, stream() { reads++; return file.stream(); } };
  assert.equal(await extractScoreFromLog(source, ['damage'], '42'), null);
  assert.equal(await extractBattleMeasurements(source, ['42']), null);
  assert.equal(reads, 0);
  assert.deepEqual(await extractBattleMeasurements(source, '42'), { damage: 123, kills: 0 });
  assert.equal(reads, 1);
  await assert.rejects(extractBattleMeasurements(new File([file, line(42, 1)], 'python.log'), '42'),
    /conflicting scores/);
});

import {containsLog} from '../src/participant-viewer/match-request.js';
import {validateParticipantOperationEnvelope} from '../src/feed/participant-operation-relay.js';

test('copied log lines and paths cannot enter chat or a support reference',()=>{
  const request={schemaVersion:1,idempotencyKey:'reader-privacy-test-100',operationId:'send-tournament-chat'};
  for(const text of ['[BattleReplay] example','2026-12-10 10:30:01.123: [Engine] sample',
    'C:\\Games\\profile\\python_2.log','/home/example/profile/python.log','"arenaUniqueID":123']){
    assert.ok(containsLog(text));
    assert.throws(()=>validateParticipantOperationEnvelope({...request,payload:{message:text}}));
    assert.throws(()=>validateParticipantOperationEnvelope({...request,operationId:'submit-support-request',
      payload:{reference:text,message:'Please help',category:'technical'}}));
  }
  const message='Where do I select python.log for round 2?';
  assert.equal(validateParticipantOperationEnvelope({...request,payload:{message}}).payload.message,message);
});

import { inspectLog } from '../src/replay/post-match-watcher.js';

test('watcher keeps only typed battle values and ignores player identifiers', () => {
  const sample = name => inspectLog(Buffer.from([
    '2026-01-01 12:00:00.000: [BattleReplay] current battle arena info: ' +
      JSON.stringify({dateTime:'01.01.2026 12:00:00',mapName:'Polar',clientVersionFromExe:'1',playerVehicle:'ship',playerName:name,playerID:name}),
    "2026-01-01 12:00:01.000: [SysMessagesFactory] Got message: {'typeId': 5, 'data': {'arenaUniqueID': 42, 'damage': 123, 'shipsKilled': 0, 'account': '" + name + "'}}, builder: game.BattleResultsMessageBuilder;",
    ''
  ].join('\n')));
  const parsed = sample('private');
  assert.equal(parsed.matches.size,1);
  assert.deepEqual(parsed,sample('different'));
  assert.deepEqual([...parsed.arenas.get('42').measurements].map(s => JSON.parse(s)),[{damage:123},{kills:0}]);
});

test('replay JSON extraction requires matching typed battle results', async () => {
  const block = Buffer.from(JSON.stringify({type:'BattleResults',data:{arenaUniqueID:42,damage:123,shipsKilled:0,account:'private'}}));
  const header = Buffer.from('123234110100000000000000','hex');
  header.writeUInt32LE(block.length,8);
  const file = new File([header,block],'battle.wowsreplay');
  assert.deepEqual(await extractBattleMeasurements(file,'42'),{damage:123,kills:0});
  assert.equal(await extractBattleMeasurements(file,'43'),null);
  assert.equal(await extractBattleMeasurements(new File([header],'battle.wowsreplay'),'42'),null);
});

test('economic preview is battle scoped, distinct from Base XP and excluded from score submission', async () => {
  const items = [
    {subtype:'credits',amount:0},{subtype:'exp',amount:45},{subtype:'freeXP',amount:3},
    {subtype:'baseXP',amount:88},{subtype:'private',amount:789}
  ];
  const file = entries => new File(['[SysMessagesFactory] Got message: '+JSON.stringify({
    type:'BattleResults',data:{arenaUniqueID:42,damage:10,economicCurrency:entries,
      account:{economicCurrency:[{subtype:'credits',amount:9000}]}}
  })],'python_1.log');
  assert.deepEqual(await extractBattleMeasurements(file(items),'42'),{damage:10,credits:0,ship_xp:45,free_xp:3});
  assert.deepEqual(await extractBattleMeasurements(file([...items,items[0]]),'42'),{damage:10,ship_xp:45,free_xp:3});
  assert.equal(await extractBattleMeasurements(file(items),'41'),null);
  assert.deepEqual(await extractScoreFromLog(file(items),'damage','42'),{damage:10});
  const folder={getFileHandle:async()=>({getFile:async()=>new File([file(items)],'python.log')})};
  assert.deepEqual(await waitForBattleMeasurement(folder,'42','damage',new AbortController().signal,undefined,true),
    {damage:10,credits:0,ship_xp:45,free_xp:3});
});

import {METRIC_CATALOG} from '../src/scoring/metric-catalog.js';
import {waitForBattleMeasurement} from '../src/participant-viewer/log-score-extract.js';

test('opted-in rotation monitoring waits for readable results and rejects a conflicting copy',async()=>{
  const signal=new AbortController().signal;
  const missing=()=>{throw new DOMException('Missing','NotFoundError');};
  const requested=new Set();
  let current=0;
  const folder={getFileHandle:async name=>{
    requested.add(name);
    if(!['python.log','python_4.log'].includes(name))missing();
    return {getFile:async()=>{
      if(!current)throw new DOMException('Game is writing','NotReadableError');
      return new File([name==='python_4.log'?line(42,0):current===1?line(41,2):line(42,1)],name);
    }};
  }};
  const collect=()=>waitForBattleMeasurement(folder,'42','kills',signal,async()=>{current++;},true,{includeRotated:true,maxChecks:2});
  assert.deepEqual(await collect(),{damage:123,kills:0});
  assert.deepEqual([...requested],['python.log','python_1.log','python_2.log','python_3.log','python_4.log','python_5.log']);
  current++;
  await assert.rejects(collect(),/Conflicting/);
  await assert.rejects(waitForBattleMeasurement({getFileHandle:missing},'42','kills',signal,async()=>{},true,{maxChecks:2}),/timed out/);
});

import {sessionFolder} from '../src/participant-viewer/reader-match.js';

test('folder access is opt-in, session-scoped, revocable and cannot outlive a cancelled picker',async()=>{
  let picks=0,permission='granted';
  const opt=new EventTarget(),stop=new AbortController();
  const picker=sessionFolder(opt,async()=>({id:++picks,queryPermission:async()=>permission}));
  const next=(owner='first')=>picker.select(owner,stop.signal);
  assert.notEqual(await next(),await next());
  opt.checked=true;
  const first=await next();
  for(let i=0;i<40;i++)assert.equal(await next(),first);
  assert.equal(picks,3);
  permission='denied';
  await assert.rejects(next(),{name:'NotAllowedError'});
  assert.equal(opt.checked,false);
  permission='granted';
  opt.checked=true;
  const restored=await next();
  assert.notEqual(restored,first);
  assert.notEqual(await next('second'),restored);
  assert.equal(opt.checked,false);
  opt.checked=true;
  const pending=next();
  stop.abort();
  assert.equal(await pending,null);
  assert.equal((await picker.select('first',new AbortController().signal)).id,7);
});

test('forty consecutive previews ignore prior battles across rotations and interrupted reads',async()=>{
  let history=line(100,1);
  for(let i=1;i<=40;i++){
    let attempt=0;
    const next=line(100+i,i%5);
    const directory={getFileHandle:async name=>{
      if(name!=='python.log')throw new DOMException('Missing','NotFoundError');
      return {getFile:async()=>{
        if(attempt===1)throw new DOMException('Interrupted','NotReadableError');
        return new File([history,attempt===2?next:''],'python.log');
      }};
    }};
    const preview=await waitForBattleMeasurement(directory,'','kills',new AbortController().signal,
      async()=>{attempt++;},false,{includeRotated:true,maxChecks:3});
    assert.deepEqual(preview,{arenaId:String(100+i),kills:i%5});
    history=i%5===0?'':history+next;
  }
});

test('automatic collection skips existing battles, handles rotation, and never guesses between new results',async()=>{
  const monitor=async(...versions)=>{
    const controller=new AbortController();
    const folder={getFileHandle:async()=>({getFile:async()=>{
      const content=versions.shift();
      if(content===undefined)throw new Error('Unexpected poll');
      if(content===null)throw new DOMException('rotation','NotFoundError');
      return new File([content],'python.log');
    }})};
    return waitForBattleMeasurement(folder,'','kills',controller.signal,async()=>{});
  };
  const old=line(42,9), next=line('18446744073709551601',0);
  assert.deepEqual(await monitor(old,null,next.slice(0,-5),next),{arenaId:'18446744073709551601',kills:0});
  await assert.rejects(monitor(old,next+line(44,1)),/Multiple new battles/);
  await assert.rejects(monitor(old,line(44,1)+line(44,2)),/Conflicting/);
});

test('installed Reader watches only python.log and returns only the selected metric until cancelled',async()=>{
  const stop=new AbortController();
  let attempts=0;
  const directory={async getFileHandle(name){
    assert.equal(name,'python.log');
    if(!attempts++)throw new DOMException('Waiting','NotFoundError');
    return {getFile:async()=>new File(['private-path\n',line(42,0)],name)};
  }};
  const found=await waitForBattleMeasurement(directory,'42','kills',stop.signal,async()=>{});
  assert.deepEqual(found,{kills:0});
  assert.equal(attempts,2);
  await assert.rejects(waitForBattleMeasurement(directory,'42','credits',stop.signal));
  assert.equal(await waitForBattleMeasurement(directory,'43','damage',stop.signal,async()=>stop.abort()),null);
  assert.equal(attempts,3);
});

import {measurementLabels} from '../src/participant-viewer/log-score-extract.js';
test('every catalog measurement has an explicit Reader scoring boundary',async()=>{
  const catalog=METRIC_CATALOG;
  assert.equal(new Set(catalog.map(row=>row.id)).size,58);
  const automatic=catalog.filter(row=>row.sourceType==='python_log' && row.scoreEligible).map(row=>row.id).sort();
  assert.deepEqual(automatic,['damage','kills']);
  assert.deepEqual(Object.keys(measurementLabels).sort(),['credits','damage','free_xp','kills','ship_xp']);
  const log=new File([line(42,0)],'python.log');
  for(const {id} of catalog){
    const result=await extractScoreFromLog(log,id,'42');
    assert.deepEqual(result,id==='damage'?{damage:123}:id==='kills'?{kills:0}:null,id);
  }
});

test('unrelated nested identifiers and account fields never become measurements',async()=>{
  const record=line(42,0).replace("'account': 'private'", "'accLeveling': {'damage': 98765, 'account': 'hidden'}, 'machineId': 981, 'playerID': 7722");
  assert.deepEqual(await extractBattleMeasurements(new File([record],'python_2.log'),'42'),{damage:123,kills:0});
});

test('supplemental preview respects organizer fields and never substitutes Ship XP for Base XP',async()=>{
  const {allowedClaimPreview}=await import('../src/participant-viewer/log-score-extract.js');
  const values={credits:0,free_xp:13,ship_xp:451,damage:99,kills:1,account:123,base_xp:100};
  assert.deepEqual(allowedClaimPreview(values,new Set(['credits','ship_xp','freeXp','base_xp','account'])),
    {credits:0,ship_xp:451,freeXp:13});
  assert.deepEqual(allowedClaimPreview({damage:-1,kills:1.5},new Set(['damage','kills'])),{});
});

test('clearing a Reader session invalidates pending permission checks even after re-enrollment',async()=>{
  const opt=new EventTarget(),signal=new AbortController().signal;
  let resolve;
  const old={queryPermission:()=>new Promise(done=>{resolve=done;})};
  const fresh={queryPermission:async()=>{throw new Error('lost permission');}};
  const handles=[old,fresh];
  const picker=sessionFolder(opt,async()=>handles.shift());
  opt.checked=true;
  await picker.select('old',signal);
  const pending=picker.select('old',signal);
  picker.clear();
  opt.checked=true;
  assert.equal(await picker.select('new',signal),fresh);
  resolve('granted');
  assert.equal(await pending,null);
  await assert.rejects(picker.select('new',signal),/lost permission/);
  assert.equal(opt.checked,false);
});
