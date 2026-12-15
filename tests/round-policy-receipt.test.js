import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readRoundPolicySha256 } from '../src/persistence/round-evidence-receipt.js';
const hash=s=>createHash('sha256').update(s).digest('hex');
function fixture(phase=true){
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE event_configuration_versions(event_id TEXT,event_configuration_id TEXT,configuration_version INTEGER,configuration_json TEXT,configuration_sha256 TEXT);
 CREATE TABLE events(event_id TEXT,scoring_rule_set_id TEXT);
 CREATE TABLE scoring_rule_sets(rule_set_id TEXT,source_sha256 TEXT,status TEXT);
 CREATE TABLE event_scoring_coefficient_versions(event_id TEXT,event_configuration_id TEXT,scoring_night_key TEXT,scoring_profile_id TEXT,score_kind TEXT,profile_version INTEGER,settings_json TEXT,class_weights_json TEXT,profile_sha256 TEXT);
 CREATE TABLE event_scoring_phase_pool_versions(event_id TEXT,event_configuration_id TEXT,tournament_phase TEXT,phase_pool_id TEXT,profile_version INTEGER,pool_amount REAL,profile_sha256 TEXT);
 INSERT INTO events VALUES('e1','r1'),('e2','r2');
 INSERT INTO scoring_rule_sets VALUES('r1','source1','active'),('r2','source2','active');`);
 const json=JSON.stringify({rulePackage:{prizeConfiguration:{equationPoolSchedule:{choiceId:phase?'amount_by_phase':'fixed'}}}});
 db.prepare('INSERT INTO event_configuration_versions VALUES(?,?,?,?,?)').run('e1','c1',1,json,hash(json));
 const scope={eventId:'e1',configurationId:'c1',scoringNightKey:'2026-11-08',nightPhases:['pilot']};
 const read=(s=scope)=>readRoundPolicySha256(db,s);
 const addProfile=(version,event='e1',night='2026-11-08',config='c1',settings='{"pool":10}')=>db.prepare('INSERT INTO event_scoring_coefficient_versions VALUES(?,?,?,?,?,?,?,?,?)').run(event,config,night,'profile'+version,'damage',version,settings,'{}','hash'+version);
 const addPool=(version,phase='pilot',event='e1',config='c1')=>db.prepare('INSERT INTO event_scoring_phase_pool_versions VALUES(?,?,?,?,?,?,?)').run(event,config,phase,'pool'+version,version,100,'hash'+version);
 return {db,scope,read,addProfile,addPool};
}
const cases=[
 ['stable digest',f=>assert.equal(f.read(),f.read())],
 ['first override',f=>{const old=f.read();f.addProfile(1);assert.notEqual(f.read(),old)}],
 ['same numeric settings newer revision',f=>{f.addProfile(1);const old=f.read();f.addProfile(2);assert.notEqual(f.read(),old)}],
 ['older profile ignored',f=>{f.addProfile(2);const old=f.read();f.addProfile(1);assert.equal(f.read(),old)}],
 ['other night isolated',f=>{const old=f.read();f.addProfile(1,'e1','2026-11-09');assert.equal(f.read(),old)}],
 ['other event isolated',f=>{const old=f.read();f.addProfile(1,'e2');assert.equal(f.read(),old)}],
 ['other configuration isolated',f=>{const old=f.read();f.addProfile(1,'e1','2026-11-08','old');assert.equal(f.read(),old)}],
 ['phase pool revision',f=>{const old=f.read();f.addPool(1);assert.notEqual(f.read(),old);const next=f.read();f.addPool(2);assert.notEqual(f.read(),next)}],
 ['unrelated phase isolated',f=>{const old=f.read();f.addPool(1,'postseason');assert.equal(f.read(),old)}],
 ['retired rule blocked',f=>{f.db.exec("UPDATE scoring_rule_sets SET status='retired' WHERE rule_set_id='r1'");assert.equal(f.read(),null)}],
 ['invalid config hash blocked',f=>{f.db.exec("UPDATE event_configuration_versions SET configuration_sha256='bad'");assert.equal(f.read(),null)}],
 ['superseded config blocked',f=>{f.db.exec("INSERT INTO event_configuration_versions SELECT event_id,'c2',2,configuration_json,configuration_sha256 FROM event_configuration_versions WHERE event_configuration_id='c1'");assert.equal(f.read(),null)}],
 ['ambiguous night/phase blocked',f=>{assert.equal(f.read({...f.scope,scoringNightKey:null}),null);assert.equal(f.read({...f.scope,nightPhases:['pilot','postseason']}),null)}],
 ['current rule source changes digest',f=>{const old=f.read();f.db.exec("UPDATE scoring_rule_sets SET source_sha256='new' WHERE rule_set_id='r1'");assert.notEqual(f.read(),old)}],
];
for(const [name,fn] of cases)test(name,()=>{const f=fixture();try{assert.match(f.read(),/^[a-f0-9]{64}$/);fn(f)}finally{f.db.close()}});
test('phase pools irrelevant under non-phase policy',()=>{const f=fixture(false);try{const old=f.read();f.addPool(1);assert.equal(f.read(),old)}finally{f.db.close()}});
