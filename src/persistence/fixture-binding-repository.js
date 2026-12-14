import { deriveFixtureBinding, resolveFixtureBinding } from '../domain/fixture-identity.js';
// Transaction ownership stays with the existing fixture/result service.
const fail=code=>{throw Object.assign(new Error(code),{code,status:409});};
export function createFixtureBindingRepository({db,rosterPredicate,validatePolicy}) {
  const gameRow=db.prepare(`SELECT g.event_id AS eventId,g.game_id AS gameId,g.event_configuration_id AS configurationId,
    g.status,g.round_number AS roundNumber,c.configuration_json AS configurationJson
    FROM event_games g JOIN event_configuration_versions c ON c.event_configuration_id=g.event_configuration_id AND c.event_id=g.event_id
    WHERE g.event_id=? AND g.game_id=?`);
  const rows=db.prepare('SELECT event_id AS eventId,revision,state_json FROM published_fixture_revisions WHERE event_id=? AND revision>=? ORDER BY revision');
  const lookup=db.prepare('SELECT * FROM fixture_game_bindings WHERE event_id=? AND game_id=? AND fixture_key=?');
  const list=db.prepare('SELECT * FROM fixture_game_bindings WHERE event_id=? AND game_id=? ORDER BY stage_index,round_index,fixture_index');
  const memberRow=db.prepare(`SELECT ep.event_id AS eventId,ep.participant_id AS participantId,ep.team_assignment AS teamId
    FROM event_participants ep JOIN participants p USING(participant_id)
    WHERE ep.event_id=? AND ep.participant_id=? AND p.deletion_state='active' AND ep.event_role IN ('participant','captain')
    AND ep.first_eligible_round<=? AND (ep.withdrawn_from_round IS NULL OR ep.withdrawn_from_round>?) AND ${rosterPredicate('ep','p')}`);
  const insert=db.prepare(`INSERT INTO fixture_game_bindings(event_id,game_id,fixture_key,configuration_id,origin_revision,selection_revision,stage_index,round_index,fixture_index,identity_json)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);
  function tx(){if(!db.isTransaction)fail('transaction_required');}
  function game(eventId,gameId){const g=gameRow.get(eventId,gameId);if(!g)fail('scope_mismatch');return g;}
  function history(eventId,first=1){return rows.all(eventId,first).map(({state_json,...r})=>({...r,state:JSON.parse(state_json)}));}
  function fromRow(r){return {eventId:r.event_id,gameId:r.game_id,configurationId:r.configuration_id,originRevision:r.origin_revision,
    stageIndex:r.stage_index,roundIndex:r.round_index,fixtureIndex:r.fixture_index,identity:JSON.parse(r.identity_json),fixtureKey:r.fixture_key};}
  function bind({eventId,gameId,expectedRevision,stageIndex,roundIndex,fixtureIndex}) {
    tx(); const g=game(eventId,gameId), h=history(eventId);
    const b=deriveFixtureBinding({game:g,history:h,expectedRevision,locator:{stageIndex,roundIndex,fixtureIndex}});
    // The scheduled game's immutable config must authorize the fixture policy.
    if(!validatePolicy(JSON.parse(g.configurationJson),h.at(-1).state.policy))fail('fixture_configuration_mismatch');
    const prior=lookup.get(eventId,gameId,b.fixtureKey);
    if(prior){if(JSON.stringify(fromRow(prior))!==JSON.stringify(b))fail('binding_conflict');return Object.freeze({binding:b,reused:true});}
    const [mode,a,c]=b.identity;
    const entrants=new Set([a,c].filter(x=>x!==null));
    if(list.all(eventId,gameId).some(r=>{const [m,x,y]=JSON.parse(r.identity_json);return m!==mode||entrants.has(x)||entrants.has(y);}))fail('ambiguous_fixture_assignment');
    insert.run(eventId,gameId,b.fixtureKey,b.configurationId,b.originRevision,expectedRevision,b.stageIndex,b.roundIndex,b.fixtureIndex,JSON.stringify(b.identity));
    return Object.freeze({binding:b,reused:false});
  }
  function resolve({eventId,gameId,fixtureKey,expectedRevision,participantId}) {
    tx();const g=game(eventId,gameId),r=lookup.get(eventId,gameId,fixtureKey);if(!r)fail('binding_missing');
    const member=memberRow.get(eventId,participantId,g.roundNumber,g.roundNumber);if(!member)fail('not_eligible');
    return resolveFixtureBinding({binding:fromRow(r),game:g,history:history(eventId,r.origin_revision),expectedRevision,member:{...member,eligible:true}});
  }
  return Object.freeze({bind,resolve});
}
