import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoundScoringProfileService } from '../src/application/round-scoring-profile.js';

function fixture() {
  const games=Array.from({length:7},(_,i)=>({game_id:'g'+i,game_number:i+1,status:'closed',score_kind:'damage',event_configuration_id:'c1'}));
  const evidence={games,participants:[{participant_id:'p1'}],scoringNightKeysInRound:['2026-11-10'],nightScoreKinds:['damage'],nightPhases:['regular_season'],assignments:games.map(game=>({game_id:game.game_id,participant_id:'p1',submission_id:'s'+game.game_id,record_id:'r'+game.game_id,replayMetadata:{ship:{status:'mapped',tier:5,shipClass:'Cruiser',provenance:{manifestSha256:'synthetic'}}},fields:[{field_name:'damage',selected_value_json:'100',review_state:'populated'}]}))};
  const configuration={event_configuration_id:'c1',configuration_sha256:'a'.repeat(64),configuration:{rulePackage:{compiledScoringProfile:{ready:true,profile:{formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,classWeights:{Destroyer:1,Cruiser:1,Battleship:1},damage:{multiplier:1,pool:100,tierPower:1}}}}}};
  let stored=null;
  const eventGamesRepository={getRoundEvidence:()=>evidence};
  const eventConfigurationsRepository={getLatest:()=>configuration};
  const eventScoringCoefficientsRepository={getLatest:()=>stored,save:(input)=>{stored={...input,scoringProfileId:'profile1',profileVersion:1,profileSha256:'b'.repeat(64)};return stored;}};
  return {service:createRoundScoringProfileService({eventGamesRepository,eventConfigurationsRepository,eventScoringCoefficientsRepository}),evidence,configuration,getStored:()=>stored};
}

test('unplayed nights preview the selected settings and reject a stale schedule before save',()=>{
  const {service,evidence,getStored}=fixture();
  const id={eventId:'event1',roundNumber:1,actor:{role:'administrator',identity:'organizer'}};
  evidence.games=evidence.games.map(game=>({...game,status:'planned',starts_at:'2026-11-10T22:00:00.000Z'}));
  evidence.assignments=[];
  const current=service.get(id);
  const change={...id,settings:{...current.settings,multiplier:2},classWeights:current.classWeights,expectedVersion:0};
  const preview=service.preview(change);
  assert.equal(preview.preplay,true);
  assert.deepEqual(preview.impact,[]);
  assert.equal(preview.priorSettings.multiplier,current.settings.multiplier);
  evidence.games[0].starts_at='2026-11-10T22:15:00.000Z';
  assert.throws(()=>service.save({...change,previewToken:preview.previewToken}),{code:'scoring_profile_preview_required'});
  assert.equal(getStored(),null);
  service.save({...change,previewToken:service.preview(change).previewToken,reason:'Reviewed the schedule'});
  assert.equal(getStored().settings.multiplier,2);
});

test('occurrence coefficient preview is scoped, impact-bearing and required before an audited save',()=>{
  const {service,getStored}=fixture(); const actor={role:'administrator',identity:'owner'};
  const current=service.get({eventId:'event1',roundNumber:1,actor});
  assert.equal(current.ready,true);assert.equal(current.scoringNightKey,'2026-11-10');assert.equal(current.profileVersion,0);
  const changed={...current.settings,multiplier:2};
  const preview=service.preview({eventId:'event1',roundNumber:1,actor,settings:changed,classWeights:current.classWeights,expectedVersion:0});
  assert.equal(preview.ready,true);assert.equal(preview.impact.length,1);assert.equal(preview.impact[0].participantId,'p1');
  assert.ok(preview.impact[0].proposedScore>preview.impact[0].priorScore);assert.equal(preview.expectedVersion,0);
  assert.throws(()=>service.save({eventId:'event1',roundNumber:1,actor,settings:changed,classWeights:current.classWeights,expectedVersion:0,previewToken:'stale',reason:'synthetic change'}),error=>error.code==='scoring_profile_preview_required');
  const saved=service.save({eventId:'event1',roundNumber:1,actor,settings:changed,classWeights:current.classWeights,expectedVersion:0,previewToken:preview.previewToken,reason:'synthetic change'});
  assert.equal(saved.profileVersion,1);assert.equal(getStored().scoringNightKey,'2026-11-10');assert.equal(getStored().reason,'synthetic change');
  assert.equal(service.get({eventId:'event1',roundNumber:1,actor}).profileVersion,1);
});

