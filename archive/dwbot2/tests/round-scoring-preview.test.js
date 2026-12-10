import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoundScoringPreviewService } from '../src/application/round-scoring-preview.js';
import { mapRoundScoringInputs } from '../src/scoring/round-input-mapping.js';
function fixture(){const games=Array.from({length:7},(_,i)=>({game_id:'g'+i,game_number:i+1,status:'closed',score_kind:'damage',event_configuration_id:'c1'}));return {games,participants:[{participant_id:'p1'}],assignments:games.map(game=>({game_id:game.game_id,participant_id:'p1',submission_id:'s'+game.game_id,record_id:'r'+game.game_id,replayMetadata:{ship:{status:'mapped',tier:5,shipClass:'Cruiser',provenance:{manifestSha256:'synthetic'}}},fields:[{field_name:'damage',selected_value_json:'100',review_state:'populated'}]}))};}
test('round preview calculates stored cohort values and reports missing evidence without writing scores',()=>{
 const evidence=fixture();const service=createRoundScoringPreviewService({eventGamesRepository:{getRoundEvidence(){return evidence;}}});
 const input={eventId:'e1',roundNumber:1,actor:{role:'administrator'},classWeights:{Cruiser:3},settings:{multiplier:1,pool:100,tierPower:1}};
 const result=service.preview(input);assert.equal(result.ready,true);assert.equal(result.authoritative,false);assert.ok(Math.abs(result.calculation.results[0].score-600)<1e-9);
 assert.equal(result.calculation.results[0].participantId,'p1');
 assert.throws(()=>service.preview({...input,actor:{role:'participant'}}),/administrator/);
 evidence.assignments.pop();const incomplete=service.preview(input);assert.equal(incomplete.ready,false);assert.ok(incomplete.blockers.some(item=>item.code==='missing_participant_game'));assert.equal(incomplete.calculation,undefined);
});

test('confirmed round preview uses approved coefficients and rejects superseded round configuration',()=>{
 const evidence=fixture();
 const configuration={event_configuration_id:'c1',configuration_sha256:'a'.repeat(64),configuration:{rulePackage:{compiledScoringProfile:{ready:true,profile:{formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,classWeights:{Cruiser:3},damage:{multiplier:1,pool:100,tierPower:1}}}}}};
 const service=createRoundScoringPreviewService({eventGamesRepository:{getRoundEvidence(){return evidence;}},eventConfigurationsRepository:{getLatest(){return configuration;}}});
 const request={eventId:'e1',roundNumber:1,actor:{role:'administrator'}};
 const result=service.previewConfirmed(request);
 assert.equal(result.ready,true);assert.equal(result.configurationSha256,'a'.repeat(64));assert.ok(Math.abs(result.calculation.results[0].score-600)<1e-9);
 configuration.event_configuration_id='c2';
 assert.equal(service.previewConfirmed(request).blockers[0].code,'round_configuration_is_not_current');
 configuration.configuration.rulePackage.compiledScoringProfile.ready=false;
 assert.equal(service.previewConfirmed(request).blockers[0].code,'confirmed_scoring_profile_unavailable');
});

test('confirmed round preview consumes the saved occurrence profile and returns its exact lineage',()=>{
 const evidence=fixture();evidence.scoringNightKeysInRound=['2026-11-10'];
 const configuration={event_configuration_id:'c1',configuration_sha256:'a'.repeat(64),configuration:{rulePackage:{compiledScoringProfile:{ready:true,profile:{formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,classWeights:{Destroyer:1,Cruiser:1,Battleship:1},damage:{multiplier:1,pool:100,tierPower:1}}}}}};
 const profile={scoringProfileId:'profile-v1',profileVersion:1,profileSha256:'b'.repeat(64),scoreKind:'damage',settings:{multiplier:2,pool:100,tierPower:1},classWeights:{Destroyer:1,Cruiser:2,Battleship:1}};
 const service=createRoundScoringPreviewService({eventGamesRepository:{getRoundEvidence:()=>evidence},eventConfigurationsRepository:{getLatest:()=>configuration},eventScoringCoefficientsRepository:{getLatest:()=>profile}});
 const result=service.previewConfirmed({eventId:'e1',roundNumber:1,actor:{role:'administrator'}});
 assert.equal(result.ready,true);assert.equal(result.scoringCoefficientProfile.profileVersion,1);assert.equal(result.scoringCoefficientProfile.profileSha256,'b'.repeat(64));assert.equal(result.inputEvidence.scoringCoefficientProfile.profileId,'profile-v1');assert.ok(Math.abs(result.calculation.results[0].score-800)<1e-9);
});

