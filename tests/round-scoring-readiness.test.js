import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoundScoringReadinessService } from '../src/application/round-scoring-readiness.js';
test('readiness reports missing round evidence and rejects participant access',()=>{
 let calls=0;const service=createRoundScoringReadinessService({eventGamesRepository:{getRoundEvidence(){calls++;return {games:[],participants:[],assignments:[]};}},scoreResultsRepository:{getRoundCalculationStatus(){throw new Error('must not query saved scores for an incomplete cohort');}}});
 assert.throws(()=>service.get({eventId:'e1',roundNumber:1,actor:{role:'participant'}}),/administrator/);assert.equal(calls,0);
 const result=service.get({eventId:'e1',roundNumber:1,actor:{role:'administrator'}});
 assert.equal(result.cohort.complete,false);assert.equal(result.authoritativeScoreAvailable,false);
 assert.ok(result.cohort.blockers.some(item=>item.code==='workbook_profile_requires_seven_games'));
});

test('readiness fails closed on required screenshot evidence and does not query stored scores',()=>{
 const games=Array.from({length:7},(_,i)=>({game_id:'g'+i,game_number:i+1,status:'closed',score_kind:'damage',event_configuration_id:'c1'}));
 const evidence={games,participants:[{participant_id:'p1'}],assignments:games.map((game,i)=>({game_id:game.game_id,participant_id:'p1',submission_id:'s'+i,record_id:'r'+i,selected_at:'2026-11-10T10:00:00.000Z',evidenceBlockers:i===3?[{code:'required_screenshot_pending_review',category:'team_score',submissionId:'s3',gameId:'g3'}]:[],replayMetadata:{ship:{status:'mapped',tier:5,shipClass:'Cruiser',provenance:{manifestSha256:'synthetic'}}},fields:[{field_name:'damage',selected_value_json:'100',review_state:'populated'}]}))};
 const configuration={event_configuration_id:'c1',configuration_sha256:'a'.repeat(64),configuration:{rulePackage:{compiledScoringProfile:{ready:true,profile:{formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,classWeights:{Cruiser:3},damage:{multiplier:1,pool:100,tierPower:1}}}}}};
 const service=createRoundScoringReadinessService({eventGamesRepository:{getRoundEvidence(){return evidence;}},eventConfigurationsRepository:{getLatest(){return configuration;}},eventsRepository:{getEventDetails(){return {event:{status:'active',scoringRuleSetId:'rules1'}};}},scoreResultsRepository:{getRoundCalculationStatus(){throw new Error('must not query saved scores when evidence blocks scoring');}}});
 const result=service.get({eventId:'e1',roundNumber:1,actor:{role:'administrator'}});
 assert.equal(result.cohort.complete,false);assert.equal(result.calculationReady,false);assert.ok(result.calculationBlockers.some(item=>item.code==='required_screenshot_pending_review'));
});

