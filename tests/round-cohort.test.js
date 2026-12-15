import test from 'node:test';
import assert from 'node:assert/strict';
import { assessRoundCohort } from '../src/scoring/round-cohort.js';
function input(){const games=Array.from({length:7},(_,i)=>({game_id:'g'+i,status:'closed',score_kind:'damage',event_configuration_id:'config1'}));return {games,participants:[{participant_id:'p1'}],assignments:games.map(game=>({game_id:game.game_id,participant_id:'p1',submission_id:'s'+game.game_id}))};}
test('complete seven-game roster cohort is eligible for input mapping',()=>assert.equal(assessRoundCohort(input()).complete,true));
test('missing assignment, open game, mixed configuration and duplicate assignment block cohort',()=>{
 for(const mutate of [data=>data.assignments.pop(),data=>{data.games[0].status='open';},data=>{data.games[0].event_configuration_id='other';},data=>data.assignments.push({...data.assignments[0]})]){const data=input();mutate(data);assert.equal(assessRoundCohort(data).complete,false);}
});
test('void games do not contribute to the workbook denominator cohort',()=>{const data=input();data.games[0].status='void';const result=assessRoundCohort(data);assert.equal(result.gameCount,6);assert.equal(result.complete,false);});
test('required evidence blockers prevent a complete cohort from reaching scoring',()=>{const data=input();data.assignments[0].evidenceBlockers=[{code:'required_screenshot_pending_review',category:'team_score',submissionId:'sg0',gameId:'g0'}];const result=assessRoundCohort(data);assert.equal(result.complete,false);assert.ok(result.blockers.some(item=>item.code==='required_screenshot_pending_review'&&item.category==='team_score'));});


test('round cohort refuses scoring when opening authority is missing or inconsistent',()=>{
 const game={game_id:'g1',status:'closed',score_kind:'damage',event_configuration_id:'c1'};
 const evidence={games:[game],participants:[{participant_id:'p1'}],assignments:[{game_id:'g1',participant_id:'p1',submission_id:'s1'}],gamesPerPlayer:1};
 assert.equal(assessRoundCohort(evidence).complete,true);
 for(const code of ['game_opening_authority_missing','round_opening_cohort_changed','frozen_roster_disqualification_requires_resolution']) {
  const result=assessRoundCohort({...evidence,openingAuthorityBlockers:[{code}]});
  assert.equal(result.complete,false);assert.ok(result.blockers.some(item=>item.code===code));
 }
});
