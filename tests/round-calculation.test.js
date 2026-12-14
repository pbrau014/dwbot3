import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createRoundCalculationService } from '../src/application/round-calculation.js';
function fixture(){
 const games=Array.from({length:7},(_,i)=>({game_id:'g'+i,game_number:i+1,status:'closed',score_kind:'damage',event_configuration_id:'c1'}));
 const evidence={games,participants:[{participant_id:'p1'}],assignments:games.map(game=>({game_id:game.game_id,participant_id:'p1',submission_id:'s'+game.game_id,record_id:'r'+game.game_id,replayMetadata:{ship:{status:'mapped',tier:5,shipClass:'Cruiser',provenance:{manifestSha256:'synthetic'}}},fields:[{field_name:'damage',selected_value_json:'100',review_state:'populated'}]}))};
 const calls=[];let queued=0;
 const db=new DatabaseSync(':memory:');
 const opened={db,writeQueue:{run(fn){queued++;return Promise.resolve().then(fn);}},repositories:{eventGames:{getRoundEvidence(input){assert.equal(db.isTransaction,true);assert.equal(input.insideTransaction,true);return evidence;}},eventConfigurations:{getLatest(){return {event_configuration_id:'c1',configuration_sha256:'a'.repeat(64),configuration:{rulePackage:{compiledScoringProfile:{ready:true,profile:{formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,classWeights:{Cruiser:3},damage:{pool:100,multiplier:1,tierPower:1}}}}}};}},events:{getEventDetails(){return {event:{scoringRuleSetId:'rules1'}};}},scoreResults:{saveRoundCalculation(value){assert.equal(db.isTransaction,true);assert.equal(value.insideTransaction,true);calls.push(value);return {results:[{scoreResultId:'synthetic-result',reused:false}]};}}}};
 return {opened,evidence,calls,queued:()=>queued};
}
test('round calculation orchestrates current confirmed scoring through shared queue and preserves full cohort evidence',async()=>{
 const data=fixture();const service=createRoundCalculationService({opened:data.opened,now:()=>new Date('2026-11-09T12:00:00.000Z')});
 await assert.rejects(service.calculate({eventId:'e1',roundNumber:1,actor:{role:'participant'}}),/administrator/);assert.equal(data.queued(),0);
 const result=await service.calculate({eventId:'e1',roundNumber:1,actor:{identity:'admin',role:'administrator'}});
 assert.equal(result.stored,true);assert.equal(data.queued(),1);assert.equal(data.calls.length,1);assert.equal(data.calls[0].ruleSetId,'rules1');
 assert.equal(data.calls[0].inputEvidence.players[0].games.length,7);assert.equal(data.calls[0].configurationId,'c1');assert.ok(Math.abs(data.calls[0].calculation.results[0].score-600)<1e-9);
 data.evidence.assignments.pop();const blocked=await service.calculate({eventId:'e1',roundNumber:1,actor:{role:'administrator'}});assert.equal(blocked.stored,false);assert.equal(data.calls.length,1);
});

test('round calculation hands selected source lineage to durable score storage',async()=>{const data=fixture();for(const assignment of data.evidence.assignments){assignment.fields[0].selected_value_json='54000';assignment.fields[0].selected_python_log_candidate_id='log-'+assignment.submission_id;}const service=createRoundCalculationService({opened:data.opened,now:()=>new Date('2026-11-09T12:00:00.000Z')});const result=await service.calculate({eventId:'e1',roundNumber:1,actor:{identity:'admin',role:'administrator'}});assert.equal(result.stored,true);assert.equal(data.calls.length,1);assert.equal(data.calls[0].inputEvidence.players[0].games[0].metric,54000);assert.deepEqual(data.calls[0].inputEvidence.players[0].games[0].scoreFieldEvidence.damage,{fieldName:'damage',sourceKind:'python_log_candidate',sourceId:'log-sg0'});});

test('round calculation refuses to save a score timestamped before the latest selected record',async()=>{
 const data=fixture();for(const assignment of data.evidence.assignments)assignment.selected_at='2026-11-09T12:00:01.000Z';
 const service=createRoundCalculationService({opened:data.opened,now:()=>new Date('2026-11-09T12:00:00.000Z')});
 const result=await service.calculate({eventId:'e1',roundNumber:1,actor:{identity:'admin',role:'administrator'}});
 assert.equal(result.stored,false);assert.ok(result.blockers.some(item=>item.code==='calculation_precedes_latest_selected_record'));assert.equal(data.calls.length,0);
});

test('seven accepted manual claims remain distinct and feed one confirmed round calculation',async()=>{
 const data=fixture();
 for(let index=0;index<data.evidence.assignments.length;index++){
  const assignment=data.evidence.assignments[index];
  assignment.fields[0].selected_value_json=null;
  assignment.fields[0].review_state='absent';
  assignment.scoreMetricClaims=[{claimId:'claim-'+assignment.game_id,metricCode:'damage',value:(index+1)*100,reviewState:'accepted_for_score'}];
 }
 const service=createRoundCalculationService({opened:data.opened,now:()=>new Date('2026-11-09T12:00:00.000Z')});
 const result=await service.calculate({eventId:'e1',roundNumber:1,actor:{identity:'admin',role:'administrator'}});
 assert.equal(result.stored,true);
 const games=data.calls[0].inputEvidence.players[0].games;
 assert.deepEqual(games.map(game=>game.metric),[100,200,300,400,500,600,700]);
 assert.deepEqual(games.map(game=>game.scoreFieldEvidence.damage.sourceId),data.evidence.assignments.map(item=>'claim-'+item.game_id));
 assert.ok(games.every(game=>game.scoreFieldEvidence.damage.sourceKind==='manual_metric_claim'));
 assert.ok(Number.isFinite(result.calculation.results[0].score));
});

for(const heldSource of ['selected_candidate_id','selected_replay_candidate_id'])test('held automatic score source cannot enter a new round calculation: '+heldSource,async()=>{
 const data=fixture();data.evidence.assignments[0].fields[0][heldSource]='historical-reader-result';
 const service=createRoundCalculationService({opened:data.opened});
 const result=await service.calculate({eventId:'e1',roundNumber:1,actor:{identity:'admin',role:'administrator'}});
 assert.equal(result.stored,false);
 assert.ok(result.blockers.some(item=>item.code==='held_automatic_score_source'));
 assert.equal(data.calls.length,0);
});

test('round calculation rolls back score and audit writes on storage failure',async t=>{
 const data=fixture(),db=data.opened.db;
 t.after(()=>db.close());
 db.exec('CREATE TABLE synthetic_score(value INTEGER); CREATE TABLE synthetic_audit(value TEXT)');
 data.opened.repositories.scoreResults.saveRoundCalculation=()=>{
  assert.equal(db.isTransaction,true);
  db.exec("INSERT INTO synthetic_score VALUES(42); INSERT INTO synthetic_audit VALUES('round')");
  throw Error('synthetic storage failure');
 };
 const service=createRoundCalculationService({opened:data.opened,now:()=>new Date('2026-11-09T12:00:00.000Z')});
 await assert.rejects(service.calculate({eventId:'e1',roundNumber:1,actor:{identity:'admin',role:'administrator'}}),/synthetic storage failure/);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM synthetic_score').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM synthetic_audit').get().n,0);
 assert.equal(db.isTransaction,false);
});