test('readiness checks the confirmed DWBOT scoring profile and exact mapped inputs without writing scores',()=>{
 const games=Array.from({length:7},(_,i)=>({game_id:'g'+i,game_number:i+1,status:'closed',score_kind:'damage',event_configuration_id:'c1'}));
 const evidence={games,participants:[{participant_id:'p1'}],assignments:games.map((game,i)=>({game_id:game.game_id,participant_id:'p1',submission_id:'s'+i,record_id:'r'+i,selected_at:'2026-11-10T10:00:00.000Z',replayMetadata:{ship:{status:'mapped',tier:5,shipClass:'Cruiser',provenance:{manifestSha256:'synthetic'}}},fields:[{field_name:'damage',selected_value_json:'100',review_state:'populated'}]}))};
 const configuration={event_configuration_id:'c1',configuration_sha256:'a'.repeat(64),configuration:{rulePackage:{compiledScoringProfile:{ready:true,profile:{formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,classWeights:{Cruiser:3},damage:{multiplier:1,pool:100,tierPower:1}}}}}};
 let scoreStatus={calculationAllowed:true,authoritativeScoreAvailable:false,storedParticipantCount:0,participantCount:1,calculatedAt:null,blockers:[]};
 let scoreStatusCalls=0;
 const service=createRoundScoringReadinessService({eventGamesRepository:{getRoundEvidence(){return evidence;}},eventConfigurationsRepository:{getLatest(){return configuration;}},eventsRepository:{getEventDetails(){return {event:{status:'active',scoringRuleSetId:'rules1'}};}},scoreResultsRepository:{getRoundCalculationStatus(input){scoreStatusCalls++;assert.equal(input.inputsSha256.length,64);assert.deepEqual(input.participantIds,['p1']);assert.deepEqual(input.selectionMarkers,[{participantId:'p1',selectedAt:'2026-11-10T10:00:00.000Z'}]);return scoreStatus;}}});
 const ready=service.get({eventId:'e1',roundNumber:1,actor:{role:'administrator'}});
 assert.equal(ready.calculationReady,true);
 assert.equal(ready.authoritativeScoreAvailable,false,'readiness must not claim a score was stored');
 assert.deepEqual(ready.remainingInputMapping,[]);
 assert.equal(ready.calculationVersion,'dwbot-three-family-neutral-coefficients-2026-11-12.v2');
 assert.deepEqual(ready.calculationBlockers,[]);
 scoreStatus={calculationAllowed:true,authoritativeScoreAvailable:true,storedParticipantCount:1,participantCount:1,calculatedAt:'2026-11-10T11:00:00.000Z',blockers:[]};
 const current=service.get({eventId:'e1',roundNumber:1,actor:{role:'administrator'}});
 assert.equal(current.calculationReady,true);
 assert.equal(current.authoritativeScoreAvailable,true);
 assert.equal(current.storedParticipantCount,1);
 assert.equal(current.scoreCalculatedAt,'2026-11-10T11:00:00.000Z');
 scoreStatus={calculationAllowed:true,authoritativeScoreAvailable:false,storedParticipantCount:0,participantCount:1,calculatedAt:null,blockers:[]};
 evidence.assignments[0].fields[0].review_state='absent';evidence.assignments[0].fields[0].selected_value_json=null;
 const absentOneProjection=service.get({eventId:'e1',roundNumber:1,actor:{role:'administrator'}});
 assert.equal(absentOneProjection.calculationReady,true);
 assert.equal(absentOneProjection.authoritativeScoreAvailable,false);
 assert.deepEqual(absentOneProjection.remainingInputMapping,[]);
 assert.equal(absentOneProjection.calculationVersion,'dwbot-three-family-neutral-coefficients-2026-11-12.v2');
 assert.equal(scoreStatusCalls,3,'missing score inputs have a versioned effective value of one while source evidence remains absent');
});

test('night-specific equation pool blocks confirmed scoring until its profile is saved',()=>{
 const games=Array.from({length:7},(_,i)=>({game_id:'g'+i,game_number:i+1,status:'closed',score_kind:'damage',event_configuration_id:'c1',scoring_night_key:'2026-11-10',tournament_phase:'regular_season'}));
 const evidence={games,participants:[{participant_id:'p1'}],scoringNightKeysInRound:['2026-11-10'],assignments:games.map((game,i)=>({game_id:game.game_id,participant_id:'p1',submission_id:'s'+i,record_id:'r'+i,selected_at:'2026-11-10T10:00:00.000Z',replayMetadata:{ship:{status:'mapped',tier:5,shipClass:'Cruiser',provenance:{manifestSha256:'synthetic'}}},fields:[{field_name:'damage',selected_value_json:'100',review_state:'populated'}]}))};
 const configuration={event_configuration_id:'c1',configuration_sha256:'a'.repeat(64),configuration:{rulePackage:{prizeConfiguration:{equationPoolSchedule:{choiceId:'amount_by_night'}},compiledScoringProfile:{ready:false,coefficientsReady:true,missingQuestionIds:['score_damage_pool'],profile:{formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,classWeights:{Cruiser:3},damage:{multiplier:1,pool:null,tierPower:1}}}}}};
 let savedProfile=null;let scoreStatusCalls=0;
 const service=createRoundScoringReadinessService({eventGamesRepository:{getRoundEvidence(){return evidence;},list(){return games;}},eventConfigurationsRepository:{getLatest(){return configuration;}},eventScoringCoefficientsRepository:{getLatest(){return savedProfile;}},eventsRepository:{getEventDetails(){return {event:{status:'active',scoringRuleSetId:'rules1'}};}},scoreResultsRepository:{getRoundCalculationStatus(){scoreStatusCalls++;return {calculationAllowed:true,authoritativeScoreAvailable:false,storedParticipantCount:0,participantCount:1,calculatedAt:null,blockers:[]};}}});
 const actor={role:'administrator'};
 const blocked=service.get({eventId:'e1',roundNumber:1,actor});
 assert.equal(blocked.calculationReady,false);
 assert.ok(blocked.calculationBlockers.some(item=>item.code==='scoring_night_pool_unassigned'));
 assert.equal(scoreStatusCalls,0,'do not query score storage while the required equation pool is unresolved');
 savedProfile={scoringProfileId:'night-profile',profileVersion:1,profileSha256:'b'.repeat(64),scoreKind:'damage',settings:{multiplier:1,pool:250,tierPower:1},classWeights:{Cruiser:3}};
 const ready=service.get({eventId:'e1',roundNumber:1,actor});
 assert.equal(ready.calculationReady,true);
 assert.equal(scoreStatusCalls,1);
});