test('coefficient controls fail closed for participants, mixed nights and formula-invalid settings',()=>{
  const {service,evidence}=fixture();
  assert.throws(()=>service.get({eventId:'event1',roundNumber:1,actor:{role:'participant'}}),/administrator/);
  evidence.scoringNightKeysInRound=['2026-11-10','2026-11-11'];
  assert.equal(service.get({eventId:'event1',roundNumber:1,actor:{role:'administrator'}}).blockers[0].code,'scoring_night_key_is_ambiguous');
  evidence.scoringNightKeysInRound=['2026-11-10'];
  const current=service.get({eventId:'event1',roundNumber:1,actor:{role:'administrator'}});
  const invalid=service.preview({eventId:'event1',roundNumber:1,actor:{role:'administrator'},settings:{...current.settings,tierPower:0},classWeights:current.classWeights,expectedVersion:0});
  assert.equal(invalid.ready,false);assert.equal(invalid.blockers[0].code,'invalid_scoring_coefficient_values');
});

test('night-specific policy permits pool assignment without an invented event-wide amount and blocks scoring until saved',()=>{
  const evidence=fixture().evidence;
  const games=evidence.games.map(game=>({...game,scoring_night_key:'2026-11-10',tournament_phase:'regular_season'}));
  const configuration={event_configuration_id:'c1',configuration_sha256:'c'.repeat(64),configuration:{rulePackage:{
    questionnaireRegistryVersion:'2026-11-13.3',
    prizeConfiguration:{equationPoolSchedule:{choiceId:'amount_by_night'}},
    compiledScoringProfile:{ready:false,coefficientsReady:true,missingQuestionIds:['score_damage_pool'],profile:{formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,classWeights:{Destroyer:1,Cruiser:1,Battleship:1},damage:{multiplier:1,pool:null,tierPower:1}}},
  }}};
  let stored=null;
  const eventGamesRepository={getRoundEvidence:()=>evidence,list:()=>games};
  const eventConfigurationsRepository={getLatest:()=>configuration};
  const eventScoringCoefficientsRepository={getLatest:()=>stored,save:input=>{stored={...input,scoringProfileId:'night-profile',profileVersion:1,profileSha256:'d'.repeat(64)};return stored;}};
  const service=createRoundScoringProfileService({eventGamesRepository,eventConfigurationsRepository,eventScoringCoefficientsRepository});
  const actor={role:'administrator',identity:'owner'};
  const current=service.get({eventId:'event1',roundNumber:1,actor});
  assert.equal(current.ready,true);assert.equal(current.poolAssignmentRequired,true);assert.equal(current.settings.pool,null);
  const settings={...current.settings,pool:125};
  const preview=service.preview({eventId:'event1',roundNumber:1,actor,settings,classWeights:current.classWeights,expectedVersion:0});
  assert.equal(preview.ready,true);assert.equal(preview.impact[0].priorScore,null);assert.ok(preview.impact[0].proposedScore>0);
  const saved=service.save({eventId:'event1',roundNumber:1,actor,settings,classWeights:current.classWeights,expectedVersion:0,previewToken:preview.previewToken,reason:'Assign the first scoring night pool'});
  assert.equal(saved.settings.pool,125);
});

test('phase-default equation pool is inherited by the round unless a night override exists',()=>{
  const {service,evidence,configuration}=fixture();
  evidence.games=evidence.games.map(game=>({...game,tournament_phase:'regular_season'}));
  evidence.nightPhases=['regular_season'];
  configuration.configuration.rulePackage.prizeConfiguration={equationPoolSchedule:{choiceId:'amount_by_phase'}};
  configuration.configuration.rulePackage.compiledScoringProfile.coefficientsReady=true;
  configuration.configuration.rulePackage.compiledScoringProfile.ready=false;
  configuration.configuration.rulePackage.compiledScoringProfile.profile.damage.pool=null;
  let phasePool={poolAmount:180,profileVersion:4,profileSha256:'f'.repeat(64)};
  const phaseRepository={getLatestPhasePool:()=>phasePool};
  const rebuilt=createRoundScoringProfileService({
    eventGamesRepository:{getRoundEvidence:()=>evidence},
    eventConfigurationsRepository:{getLatest:()=>configuration},
    eventScoringCoefficientsRepository:{getLatest:()=>null,save:input=>input,getLatestPhasePool:()=>phasePool},
  });
  const actor={role:'administrator',identity:'owner'};
  const current=rebuilt.get({eventId:'event1',roundNumber:1,actor});
  assert.equal(current.ready,true);
  assert.equal(current.settings.pool,180);
  assert.equal(current.poolAssignmentRequired,false);
  assert.equal(current.phasePoolVersion,4);
  phasePool=null;
  const missing=rebuilt.get({eventId:'event1',roundNumber:1,actor});
  assert.equal(missing.ready,true);
  assert.equal(missing.settings.pool,null);
  assert.equal(missing.poolAssignmentRequired,true);
});
