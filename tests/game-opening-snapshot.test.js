import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { captureGameOpeningSnapshot, readGameOpeningSnapshot } from '../src/persistence/game-opening-snapshot.js';
import { readClosedRoundOpeningAuthority, matchesRoundOpeningInputs } from '../src/persistence/round-opening-authority.js';

const when='2026-12-14T19:00:00.000Z';
const eventId='E',gameId='G';
const key='a'.repeat(64), hash='b'.repeat(64);
function setup(t) {
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  // Isolated schema harness: actual numbered snapshot and binding migrations,
  // minimal parent tables; full production migration checks run in hosted CI.
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE events(event_id TEXT PRIMARY KEY);
    CREATE TABLE event_configuration_versions(event_configuration_id TEXT PRIMARY KEY,event_id TEXT,configuration_sha256 TEXT);
    CREATE TABLE event_games(event_id TEXT,game_id TEXT PRIMARY KEY,event_configuration_id TEXT,status TEXT,round_number INTEGER,game_number INTEGER,score_kind TEXT,primary_metric TEXT,scoring_night_key TEXT,tournament_phase TEXT,starts_at TEXT,ends_at TEXT,map_name TEXT,battle_mode TEXT,UNIQUE(event_id,game_id));
    CREATE TABLE event_game_evidence_policies(game_id TEXT PRIMARY KEY,policy_version INTEGER,statuses_json TEXT);
    CREATE TABLE published_fixture_revisions(event_id TEXT,revision INTEGER,state_json TEXT,PRIMARY KEY(event_id,revision));
    CREATE TABLE participants(participant_id TEXT PRIMARY KEY,deletion_state TEXT,discord_user_id TEXT,display_name TEXT DEFAULT 'Synthetic');
    CREATE TABLE event_participants(event_id TEXT,participant_id TEXT,event_role TEXT,team_assignment TEXT,first_eligible_round INTEGER,withdrawn_from_round INTEGER,roster_assignment TEXT,PRIMARY KEY(event_id,participant_id));
    CREATE TABLE current_tournament_decisions(event_id TEXT,kind TEXT,subject TEXT);
    CREATE TABLE pilot_setup(event_id TEXT,accepted_json TEXT);
    INSERT INTO events VALUES('E'),('F');
    INSERT INTO event_configuration_versions VALUES('C','E','${hash}'),('D','F','${hash}');
    INSERT INTO event_games VALUES('E','G','C','planned',2,1,'damage','damage','2026-12-14','regular_season','${when}','2026-12-14T20:00:00.000Z','Map','training');
    INSERT INTO published_fixture_revisions VALUES('E',1,'{}'),('E',2,'{}');
    INSERT INTO participants(participant_id,deletion_state,discord_user_id) VALUES('P','active','1'),('Q','active','2'),('L','active','3'),('W','active','4'),('D','deleted','5'),('X','active','6'),('A','active','7');
    INSERT INTO event_participants VALUES('E','P','participant','Blue',1,NULL,NULL),('E','Q','captain','Red',1,NULL,NULL),('E','L','participant','Blue',3,NULL,NULL),('E','W','participant','Red',1,2,NULL),('E','D','participant','Blue',1,NULL,NULL),('E','X','participant','Red',1,NULL,NULL),('E','A','administrator',NULL,1,NULL,NULL),('F','P','participant','Other',1,NULL,NULL);
    INSERT INTO current_tournament_decisions VALUES('E','disqualify','X');
    INSERT INTO event_game_evidence_policies VALUES('G',2,'[{"id":"python_log","status":"optional"}]');`);
  for(const migration of ['0098_fixture_game_bindings.sql','0099_game_opening_snapshots.sql'])db.exec(readFileSync(new URL('../src/persistence/migrations/'+migration,import.meta.url),'utf8'));
  db.prepare('INSERT INTO fixture_game_bindings VALUES(?,?,?,?,?,?,?,?,?,?)').run(eventId,gameId,key,'C',1,2,0,0,0,JSON.stringify(['team','Blue','Red','swiss',false]));
  const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
  const capture=()=>captureGameOpeningSnapshot({db,eventId,gameId,openedAt:when});
  const open=()=>db.prepare("UPDATE event_games SET status='open' WHERE game_id=?").run(gameId);
  const read=()=>readGameOpeningSnapshot({db,eventId,gameId});
  return {db,tx,capture,open,read};
}

test('planned game capture preserves scoped configuration, occurrence policy, fixture revision and eligible roster',t=>{
 const {db,tx,capture,open,read}=setup(t);
 assert.equal(read(),null);
 assert.throws(capture,{code:'transaction_required'});
 const captured=tx(()=>{const value=capture();open();return value;});
 assert.match(captured.snapshotSha256,/^[a-f0-9]{64}$/);
 const {snapshot}=read();
 assert.deepEqual(snapshot.roster,[{participantId:'P',teamId:'Blue',eventRole:'participant'},{participantId:'Q',teamId:'Red',eventRole:'captain'}]);
 assert.equal(snapshot.configurationId,'C'); assert.equal(snapshot.configurationSha256,hash);
 assert.equal(snapshot.fixtureRevision,2); assert.deepEqual(snapshot.fixtureKeys,[key]);
 assert.deepEqual(snapshot.occurrencePolicy,{version:2,items:[{id:'python_log',status:'optional'}]});
 assert.equal(snapshot.scoringNightKey,'2026-12-14'); assert.equal(snapshot.roundNumber,2);
 assert.equal(snapshot.openedAt,when); assert.equal(snapshot.gameId,gameId);
 assert.equal(read().snapshotSha256,captured.snapshotSha256);
 assert.equal(readGameOpeningSnapshot({db,eventId:'F',gameId}),null);
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('bound game cannot open without a snapshot; capture and transition roll back together',t=>{
 const {db,tx,capture,open,read}=setup(t);
 assert.throws(open,/opening snapshot/);
 assert.throws(()=>tx(()=>{capture();open();throw Error('rollback proof');}),/rollback proof/);
 assert.equal(read(),null); assert.equal(db.prepare('SELECT status FROM event_games').get().status,'planned');
 tx(()=>{capture();open();}); assert.equal(db.prepare('SELECT status FROM event_games').get().status,'open');
});

test('reopening or changing live roster and policy does not rewrite historical game opening data',t=>{
 const {db,tx,capture,open,read}=setup(t);
 tx(()=>{capture();open();});const original=read();
 db.exec("UPDATE event_participants SET team_assignment='Red' WHERE participant_id='P' AND event_id='E'; UPDATE event_game_evidence_policies SET policy_version=3,statuses_json='[]'; UPDATE event_games SET status='closed'; UPDATE event_games SET status='open';");
 assert.deepEqual(read(),original);
 assert.throws(()=>tx(capture),{code:'game_not_planned'});
 assert.throws(()=>db.exec('UPDATE game_opening_snapshots SET snapshot_json=\'{}\''),/immutable/);
 assert.throws(()=>db.exec('DELETE FROM game_opening_snapshots'),/immutable/);
});

test('legacy open games are not given invented history, and unbound future games can capture a null override',t=>{
 const {db,tx,read}=setup(t);
 db.exec(`INSERT INTO event_games SELECT event_id,'legacy',event_configuration_id,'open',round_number,2,score_kind,primary_metric,scoring_night_key,tournament_phase,starts_at,ends_at,map_name,battle_mode FROM event_games WHERE game_id='G';`);
 assert.equal(readGameOpeningSnapshot({db,eventId,gameId:'legacy'}),null);
 assert.throws(()=>tx(()=>captureGameOpeningSnapshot({db,eventId,gameId:'legacy',openedAt:when})),{code:'game_not_planned'});
 db.exec(`INSERT INTO event_games SELECT event_id,'new',event_configuration_id,'planned',round_number,3,score_kind,primary_metric,scoring_night_key,tournament_phase,starts_at,ends_at,map_name,battle_mode FROM event_games WHERE game_id='G';`);
 tx(()=>{captureGameOpeningSnapshot({db,eventId,gameId:'new',openedAt:when});db.exec("UPDATE event_games SET status='open' WHERE game_id='new'");});
 const result=readGameOpeningSnapshot({db,eventId,gameId:'new'}).snapshot;
 assert.equal(result.occurrencePolicy,null);assert.deepEqual(result.fixtureKeys,[]);assert.equal(result.fixtureRevision,null);
 assert.equal(read(),null);
});

test('unknown or cross-event game is rejected and malformed policy fails closed',t=>{
 const {db,tx,capture,read}=setup(t);
 assert.throws(()=>tx(()=>captureGameOpeningSnapshot({db,eventId:'F',gameId,openedAt:when})),{code:'game_not_planned'});
 db.exec("UPDATE event_game_evidence_policies SET statuses_json='not-json'");
 assert.throws(()=>tx(capture),{code:'invalid_opening_policy'});
 assert.equal(read(),null);
});


test('closed round scoring receipts bind the exact opening cohort and per-game digests',t=>{
 const {db,tx,capture,open}=setup(t);
 tx(()=>{capture();open();});
 db.exec("UPDATE event_games SET status='closed' WHERE game_id='G';");
 const authority=readClosedRoundOpeningAuthority({db,eventId:'E',roundNumber:2});
 assert.deepEqual(authority.blockers,[]);
 const receipt={openingSnapshots:authority.openings,players:authority.participants.map(p=>({
  id:p.participant_id,games:[{gameId:'G',openingSnapshotSha256:authority.openings[0].snapshotSha256}]
 }))};
 assert.equal(matchesRoundOpeningInputs(authority,receipt),true);
 assert.equal(matchesRoundOpeningInputs(authority,{...receipt,players:[null,...receipt.players.slice(1)]}),false);
 assert.equal(matchesRoundOpeningInputs(authority,{...receipt,players:[{...receipt.players[0],games:[null]},...receipt.players.slice(1)]}),false);
 db.exec("UPDATE event_participants SET withdrawn_from_round=2 WHERE event_id='E' AND participant_id='P';");
 const after=readClosedRoundOpeningAuthority({db,eventId:'E',roundNumber:2});
 assert.equal(matchesRoundOpeningInputs(after,receipt),true);
 assert.equal(matchesRoundOpeningInputs(after,{...receipt,players:receipt.players.slice(1)}),false);
 assert.equal(matchesRoundOpeningInputs(after,{...receipt,openingSnapshots:[]}),false);
 db.exec("INSERT INTO current_tournament_decisions VALUES('E','disqualify','P');");
 const blocked=readClosedRoundOpeningAuthority({db,eventId:'E',roundNumber:2});
 assert.equal(matchesRoundOpeningInputs(blocked,receipt),false);
});
