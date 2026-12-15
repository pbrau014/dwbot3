import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureStandings, FIXED_METRIC_TIEBREAKS } from '../src/domain/fixture-standings.js';

const M=Number.MAX_SAFE_INTEGER;
const policy={scoring:'points',win:3,draw:1,loss:0,byePoints:1,tiebreaks:FIXED_METRIC_TIEBREAKS,bestN:2};
const game=(p,q,a,b,metric='damage')=>({a:'A',b:'B',pointsA:p,pointsB:q,metricsA:a===undefined?{}:{[metric]:a},metricsB:b===undefined?{}:{[metric]:b},outcome:p===q?'draw':p>q?'a':'b'});
const standings=(games,opts={})=>fixtureStandings(['A','B'],games.map(g=>[g]),policy,opts);
const check={validateMetricRanges:true};
const overflow={code:'fixture_metric_overflow',status:409};

test('rejects latent counted overflow before a points tie exists',()=>{
  assert.throws(()=>standings([game(3,1,M,0),game(2,1,1,0)],check),overflow);
});
test('checks every fixed metric even if an earlier metric is unknown',()=>{
  for(const metric of FIXED_METRIC_TIEBREAKS) {
    assert.throws(()=>standings([game(3,1,M,0,metric),game(2,1,1,0,metric)],check),overflow);
  }
});
test('rejects an overflowing known subtotal even with another unknown counted value',()=>{
  assert.throws(()=>fixtureStandings(['A','B'],[[game(3,1,M,0)],[game(2,1,1,0)],[game(1,1,undefined,0)]],{...policy,bestN:null},check),overflow);
});
test('accepts the exact limit and ignores uncounted fixtures',()=>{
  const rows=standings([game(3,3,M,0),game(2,2,0,0),game(1,1,1,0)],check);
  assert.equal(rows[0].tiebreaks[0].value,M);
  assert.deepEqual(rows[0].components.map(c=>c.counted),[true,true,false]);
});
test('rejects a changed bestN selection when the actual subtotal overflows',()=>{
  assert.throws(()=>standings([game(3,3,M,0),game(2,2,0,0),game(4,4,1,0)],check),overflow);
});
test('preserves unknown and confirmed zero without changing read behavior',()=>{
  const games=[game(3,3,0,0),game(2,2,undefined,0)];
  assert.deepEqual(standings(games,check),standings(games));
  assert.equal(standings(games,check)[0].pendingTiebreak,'damage');
  assert.equal(standings([game(3,3,0,0)],check)[0].tiebreaks[0].value,0);
  assert.equal(standings([game(3,1,M,0),game(2,1,1,0)])[0].points,5);
});
test('legacy tiebreak policy does not inspect unused fixed metric sums',()=>{
  assert.doesNotThrow(()=>fixtureStandings(['A','B'],[[game(3,1,M,0)],[game(2,1,1,0)]],{...policy,tiebreaks:['head_to_head']},check));
});

import { recordFixtureOutcome, recordFixtureTiebreakMetrics, advanceFixtureStage } from '../src/domain/published-fixtures.js';
const individual=(id,points,damage)=>({a:id,b:null,lane:'individual',bye:false,outcome:points===null?null:'a',pointsA:points,pointsB:null,...(damage===undefined?{}:{metricsA:{damage}})});
const state=rounds=>({policy:{...policy,stages:[{format:'cumulative',rounds:3}]},stageIndex:0,stageSeeds:['A','B'],entrants:[{id:'A'},{id:'B'}],rounds,withdrawn:[],completed:[],finished:false});
const twoRounds=(damage=1)=>state([[individual('A',3,M),individual('B',1,0)],[individual('A',2,damage),individual('B',1,0)]]);

test('metric mutation rejects latent overflow and leaves the original state unchanged',()=>{
  const prior=twoRounds(0), before=structuredClone(prior);
  assert.throws(()=>recordFixtureTiebreakMetrics(prior,{roundIndex:1,index:0,metricsA:{damage:1}}),overflow);
  assert.deepEqual(prior,before);
});
test('metric mutation can repair a previously latent overflow',()=>{
  const prior=twoRounds(), before=structuredClone(prior);
  const repaired=recordFixtureTiebreakMetrics(prior,{roundIndex:1,index:0,metricsA:{damage:0}});
  assert.equal(repaired.rounds[1][0].metricsA.damage,0);
  assert.deepEqual(prior,before);
});
test('outcome mutation rejects an existing unsafe counted subtotal before another round is committed',()=>{
  const prior=twoRounds(); prior.rounds.push([individual('A',null),individual('B',null)]);
  const before=structuredClone(prior);
  assert.throws(()=>recordFixtureOutcome(prior,{index:0,outcome:'a',pointsA:1,pointsB:null,forfeit:false}),overflow);
  assert.deepEqual(prior,before);
});
test('advancement rejects latent overflow before generating a new round',()=>{
  assert.throws(()=>advanceFixtureStage(twoRounds()),overflow);
});
test('advancement and outcome preserve a safe current subtotal and unknown values',()=>{
  const next=advanceFixtureStage(twoRounds(0));
  assert.equal(next.rounds.length,3);
  const recorded=recordFixtureOutcome(next,{index:0,outcome:'a',pointsA:1,pointsB:null,forfeit:false});
  assert.equal(recorded.rounds[2][0].outcome,'a');
  assert.equal(recorded.rounds[2][0].metricsA,undefined);
});
