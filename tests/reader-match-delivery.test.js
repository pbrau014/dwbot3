import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {matchStorage,prepareReport} from '../src/participant-viewer/match-delivery.js';

const eventCode='MATCH1',gameId='match-one',revision='b'.repeat(64);
const match={gameId,revision,state:'ready',inputs:[{id:'kills'},{id:'damage'}],logAllowed:true};
function local() {
  const data=new Map();
  const storage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
  const open=(scope='a')=>matchStorage(storage,scope.repeat(64),eventCode);
  const target=open();
  const draft=target.draft(gameId,{revision,outcome:'draw',arenaId:'100',values:{kills:0,damage:40000,username:923},
    originals:{damage:37194},file:'unrelated private content',path:'not stored'});
  const body=prepareReport({eventCode,match,draft,retryKey:randomUUID()});
  return {open,data,target,draft,body};
}
const receipt={gameId,status:'received',receivedAt:'2026-12-19T00:00:00.000Z',submissionId:'match-submission',reportId:'rpt'};

test('receipt recovery rejects non-date metadata and strips unexpected fields on write and reopen',async()=>{
  const {target,body,open,data}=local();
  target.accept(body);
  await target.deliver(gameId,async()=>({...receipt,receivedAt:'2026-12-19 (private)',raw:'private'}));
  assert.equal(target.read(gameId).phase,'checking');
  await open().deliver(gameId,async()=>({...receipt,raw:'private'}));
  const [key,stored]=[...data][0];
  assert.doesNotMatch(stored,/private/);
  data.set(key,JSON.stringify({phase:'received',raw:'private',receipt:{...receipt,raw:'private'}}));
  assert.deepEqual(open().read(gameId),{phase:'received',receipt});
});

test('forty confirmed games recover interrupted responses without resending stored results',async()=>{
  const {open}=local(), accepted=new Set();
  for(let i=0;i<40;i++){
    const id='game-'+i,reader=open();
    const draft=reader.draft(id,{revision,arenaId:String(500+i),outcome:'win',values:{kills:0,damage:i}});
    const body=prepareReport({eventCode,match:{...match,gameId:id},draft,retryKey:randomUUID()});
    reader.accept(body);
    const deliveries=[];
    await reader.deliver(id,async request=>{
      deliveries.push(request);
      accepted.add(request.retryKey);
      throw Error('reply lost');
    });
    const saved=await open().deliver(id,async request=>{
      deliveries.push(request);
      return {...receipt,gameId:id,submissionId:'submission-'+i};
    });
    assert.equal(saved.phase,'received');
    assert.deepEqual(deliveries,[body,{eventCode,gameId:id,retryKey:body.retryKey}]);
    await open().deliver(id,async()=>deliveries.push('duplicate'));
    assert.equal(deliveries.length,2);
  }
  assert.equal(accepted.size,40);
});

test('prefilled result and verified zero cannot be silently overridden or attributed to local extraction',()=>{
  const {target,draft}=local();
  const scoped={...match,verifiedOutcome:'draw',arenaId:'100',inputs:[{id:'kills',verified:0},{id:'damage'}]};
  const submit=draft=>prepareReport({eventCode,match:scoped,draft,retryKey:randomUUID()});
  assert.equal(submit({...draft,outcome:'loss'}),null);
  assert.equal(submit({...draft,values:{...draft.values,kills:1}}),null);
  const body=submit(draft);
  assert.deepEqual(body.values[1],{id:'kills',value:0,source:'organizer_verified'});
  target.accept(body);
  assert.deepEqual(target.cancel(gameId).originals,{damage:37194});
});

test('local draft retains original and zero, excludes files and survives a reopened Reader without crossing scope',()=>{
  const {open,data,target,draft,body}=local();
  assert.deepEqual(open().read(gameId),draft);
  assert.equal(open('c').read(gameId),null);
  assert.equal(open().read('match-two'),null);
  assert.deepEqual(body.values,[{id:'damage',value:40000,source:'participant_correction',original:37194},
    {id:'kills',value:0,source:'participant'}]);
  assert.equal(prepareReport({eventCode,match:{...match,logMetric:'damage'},draft,retryKey:body.retryKey}),null);
  assert.equal(prepareReport({eventCode,match:{...match,revision:'d'.repeat(64)},draft,retryKey:body.retryKey}),null);
  target.accept(body);
  assert.doesNotMatch([...data.values()].join(''),/username|private|path|file/);
  assert.deepEqual(open().cancel(gameId),draft);
  assert.equal(open().read(gameId).phase,'draft');
});

test('after a lost receipt the same identity is reconciled before any retry and sealed fields cannot change',async()=>{
  const {open,target,body}=local();
  target.accept(body);
  const calls=[];
  await target.deliver(gameId,async payload=>{calls.push(payload);throw Error('lost response');});
  const next=open();
  assert.equal(next.read(gameId).phase,'checking');
  assert.throws(()=>next.cancel(gameId),/reconcile/);
  assert.throws(()=>next.draft(gameId,{}),/confirmed/);
  const done=await next.deliver(gameId,async payload=>{calls.push(payload);return {...receipt,secret:'discard'};});
  assert.deepEqual(calls,[body,{eventCode,gameId,retryKey:body.retryKey}]);
  assert.deepEqual(done,{phase:'received',receipt});
  assert.deepEqual(open().read(gameId),done);
});

test('unconfirmed receipt resends only the accepted fields, and an explicit refusal requires new review',async()=>{
  const {open,target,body}=local();
  target.accept(body);
  await target.deliver(gameId,async()=>{throw Error('network drop');});
  const calls=[];
  const draft=await open().deliver(gameId,async payload=>{
    calls.push(payload);
    return payload.confirmed?{error:'assignment_changed'}:{gameId,status:'not_received'};
  });
  assert.deepEqual(calls,[{eventCode,gameId,retryKey:body.retryKey},body]);
  assert.equal(draft.phase,'draft');
  assert.equal(draft.refusal,'assignment_changed');
  assert.equal(draft.originals.damage,37194);
  assert.equal(await open().deliver(gameId,()=>assert.fail('unexpected resend')).then(i=>i.phase),'draft');
});

test('loss of device authorization during the receipt check cannot replay evidence under another identity',async()=>{
  const {target,body}=local();
  target.accept(body);
  await target.deliver(gameId,async()=>{throw Error('network drop');});
  let current=true,calls=0;
  const pending=await target.deliver(gameId,async payload=>{
    ++calls;current=false;assert.ok(!payload.confirmed);return {gameId,status:'not_received'};
  },()=>current);
  assert.equal(calls,1);
  assert.equal(pending.phase,'checking');
});
