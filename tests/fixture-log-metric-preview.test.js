import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createFixtureLogMetricPreview } from '../src/persistence/fixture-log-metric-preview.js';

const hash = 'a'.repeat(64), key = 'b'.repeat(64);
const fixed = ['damage','kills','potential_damage','spotting_damage','citadel_hits','torpedo_hits','fires'];
function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => { if (db.isTransaction) db.exec('ROLLBACK'); db.close(); });
  db.exec(`CREATE TABLE published_fixture_revisions(event_id TEXT,revision INTEGER,state_json TEXT);
    CREATE TABLE fixture_game_bindings(event_id TEXT,game_id TEXT,fixture_key TEXT,configuration_id TEXT,stage_index INTEGER,round_index INTEGER,fixture_index INTEGER,identity_json TEXT);
    CREATE TABLE event_games(event_id TEXT,game_id TEXT,event_configuration_id TEXT,status TEXT);
    CREATE TABLE submissions(event_id TEXT,submission_id TEXT,participant_id TEXT,status TEXT);
    CREATE TABLE submission_game_assignments(submission_id TEXT,game_id TEXT);
    CREATE TABLE reconciled_records(record_id TEXT,submission_id TEXT,selected_at TEXT);
    CREATE TABLE reconciled_fields(record_id TEXT,field_name TEXT,selected_python_log_candidate_id TEXT);
    INSERT INTO event_games VALUES('E','G1','C','closed'),('E','G2','C','closed');`);
  const state = {stageIndex:0,finished:false,rosterMode:'team',policy:{tiebreaks:fixed},rounds:[[{a:'Blue',b:'Red',lane:'swiss',outcome:'draw',metricsA:{kills:99}}]]};
  db.prepare('INSERT INTO published_fixture_revisions VALUES(?,?,?)').run('E',3,JSON.stringify(state));
  const roster = [{participantId:'P',teamId:'Blue',eventRole:'participant'},{participantId:'Q',teamId:'Blue',eventRole:'captain'},{participantId:'R',teamId:'Red',eventRole:'participant'},{participantId:'OTHER',teamId:'Other',eventRole:'participant'}];
  const receipts = new Map();
  for (const [i, gameId] of ['G1','G2'].entries()) {
    db.prepare('INSERT INTO fixture_game_bindings VALUES(?,?,?,?,?,?,?,?)').run('E',gameId,key,'C',0,0,0,JSON.stringify(['team','Blue','Red','swiss',false]));
    for (const [j, participantId] of ['P','Q','R'].entries()) {
      const submissionId = gameId+participantId, recordId = 'R'+submissionId;
      db.prepare('INSERT INTO submissions VALUES(?,?,?,?)').run('E',submissionId,participantId,'completed');
      db.prepare('INSERT INTO submission_game_assignments VALUES(?,?)').run(submissionId,gameId);
      db.prepare('INSERT INTO reconciled_records VALUES(?,?,?)').run(recordId,submissionId,'2026-12-14T00:00:00.000Z');
      for (const metric of ['damage','kills']) {
        db.prepare('INSERT INTO reconciled_fields VALUES(?,?,?)').run(recordId,metric,'L'+recordId+metric);
        receipts.set(recordId+metric,{eventId:'E',fixtureKey:key,gameId,configurationId:'C',currentRevision:3,openingSnapshotSha256:hash,participantId,submissionId,recordId,selectedAt:'2026-12-14T00:00:00.000Z',candidateId:'L'+recordId+metric,metric,side:j===2?'b':'a',measurementScope:'participant',arenaUniqueId:String(i+1),arenaBoundRevision:hash,physicalArenaBoundRevision:hash,policyBoundRevision:hash,value:metric==='kills'?0:(i+1)*10+j});
      }
    }
  }
  const preview = createFixtureLogMetricPreview({db,fixedMetrics:fixed,readOpeningSnapshot:({gameId})=>({snapshot:{eventId:'E',gameId,configurationId:'C',fixtureKeys:[key],roster},snapshotSha256:hash}),inspectPolicyBound:({recordId,metric})=>receipts.get(recordId+metric)});
  const request = {eventId:'E',fixtureKey:key,expectedRevision:3};
  return {db,preview,request,receipts,roster,state};
}
function read(f) { f.db.exec('BEGIN'); return f.preview(f.request); }
test('complete frozen roster totals across two games; zero retained; no official write',t=>{
  const f=setup(t); const r=read(f);
  assert.equal(r.status,'review_required');assert.equal(r.official,false);
  assert.deepEqual(r.sideTotals,{a:{damage:62,kills:0},b:{damage:34,kills:0}});
  assert.equal(r.receipts.length,12);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM published_fixture_revisions').get().n,1);
  assert.equal(JSON.parse(f.db.prepare('SELECT state_json FROM published_fixture_revisions').get().state_json).rounds[0][0].metricsA.kills,99);
  assert.deepEqual(f.preview(f.request),r);
});
test('missing one participant metric withholds only affected side and metric',t=>{
  const f=setup(t);f.db.exec("DELETE FROM reconciled_fields WHERE record_id='RG1Q' AND field_name='damage'");
  assert.deepEqual(read(f).sideTotals,{a:{kills:0},b:{damage:34,kills:0}});
});
test('manual or corrected selection is not silently replaced with older log data',t=>{
  const f=setup(t);f.db.exec("INSERT INTO reconciled_records VALUES('NEW','G1P','2026-12-15T00:00:00.000Z'); INSERT INTO reconciled_fields VALUES('NEW','damage',NULL)");
  assert.deepEqual(read(f).sideTotals,{a:{},b:{damage:34,kills:0}});
});
test('an explicitly void game contributes nothing',t=>{
  const f=setup(t);f.db.exec("UPDATE event_games SET status='void' WHERE game_id='G2'");
  assert.deepEqual(read(f).sideTotals,{a:{damage:21,kills:0},b:{damage:12,kills:0}});
});
test('caller must own transaction and current revision',t=>{
  const f=setup(t);assert.throws(()=>f.preview(f.request),{code:'transaction_required'});
  f.db.exec('BEGIN');assert.throws(()=>f.preview({...f.request,expectedRevision:2}),{code:'stale_fixture_revision'});
});
for (const [name,sql,code] of [
  ['unfinished game',"UPDATE event_games SET status='open' WHERE game_id='G2'",'fixture_games_unfinished'],
  ['void only',"UPDATE event_games SET status='void'",'fixture_games_unavailable'],
  ['duplicate assignment',"INSERT INTO submissions VALUES('E','DUP','P','completed'); INSERT INTO submission_game_assignments VALUES('DUP','G1')",'ambiguous_fixture_submission'],
  ['ambiguous revision',"INSERT INTO reconciled_records VALUES('NEW','G1P','2026-12-14T00:00:00.000Z')",'ambiguous_result_revision'],
  ['configuration conflict',"UPDATE event_games SET event_configuration_id='D' WHERE game_id='G2'",'fixture_game_scope_conflict'],
  ['duplicate metric selection',"INSERT INTO reconciled_fields VALUES('RG1P','damage','DUP')",'ambiguous_metric_selection']
]) test('reject '+name,t=>{const f=setup(t);f.db.exec(sql);assert.throws(()=>read(f),{code});});
for (const [name,change,code] of [
  ['wrong side',{side:'b'},'fixture_metric_scope_conflict'],
  ['wrong participant',{participantId:'OTHER'},'fixture_metric_scope_conflict'],
  ['wrong revision',{currentRevision:2},'fixture_metric_scope_conflict'],
  ['wrong selected candidate',{candidateId:'WRONG'},'fixture_metric_scope_conflict'],
  ['wrong selected timestamp',{selectedAt:'2026-12-15T00:00:00.000Z'},'fixture_metric_scope_conflict'],
  ['team measurement',{measurementScope:'team'},'fixture_metric_scope_conflict'],
  ['wrong opening',{openingSnapshotSha256:'c'.repeat(64)},'fixture_metric_scope_conflict'],
  ['invalid value',{value:-1},'invalid_fixture_metric'],
  ['unsafe value',{value:2**53},'invalid_fixture_metric'],
  ['different arena in same game',{arenaUniqueId:'3'},'fixture_arena_conflict']
]) test('reject '+name,t=>{const f=setup(t);Object.assign(f.receipts.get('RG1Pdamage'),change);assert.throws(()=>read(f),{code});});
test('one arena cannot be counted as two scheduled games',t=>{
  const f=setup(t);for(const r of f.receipts.values())r.arenaUniqueId='1';assert.throws(()=>read(f),{code:'fixture_arena_conflict'});
});
test('overflow is rejected rather than rounded',t=>{
  const f=setup(t);f.receipts.get('RG1Pdamage').value=Number.MAX_SAFE_INTEGER;assert.throws(()=>read(f),{code:'fixture_metric_overflow'});
});
test('duplicate frozen participant is rejected',t=>{
  const f=setup(t);f.roster.push(f.roster[0]);assert.throws(()=>read(f),{code:'fixture_opening_roster_conflict'});
});
test('finalized fixture is not eligible for active preview',t=>{
  const f=setup(t);f.db.exec("UPDATE published_fixture_revisions SET state_json=json_set(state_json,'$.finished',json('true'))");assert.throws(()=>read(f),{code:'fixture_unavailable'});
});
test('arena identity cannot be duplicated by zero padding',t=>{
  const f=setup(t);for(const r of f.receipts.values())if(r.gameId==='G2')r.arenaUniqueId='01';assert.throws(()=>read(f),{code:'fixture_arena_conflict'});
});
test('individual fixture never takes another entrant or team contribution',t=>{
  const f=setup(t);f.state.rosterMode='individual';f.state.rounds[0][0].a='P';f.state.rounds[0][0].b=null;f.state.rounds[0][0].lane='individual';f.state.rounds[0][0].outcome='a';
  f.db.prepare('UPDATE published_fixture_revisions SET state_json=?').run(JSON.stringify(f.state));
  f.db.prepare('UPDATE fixture_game_bindings SET identity_json=?').run(JSON.stringify(['individual','P',null,'individual',false]));
  assert.deepEqual(read(f).sideTotals,{a:{damage:30,kills:0}});
});
test('pending submission remains unknown and is not interpreted as zero',t=>{
  const f=setup(t);f.db.exec("UPDATE submissions SET status='review_required' WHERE submission_id='G1P'");
  assert.deepEqual(read(f).sideTotals,{a:{},b:{damage:34,kills:0}});
});
test('unsupported five metrics explicitly remain unqualified',t=>{
  const f=setup(t);assert.deepEqual(read(f).unqualifiedMetrics,fixed.slice(2));
});
