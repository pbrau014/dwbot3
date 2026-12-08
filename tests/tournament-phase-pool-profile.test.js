import test from 'node:test';
import assert from 'node:assert/strict';
import { createTournamentPhasePoolProfileService } from '../src/application/tournament-phase-pool-profile.js';

function fixture(){
 const games=Array.from({length:7},(_,i)=>({game_id:'g'+i,game_number:i+1,round_number:1,status:'closed',score_kind:'damage',event_configuration_id:'c1',scoring_night_key:'2026-11-20',tournament_phase:'regular_season'}));
 const evidence={games,participants:[{participant_id:'p1'}],scoringNightKeysInRound:['2026-11-20'],nightPhases:['regular_season'],nightScoreKinds:['damage'],assignments:games.map(game=>({game_id:game.game_id,participant_id:'p1',submission_id:'s'+game.game_id,record_id:'r'+game.game_id,replayMetadata:{ship:{status:'mapped',tier:5,shipClass:'Cruiser',provenance:{manifestSha256:'synthetic'}}},fields:[{field_name:'damage',selected_value_json:'100',review_state:'populated'}]}))};
 const configuration={event_configuration_id:'c1',configuration_sha256:'a'.repeat(64),configuration:{rulePackage:{prizeConfiguration:{equationPoolSchedule:{choiceId:'amount_by_phase'}},compiledScoringProfile:{ready:false,coefficientsReady:true,profile:{formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,classWeights:{Destroyer:1,Cruiser:3,Battleship:1},damage:{multiplier:1,pool:null,tierPower:1}}}}}};
 let phasePool=null;
 const eventGamesRepository={list:()=>games,getRoundEvidence:()=>evidence};
 const eventConfigurationsRepository={getLatest:()=>configuration};
 const eventScoringCoefficientsRepository={getLatest:()=>null,save:input=>input,getLatestPhasePool:()=>phasePool,savePhasePool:input=>{phasePool={...input,profileVersion:1,profileSha256:'f'.repeat(64)};return phasePool;}};
 return {eventGamesRepository,eventConfigurationsRepository,eventScoringCoefficientsRepository,getPool:()=>phasePool};
}

test('phase pool can be previewed across the phase and saved only with current impact token and reason',()=>{
 const dependencies=fixture();
 const service=createTournamentPhasePoolProfileService(dependencies);
 const actor={role:'administrator',identity:'owner'};
 const current=service.get({eventId:'e1',tournamentPhase:'regular_season',actor});
 assert.equal(current.ready,true);assert.equal(current.profileVersion,0);assert.equal(current.roundCount,1);
 const preview=service.preview({eventId:'e1',tournamentPhase:'regular_season',poolAmount:180,expectedVersion:0,actor});
 assert.equal(preview.ready,true);assert.equal(preview.impact.length,1);assert.ok(preview.impact[0].proposedScore>0);
 assert.throws(()=>service.save({eventId:'e1',tournamentPhase:'regular_season',poolAmount:180,expectedVersion:0,actor,reason:'Assign phase default',previewToken:'stale'}),error=>error.code==='phase_pool_preview_required');
 const saved=service.save({eventId:'e1',tournamentPhase:'regular_season',poolAmount:180,expectedVersion:0,actor,reason:'Assign regular season pool',previewToken:preview.previewToken});
 assert.equal(saved.poolAmount,180);assert.equal(saved.profileVersion,1);assert.equal(dependencies.getPool().reason,'Assign regular season pool');
});

test('phase pool controls are administrator-only, reject wrong phases, and fail closed on mixed configuration',()=>{
 const dependencies=fixture();const service=createTournamentPhasePoolProfileService(dependencies);
 assert.throws(()=>service.get({eventId:'e1',tournamentPhase:'regular_season',actor:{role:'participant'}}),/administrator/);
 assert.equal(service.get({eventId:'e1',tournamentPhase:'final_grand_yolo',actor:{role:'administrator'}}).blockers[0].code,'phase_pool_not_applicable');
 const firstGame=dependencies.eventGamesRepository.list()[0];
 dependencies.eventGamesRepository.list=()=>[{...firstGame,event_configuration_id:'old-config'}];
 assert.equal(service.get({eventId:'e1',tournamentPhase:'regular_season',actor:{role:'administrator'}}).blockers[0].code,'scoring_night_configuration_not_current');
});
