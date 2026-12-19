import test from 'node:test';
import assert from 'node:assert/strict';
import {compileTournamentPolicy} from '../src/domain/tournament-policy.js';
import {FIXED_METRIC_TIEBREAKS} from '../src/domain/fixture-standings.js';
import {METRIC_CATALOG, createMetricCollectionPolicy, resolveMetricCollectionPolicyForNight,
  validateLogScoreMetrics} from '../src/scoring/metric-catalog.js';
import {normalizeManualMetricValues} from '../src/domain/manual-metric-claims.js';
import {deriveReceivedForBattleDisplayCandidate as reward} from '../src/domain/reward-breakdown.js';

test('the isolated reward display calculation never supplies a primary score',()=>{
  const source={battleKey:'sample',clientBuild:'sample',sourceKind:'administrator_entry',
    sha256:'0'.repeat(64),sourcePath:'synthetic'};
  const input={metric:'credits',loggedModifiedAmount:100,modifierAmounts:[10,20],
    amountSource:source,modifierSource:source};
  assert.equal(reward(input).displayComponentCandidate,null);
  assert.throws(()=>reward({...input,modifierSource:{...source,battleKey:'other'}}),/same matched battle/);
  const result=reward({...input,modifierComponentsComplete:true,excludesSpending:true,
    componentSemanticsConfirmed:true});
  assert.equal(result.displayComponentCandidate,70);
  assert.equal(result.scoreEligible,false);
});

test('all 58 collection decisions survive storage without promoting restricted or manual data',()=>{
  const automatic = ['damage','kills'];
  const manual = new Set(('base_xp warships_damaged spotting_damage potential_damage warships_spotted '+
    'squadrons_spotted objective_points key_area_defense fires incapacitated aircraft_damage '+
    'artillery_hits artillery_damage he_hits he_damage ap_hits ap_damage').split(' '));
  const defaults = Object.fromEntries(METRIC_CATALOG.map(m=>[m.id,'not_collected']));
  assert.equal(Object.keys(defaults).length,58);
  for(const {id,unit,valueShape,sourceType} of METRIC_CATALOG){
    const configure = ()=>createMetricCollectionPolicy({defaults:{...defaults,[id]:'required'},defaultPrimaryMetric:id});
    if(automatic.includes(id)||manual.has(id)){
      const saved = JSON.parse(JSON.stringify(configure()));
      assert.equal(resolveMetricCollectionPolicyForNight(saved,'2026-12-01').primaryMetric,id);
    } else assert.throws(configure,/must be required/,id);
    const measure = value=>validateLogScoreMetrics({[id]:value},id);
    if(automatic.includes(id)){
      assert.equal(measure(0)[id],0);
      for(const bad of [-1,0.5,2**53]) assert.throws(()=>measure(bad));
    } else assert.throws(()=>measure(1),undefined,id);
    const claim = value=>normalizeManualMetricValues({values:{[id]:value},allowedMetrics:[id],requiredMetrics:[id]});
    if(sourceType==='participant_manual'){
      const value = valueShape==='pair'?{earned:0,total:1}:0;
      assert.deepEqual(claim(value),[{metricCode:id,value,unit}]);
      assert.throws(()=>claim(valueShape==='pair'?{earned:2,total:1}:Infinity));
    } else if(!automatic.includes(id)) assert.throws(()=>claim(1));
  }
});

test('compilation keeps the organizer tie rules including explicit metric policies',()=>{
  for(const tiebreaks of [[], ['head_to_head','omw'], FIXED_METRIC_TIEBREAKS]){
    const detail = JSON.stringify({stages:[{format:'round_robin'}], seeding:'registration',
      placement:'adjacent',reseed:false,separate:false,resetFinal:false,scoring:'points',
      win:3,draw:1,loss:0,byePoints:0,bestN:null,drawSeed:'test',tiebreaks});
    for(const key of ['advancement_policy','seeding_and_ties']){
      assert.deepEqual(compileTournamentPolicy({[key]:{detail}}).policy.tiebreaks,tiebreaks);
    }
  }
});
