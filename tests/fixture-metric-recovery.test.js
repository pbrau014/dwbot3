import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createPublishedFixtureService } from '../src/application/published-fixture-service.js';
import { publishedFixturePolicy } from '../src/domain/published-fixtures.js';
import { FIXED_METRIC_TIEBREAKS } from '../src/domain/fixture-standings.js';

// Isolated service transaction harness. Legacy overflow revisions are seeded
// deliberately because the current mutation guard will no longer create them.
const M = Number.MAX_SAFE_INTEGER;
const actor = {role:'administrator',identity:'synthetic-admin'};
const policy = publishedFixturePolicy({stages:[{format:'cumulative',rounds:3}],
  seeding:'registration',placement:'adjacent',reseed:false,separate:false,resetFinal:false,
  scoring:'points',win:3,draw:1,loss:0,byePoints:0,bestN:2,tiebreaks:FIXED_METRIC_TIEBREAKS,drawSeed:'synthetic'});
const individual = (a,points,damage) => ({a,b:null,lane:'individual',bye:false,outcome:'a',pointsA:points,pointsB:null,metricsA:{damage}});
function setup(t,{status='active',finished=false,otherOverflow=false,second=1}={}) {
  const db = new DatabaseSync(':memory:'); t.after(()=>db.close());
  db.exec(`CREATE TABLE events(event_id TEXT PRIMARY KEY,format TEXT,status TEXT);
    CREATE TABLE event_configuration_versions(event_id TEXT,event_configuration_id TEXT,configuration_version INTEGER,configuration_json TEXT);
    CREATE TABLE published_fixture_revisions(event_id TEXT,revision INTEGER,state_json TEXT,PRIMARY KEY(event_id,revision));
    CREATE TABLE admin_audit_events(audit_event_id TEXT PRIMARY KEY,actor_identity TEXT,actor_role TEXT,action TEXT,target_type TEXT,target_id TEXT,occurred_at TEXT,redacted_after_json TEXT);`);
  db.prepare('INSERT INTO events VALUES(?,?,?)').run('E','recurring',status);
  const state={policy,rosterMode:'individual',stageIndex:0,stageSeeds:['A','B'],entrants:[{id:'A'},{id:'B'}],withdrawn:[],completed:[],finished,
    rounds:[[individual('A',3,M),individual('B',3,otherOverflow?M:0)],[individual('A',2,second),individual('B',2,otherOverflow?1:0)]]};
  const prior=JSON.stringify(state);
  db.prepare('INSERT INTO published_fixture_revisions VALUES(?,?,?)').run('E',1,prior);
  return {db,prior,service:createPublishedFixtureService({db})};
}
function request(metricsA={damage:0},overrides={}) {
  return {action:'tiebreak_metrics',revision:1,roundIndex:1,index:0,metricsA,reason:'Correct reviewed historical metric',...overrides};
}
function revisions(db) { return db.prepare('SELECT revision,state_json FROM published_fixture_revisions ORDER BY revision').all().map(r=>({...r})); }
function unchanged({db,prior}) {
  assert.deepEqual(revisions(db),[{revision:1,state_json:prior}]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM admin_audit_events').get().n,0);
  assert.equal(db.isTransaction,false);
}

test('administrator repairs historical tied overflow through an audited fixture revision',t=>{
  const c=setup(t);
  assert.throws(()=>c.service.read('E'),/supported range/);
  const result=c.service.change('E',request(),actor);
  assert.equal(result.revision,2);
  assert.equal(result.state.rounds[1][0].metricsA.damage,0);
  assert.equal(result.standings[0].tiebreaks[0].value,M);
  const rows=revisions(c.db);
  assert.equal(rows.length,2); assert.equal(rows[0].state_json,c.prior);
  assert.deepEqual(JSON.parse(rows[1].state_json),result.state);
  const audit=c.db.prepare('SELECT actor_identity,actor_role,action,redacted_after_json FROM admin_audit_events').get();
  assert.equal(audit.actor_identity,actor.identity); assert.equal(audit.actor_role,actor.role);
  assert.equal(audit.action,'fixtures.tiebreak_metrics');
  assert.deepEqual(JSON.parse(audit.redacted_after_json),{revision:2,reason:request().reason});
  assert.equal(c.db.isTransaction,false);
  assert.deepEqual(c.service.read('E'),result);
});
test('incomplete repair cannot persist an overflowing counted subtotal',t=>{
  const c=setup(t,{otherOverflow:true});
  assert.throws(()=>c.service.change('E',request(),actor),{code:'fixture_metric_overflow',status:409}); unchanged(c);
});
test('correction of historical overflow requires current revision',t=>{
  const c=setup(t);assert.throws(()=>c.service.change('E',request({damage:0},{revision:0}),actor),/Reload these fixtures/);unchanged(c);
});
test('historical correction requires administrator authority',t=>{
  const c=setup(t);assert.throws(()=>c.service.change('E',request(),{role:'participant',identity:'P'}),{status:409});unchanged(c);
});
test('historical correction requires reason and valid metric input',t=>{
  const c=setup(t);assert.throws(()=>c.service.change('E',request({damage:0},{reason:''}),actor),/Enter the reason/);unchanged(c);
  assert.throws(()=>c.service.change('E',request({damage:-1}),actor),/valid whole-number/);unchanged(c);
});
test('closed, archived and finished tournaments remain unavailable for correction',t=>{
  for(const options of [{status:'closed'},{status:'archived'},{finished:true}]) {
    const c=setup(t,options); assert.throws(()=>c.service.change('E',request(),actor),/Choose an (open|unfinished) tournament/);unchanged(c);
  }
});
test('a failed audit insert rolls back a valid historical repair',t=>{
  const c=setup(t);c.db.exec("CREATE TRIGGER reject_audit BEFORE INSERT ON admin_audit_events BEGIN SELECT RAISE(ABORT,'test audit rejected'); END");
  assert.throws(()=>c.service.change('E',request(),actor),/test audit rejected/);unchanged(c);
});
test('unrelated advancement does not bypass historical ranking validation',t=>{
  const c=setup(t);assert.throws(()=>c.service.change('E',{action:'advance',revision:1,reason:'Advance'},actor),/supported range/);unchanged(c);
});
test('normal metric correction still rejects new overflow',t=>{
  const c=setup(t,{second:0});assert.equal(c.service.read('E').revision,1);
  assert.throws(()=>c.service.change('E',request({damage:1}),actor),{code:'fixture_metric_overflow',status:409});unchanged(c);
});
