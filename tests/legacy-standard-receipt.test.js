import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreDWBOTEvent } from '../src/scoring/workbook-scorer.js';
import { classifyLegacyStandardReceiptTransition } from '../src/scoring/legacy-standard-receipt.js';
const settings={pool:100,multiplier:1,tierPower:1};
const missing={field:'grand_elapsed_seconds',observedValue:null,effectiveValue:1,reason:'missing_score_input_projected_to_one',evidenceStatePreserved:'missing',policyId:'DWBOT-SCORE-INPUT-ONE-001'};
const zero={field:'grand_elapsed_seconds',observedValue:0,effectiveValue:1,reason:'zero_score_input_projected_to_one',evidenceStatePreserved:'observed_zero',policyId:'DWBOT-SCORE-INPUT-ONE-001'};
const primaryZero={field:'kills',observedValue:0,effectiveValue:1,reason:'zero_score_input_projected_to_one',evidenceStatePreserved:'observed_zero',policyId:'DWBOT-SCORE-INPUT-ONE-001'};
const clone=x=>JSON.parse(JSON.stringify(x));
function receipt(kind,metric,legacy){
 const players=['a','b'].map((id,p)=>({id,games:Array.from({length:7},(_,i)=>({tier:5,classWeight:1,submissionId:id+i,recordId:'r'+id+i,selectedAt:'2026-11-10T10:00:00.000Z',metric:p?3:1,scoreFieldEvidence:{[metric]:{fieldName:metric,sourceKind:'human_correction',sourceId:id+i}},scoreInputDefaults:[...(legacy?[i===1?zero:missing]:[]),...(metric==='kills'&&p===0?[primaryZero]:[])]}))}));
 const inputEvidence={players,configurationSha256:'a'.repeat(64),scoringPolicySha256:'b'.repeat(64),scoringCoefficientProfile:{settings,classWeights:{Destroyer:1,Cruiser:1,Battleship:1}}};
 return clone({roundNumber:1,configurationId:'c1',participantId:'a',inputEvidence,calculation:scoreDWBOTEvent({kind,metricCode:metric,players,settings}),storageConversion:'nearest_microunit_half_up_nonnegative'});
}
const classify=(historical,current)=>classifyLegacyStandardReceiptTransition({historical,current});
for(const [kind,metric] of [['damage','base_xp'],['damage','artillery_damage'],['kills','kills']]){
 test('exact legacy-only elapsed receipt removal is recognized for '+metric,()=>{
  const historical=receipt(kind,metric,true),current=receipt(kind,metric,false);
  const before=JSON.stringify(historical);
  assert.notEqual(historical.calculation.inputsHash,current.calculation.inputsHash);
  assert.deepEqual(historical.calculation.results,current.calculation.results);
  assert.deepEqual(classify(historical,current),{compatible:true,historicalInputsHash:historical.calculation.inputsHash,currentInputsHash:current.calculation.inputsHash});
  assert.equal(JSON.stringify(historical),before);
 });
}
test('no compatibility alias for changed source, score, setting, configuration, policy, or tampered projection',()=>{
 const historical=receipt('kills','kills',true),current=receipt('kills','kills',false);
 for(const mutate of [
  x=>x.inputEvidence.players[0].games[0].recordId='different-record',
  x=>x.inputEvidence.players[0].games[0].scoreFieldEvidence.kills.sourceId='different-source',
  x=>x.inputEvidence.scoringPolicySha256='c'.repeat(64),
  x=>x.inputEvidence.scoringCoefficientProfile.settings.pool=200,
  x=>x.configurationId='c2',
  x=>x.calculation.results[0].score+=1,
  x=>x.calculation.inputsHash='f'.repeat(64),
  x=>x.inputEvidence.players[0].games[0].scoreInputDefaults=[]
 ]) {
  const altered=clone(historical); mutate(altered);
  assert.equal(classify(altered,current).compatible,false);
 }
 assert.equal(classify(current,current).compatible,false);
 assert.equal(classify(null,current).compatible,false);
});
test('tampered legacy default, changed primary projection, and unrelated formula cannot be accepted',()=>{
 const current=receipt('kills','kills',false);
 for(const mutate of [
  x=>x.inputEvidence.players[0].games[0].scoreInputDefaults[0].effectiveValue=9,
  x=>x.inputEvidence.players[0].games[0].scoreInputDefaults.push(missing),
  x=>x.inputEvidence.players[0].games[0].scoreInputDefaults.pop(),
  x=>x.calculation.kind='grand'
 ]) {
  const historical=receipt('kills','kills',true);mutate(historical);
  assert.equal(classify(historical,current).compatible,false);
 }
});