test('confirmed round scoring inherits its phase pool and records phase-pool lineage',()=>{
 const evidence=fixture();evidence.scoringNightKeysInRound=['2026-11-10'];evidence.nightPhases=['regular_season'];
 evidence.games.forEach(game=>{game.tournament_phase='regular_season';game.scoring_night_key='2026-11-10';});
 const configuration={event_configuration_id:'c1',configuration_sha256:'a'.repeat(64),configuration:{rulePackage:{
  prizeConfiguration:{equationPoolSchedule:{choiceId:'amount_by_phase'}},
  compiledScoringProfile:{ready:false,coefficientsReady:true,profile:{formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,classWeights:{Destroyer:1,Cruiser:3,Battleship:1},damage:{multiplier:1,pool:null,tierPower:1}}},
 }}};
 const phasePool={poolAmount:180,profileVersion:4,profileSha256:'f'.repeat(64)};
 const service=createRoundScoringPreviewService({eventGamesRepository:{getRoundEvidence:()=>evidence,list:()=>evidence.games},eventConfigurationsRepository:{getLatest:()=>configuration},
  eventScoringCoefficientsRepository:{getLatest:()=>null,getLatestPhasePool:()=>phasePool}});
 const result=service.previewConfirmed({eventId:'e1',roundNumber:1,actor:{role:'administrator'}});
 assert.equal(result.ready,true);
 assert.equal(result.scoringCoefficientProfile.settings.pool,180);
 assert.equal(result.scoringCoefficientProfile.poolSource,'phase_default');
 assert.equal(result.scoringCoefficientProfile.tournamentPhase,'regular_season');
 assert.equal(result.scoringCoefficientProfile.phasePoolVersion,4);
 assert.ok(Math.abs(result.calculation.results[0].score-1080)<1e-9);
});

test('Race and Grand previews use only audited auxiliary elapsed seconds and preserve their input source',()=>{
 const evidence=fixture();
 evidence.games.forEach(game=>game.score_kind='race');
 evidence.assignments.forEach((assignment,index)=>{assignment.scoreInputs=[{inputId:'time-'+index,metricCode:'race_elapsed_seconds',value:100+index,unit:'seconds',sourceKind:'administrator_entry',sourceReference:'synthetic:scoreboard-'+index,actorIdentity:'admin1',recordedAt:'2026-11-10T00:00:00.000Z',history:[{value:101+index}]}];});
 const service=createRoundScoringPreviewService({eventGamesRepository:{getRoundEvidence(){return evidence;}}});
 const weights={Cruiser:3};
 const race=service.preview({eventId:'e1',roundNumber:1,actor:{role:'administrator'},classWeights:weights,settings:{multiplier:1,pool:100,tierPower:1}});
 assert.equal(race.ready,true);
 assert.ok(Number.isFinite(race.calculation.results[0].score));
 assert.equal(race.calculation.inputsHash.length,64);
 const mappedRace=mapRoundScoringInputs({evidence,classWeights:weights});
 assert.equal(mappedRace.players[0].games[0].scoreInputEvidence.history[0].value,101);
 const grandEvidence=fixture();grandEvidence.games.forEach(game=>{game.score_kind='grand';game.tournament_phase='final_grand_yolo';});
 grandEvidence.nightScoreKinds=['grand'];grandEvidence.nightPhases=['final_grand_yolo'];grandEvidence.scoringNightKeysInRound=['2026-11-10'];grandEvidence.eventShape='multi_week_season';grandEvidence.phaseProfile='regular_postseason_final';grandEvidence.postseasonCompleted=false;
 grandEvidence.assignments.forEach((assignment,index)=>{assignment.fields.push({field_name:'kills',selected_value_json:'1',review_state:'populated'});assignment.scoreInputs=[{inputId:'grand-time-'+index,metricCode:'grand_elapsed_seconds',value:100+index,unit:'seconds',sourceKind:'administrator_entry',sourceReference:'synthetic:grand-scoreboard-'+index,actorIdentity:'admin1',recordedAt:'2026-11-10T00:00:00.000Z'}];});
 const grandService=createRoundScoringPreviewService({eventGamesRepository:{getRoundEvidence(){return grandEvidence;}}});
 const grandInput={eventId:'e1',roundNumber:1,actor:{role:'administrator'},classWeights:weights,settings:{multiplier:1,tierWeight:1,damageWeight:1,killsWeight:1,timeWeight:1}};
 const blockedGrand=grandService.preview(grandInput);assert.equal(blockedGrand.ready,false);assert.ok(blockedGrand.blockers.some(item=>item.code==='postseason_must_be_completed_before_grand_scoring'));
 grandEvidence.postseasonCompleted=true;
 const grand=grandService.preview(grandInput);
 assert.equal(grand.ready,true);assert.ok(Number.isFinite(grand.calculation.results[0].score));
 const missing=structuredClone(evidence);missing.assignments[0].scoreInputs=[];
 const projected=createRoundScoringPreviewService({eventGamesRepository:{getRoundEvidence(){return missing;}}}).preview({eventId:'e1',roundNumber:1,actor:{role:'administrator'},classWeights:weights,settings:{multiplier:1,pool:100,tierPower:1}});
 assert.equal(projected.ready,true);assert.equal(projected.calculation.scoreInputDefaults.length,1);assert.equal(projected.calculation.scoreInputDefaults[0].effectiveValue,null);assert.equal(projected.calculation.scoreInputDefaults[0].equivalentTo,'positive_infinity');assert.equal(projected.calculation.scoreInputDefaults[0].scoreContribution,0);assert.equal(projected.calculation.scoreInputDefaults[0].policyId,'DWBOT-RACE-MISSING-TIME-NO-POINTS-001');
});

test('persisted scoring-night metadata blocks mixing metrics across separate rounds',()=>{
 const evidence=fixture();
 evidence.nightScoreKinds=['damage','race'];
 evidence.nightPhases=['regular_season'];
 evidence.scoringNightKeysInRound=['2026-11-10'];
 const mapped=mapRoundScoringInputs({evidence,classWeights:{Cruiser:3}});
 assert.equal(mapped.ready,false);
 assert.ok(mapped.blockers.some(item=>item.code==='mixed_metric_within_scoring_night'));
});

