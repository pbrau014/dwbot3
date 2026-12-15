import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesCurrentRoundEvidence, commonRoundEvidence, computeRoundAssignmentSha256 } from '../src/persistence/round-evidence-receipt.js';
function baseSample(){const physicalEvidence=[{category:"replay",artifactId:"a1",sha256:"a".repeat(64),byteLength:5}];return {current:{games:[{game_id:"g1",status:"closed"}],participants:[{participant_id:"p1"}],openingAuthorityBlockers:[],assignments:[{game_id:"g1",participant_id:"p1",submission_id:"s1",record_id:"r1",selected_at:"2026-12-14T00:00:00.000Z",physicalEvidence:JSON.parse(JSON.stringify(physicalEvidence)),evidenceBlockers:[]}]},receipt:{players:[{id:"p1",games:[{gameId:"g1",submissionId:"s1",recordId:"r1",selectedAt:"2026-12-14T00:00:00.000Z",physicalEvidence}]}]}}}
function sample(){
  const c=baseSample(),row=c.current.assignments[0];
  c.current.scoringPolicySha256=c.receipt.scoringPolicySha256='a'.repeat(64);
  Object.assign(row,{fields:[{field_name:'damage',selected_value_json:'100'}],scoreMetricClaims:[],scoreInputs:[],replayMetadata:{ship:{tier:8}},required_fields_json:'[]',evidenceStatuses:{replay:'required'}});
  c.receipt.players[0].games[0].scoringAuthoritySha256=computeRoundAssignmentSha256(row);
  return c;
}

test("round evidence receipt: matching",()=>{const c=sample();(()=>{})(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),true);});
test("round evidence receipt: missing bytes",()=>{const c=sample();(c=>c.current.assignments[0].evidenceBlockers.push({code:"required_evidence_integrity_unavailable"}))(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test("round evidence receipt: changed digest",()=>{const c=sample();(c=>c.current.assignments[0].physicalEvidence[0].sha256="b".repeat(64))(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test("round evidence receipt: new selected record",()=>{const c=sample();(c=>c.current.assignments[0].record_id="new")(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test("round evidence receipt: different submission",()=>{const c=sample();(c=>c.current.assignments[0].submission_id="new")(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test("round evidence receipt: later selection time",()=>{const c=sample();(c=>c.current.assignments[0].selected_at="later")(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test("round evidence receipt: missing receipt",()=>{const c=sample();(c=>delete c.receipt.players[0].games[0].physicalEvidence)(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test("round evidence receipt: duplicate assignment",()=>{const c=sample();(c=>c.current.assignments.push(c.current.assignments[0]))(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test("round evidence receipt: missing assignment",()=>{const c=sample();(c=>c.current.assignments=[])(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test("round evidence receipt: opening blocker",()=>{const c=sample();(c=>c.current.openingAuthorityBlockers.push({code:"invalid"}))(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test("round evidence receipt: open game",()=>{const c=sample();(c=>c.current.games[0].status="open")(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test("round evidence receipt: empty required receipt valid",()=>{const c=sample();(c=>{c.current.assignments[0].physicalEvidence=[];c.receipt.players[0].games[0].physicalEvidence=[]})(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),true);});
test("round evidence receipt: wrong participant",()=>{const c=sample();(c=>c.receipt.players[0].id="other")(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test("round evidence receipt: wrong game",()=>{const c=sample();(c=>c.receipt.players[0].games[0].gameId="other")(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);});
test('score group requires identical full input evidence',()=>{
  const receipt=sample().receipt;
  const row={structured_result_json:JSON.stringify({inputEvidence:receipt})};
  assert.deepEqual(commonRoundEvidence([row,row]),receipt);
  assert.equal(commonRoundEvidence([row,{structured_result_json:'{}'}]),null);
  assert.equal(commonRoundEvidence([{structured_result_json:'bad'}]),null);
  assert.equal(commonRoundEvidence([]),null);
});

test('a newly assigned out-of-roster participant invalidates a previously valid receipt',()=>{
  const c=sample();
  c.current.assignments.push({...c.current.assignments[0],participant_id:'outsider',submission_id:'s2',record_id:'r2'});
  assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);
});
test('an assignment for an unknown game invalidates the receipt',()=>{
  const c=sample();
  c.current.assignments.push({...c.current.assignments[0],game_id:'unknown'});
  assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);
});
test('a known void game without evidence blockers does not enter the receipt',()=>{
  const c=sample();
  c.current.games.push({game_id:'void1',status:'void'});
  c.current.assignments.push({...c.current.assignments[0],game_id:'void1'});
  assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),true);
});
test('evidence blockers on a known void assignment are not silently ignored',()=>{
  const c=sample();
  c.current.games.push({game_id:'void1',status:'void'});
  c.current.assignments.push({...c.current.assignments[0],game_id:'void1',evidenceBlockers:[{code:'required_evidence_integrity_unavailable'}]});
  assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);
});
test('malformed current assignment data fails closed without throwing',()=>{
  const c=sample();
  c.current.assignments.push(null);
  assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);
});

test('stale selected values, reviewed claims, timing inputs and ship metadata invalidate a receipt even when selected record identity is unchanged',()=>{
  const c=sample();
  const row=c.current.assignments[0];
  Object.assign(row,{fields:[{field_name:'damage',selected_value_json:'200'}],scoreMetricClaims:[],scoreInputs:[],replayMetadata:{ship:{tier:8}},required_fields_json:'[]',evidenceStatuses:{replay:'required'}});
  c.receipt.players[0].games[0].scoringAuthoritySha256='d'.repeat(64);
  assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);
});

for(const [name,mutate] of [
  ['selected field',row=>{row.fields[0].selected_value_json='200';}],
  ['manual claim review',row=>row.scoreMetricClaims.push({claimId:'claim1',reviewState:'accepted_for_score',value:2})],
  ['timing revision',row=>row.scoreInputs.push({inputId:'time1',value:25,unit:'seconds'})],
  ['ship metadata',row=>{row.replayMetadata.ship.tier=9;}],
  ['required field policy',row=>{row.required_fields_json='["damage"]';}],
  ['evidence status',row=>{row.evidenceStatuses.replay='optional';}],
])test('changed '+name+' invalidates the old input authority digest',()=>{
  const c=sample();mutate(c.current.assignments[0]);
  assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);
});
test('missing input authority digest cannot establish a current score receipt',()=>{
  const c=sample();delete c.receipt.players[0].games[0].scoringAuthoritySha256;
  assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);
});
for(const [name,mutate] of [
  ['changed policy',c=>{c.current.scoringPolicySha256='b'.repeat(64);}],
  ['missing saved policy',c=>{delete c.receipt.scoringPolicySha256;}],
  ['unavailable current policy',c=>{c.current.scoringPolicySha256=null;}],
  ['malformed policy',c=>{c.current.scoringPolicySha256=c.receipt.scoringPolicySha256='invalid';}],
])test(name+' invalidates current round evidence',()=>{
  const c=sample();mutate(c);assert.equal(matchesCurrentRoundEvidence(c.current,c.receipt),false);
});
