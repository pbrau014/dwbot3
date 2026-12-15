const LOG_METRICS = Object.freeze(['damage','kills']);
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const HASH = /^[a-f0-9]{64}$/;
const fail = code => { throw Object.assign(new Error(code), {code,status:409}); };
const validId = value => typeof value === 'string' && ID.test(value);
const validHash = value => typeof value === 'string' && HASH.test(value);
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);

// Internal read-only candidate preview. All identities/rosters come from the
// database and trusted policy-bound reader, not caller-supplied metric values.
// Each selected contribution requires physical and frozen policy authority.
// This does not authorize a team scoreboard or modify official fixture revisions.
export function createFixtureLogMetricPreview({db,fixedMetrics,readOpeningSnapshot,inspectPolicyBound}) {
  return function preview({eventId,fixtureKey,expectedRevision}={}) {
    if (!db.isTransaction) fail('transaction_required');
    if (!validId(eventId) || !validHash(fixtureKey) || !Number.isSafeInteger(expectedRevision) || expectedRevision<1) fail('invalid_fixture_identity');
    const latest=db.prepare('SELECT revision,state_json FROM published_fixture_revisions WHERE event_id=? ORDER BY revision DESC LIMIT 1').get(eventId);
    if (!latest || latest.revision!==expectedRevision) fail('stale_fixture_revision');
    const state=JSON.parse(latest.state_json);
    if (state.finished || !same(state.policy?.tiebreaks,fixedMetrics)) fail('fixture_unavailable');
    const games=db.prepare(`SELECT b.game_id AS gameId,b.configuration_id AS configurationId,b.stage_index AS stageIndex,
      b.round_index AS roundIndex,b.fixture_index AS fixtureIndex,b.identity_json AS identityJson,
      g.event_configuration_id AS gameConfigurationId,g.status
      FROM fixture_game_bindings b JOIN event_games g ON g.event_id=b.event_id AND g.game_id=b.game_id
      WHERE b.event_id=? AND b.fixture_key=? ORDER BY b.game_id`).all(eventId,fixtureKey);
    if (!games.length || new Set(games.map(g=>g.gameId)).size!==games.length) fail('fixture_games_unavailable');
    const first=games[0], match=state.rounds?.[first.roundIndex]?.[first.fixtureIndex];
    if (first.stageIndex!==state.stageIndex || !match?.outcome || match.bye || !['individual','team'].includes(state.rosterMode) || typeof match.a!=='string' || !match.a || !(match.b===null || typeof match.b==='string' && match.b && match.b!==match.a)) fail('fixture_unavailable');
    const identity=[state.rosterMode,match.a,match.b,match.lane,false];
    if (games.some(g=>!validId(g.gameId) || !validId(g.configurationId) || g.configurationId!==g.gameConfigurationId || g.stageIndex!==first.stageIndex || g.roundIndex!==first.roundIndex || g.fixtureIndex!==first.fixtureIndex || !same(JSON.parse(g.identityJson),identity))) fail('fixture_game_scope_conflict');
    if (games.some(g=>!['closed','void'].includes(g.status))) fail('fixture_games_unfinished');
    const closed=games.filter(g=>g.status==='closed');
    if (!closed.length) fail('fixture_games_unavailable');
    const sides=match.b===null?['a']:['a','b'];
    const expected=new Map(), receipts=[], arenaOwners=new Map();
    const assignments=db.prepare(`SELECT s.submission_id AS submissionId,s.status FROM submissions s
      JOIN submission_game_assignments a USING(submission_id)
      WHERE s.event_id=? AND a.game_id=? AND s.participant_id=? ORDER BY s.submission_id LIMIT 2`);
    const records=db.prepare('SELECT record_id AS recordId,selected_at AS selectedAt FROM reconciled_records WHERE submission_id=? ORDER BY selected_at DESC,record_id DESC LIMIT 2');
    const fields=db.prepare('SELECT selected_python_log_candidate_id AS candidateId FROM reconciled_fields WHERE record_id=? AND field_name=? LIMIT 2');
    for (const g of closed) {
      const opening=readOpeningSnapshot({db,eventId,gameId:g.gameId});
      const snapshot=opening?.snapshot;
      if (!validHash(opening?.snapshotSha256) || snapshot?.eventId!==eventId || snapshot.gameId!==g.gameId || snapshot.configurationId!==g.configurationId || !Array.isArray(snapshot.fixtureKeys) || snapshot.fixtureKeys.filter(k=>k===fixtureKey).length!==1 || !Array.isArray(snapshot.roster)) fail('fixture_opening_scope_conflict');
      if (snapshot.roster.some(m=>!validId(m?.participantId) || !['participant','captain'].includes(m.eventRole)) || new Set(snapshot.roster.map(m=>m.participantId)).size!==snapshot.roster.length) fail('fixture_opening_roster_conflict');
      const members=snapshot.roster.map(m=>({participantId:m.participantId,entrant:state.rosterMode==='team'?m.teamId:m.participantId})).filter(m=>m.entrant===match.a || match.b!==null && m.entrant===match.b).map(m=>({...m,side:m.entrant===match.a?'a':'b'}));
      if (sides.some(side=>!members.some(m=>m.side===side))) fail('fixture_opening_roster_conflict');
      let arena=null;
      for (const member of members.sort((a,b)=>a.participantId.localeCompare(b.participantId))) {
        const list=expected.get(member.side)??[];
        const contribution={values:new Map()};list.push(contribution);expected.set(member.side,list);
        const assigned=assignments.all(eventId,g.gameId,member.participantId);
        if (assigned.length>1) fail('ambiguous_fixture_submission');
        if (assigned.length===0 || assigned[0].status!=='completed') continue;
        const {submissionId}=assigned[0];
        const [record,next]=records.all(submissionId);
        if (!record) continue;
        if (next && next.selectedAt===record.selectedAt) fail('ambiguous_result_revision');
        for (const metric of LOG_METRICS) {
          const selected=fields.all(record.recordId,metric);
          if (selected.length>1) fail('ambiguous_metric_selection');
          if (!selected[0]?.candidateId) continue;
          if (typeof inspectPolicyBound!=='function') fail('fixture_policy_authority_unavailable');
          const result=inspectPolicyBound({eventId,gameId:g.gameId,fixtureKey,expectedRevision,submissionId,recordId:record.recordId,metric});
          if (!result || result.eventId!==eventId || result.gameId!==g.gameId || result.fixtureKey!==fixtureKey || result.currentRevision!==expectedRevision || result.configurationId!==g.configurationId || result.openingSnapshotSha256!==opening.snapshotSha256 || result.participantId!==member.participantId || result.side!==member.side || result.measurementScope!=='participant' || result.submissionId!==submissionId || result.recordId!==record.recordId || result.selectedAt!==record.selectedAt || result.candidateId!==selected[0].candidateId || result.metric!==metric) fail('fixture_metric_scope_conflict');
          if (!Number.isSafeInteger(result.value) || result.value<0 || !validHash(result.arenaBoundRevision) || typeof result.arenaUniqueId!=='string' || !/^\d{1,40}$/.test(result.arenaUniqueId) || /^0+$/.test(result.arenaUniqueId)) fail('invalid_fixture_metric');
          if (!validHash(result.physicalArenaBoundRevision) || !validHash(result.policyBoundRevision)) fail('fixture_policy_authority_unavailable');
          const canonicalArena=result.arenaUniqueId.replace(/^0+/,'');
          if (arena!==null && arena!==canonicalArena || arenaOwners.has(canonicalArena) && arenaOwners.get(canonicalArena)!==g.gameId) fail('fixture_arena_conflict');
          arena=canonicalArena;arenaOwners.set(arena,g.gameId);
          contribution.values.set(metric,result.value);
          receipts.push(Object.freeze({gameId:g.gameId,participantId:member.participantId,submissionId,recordId:record.recordId,metric,value:result.value,selectedAt:record.selectedAt,candidateId:result.candidateId,arenaUniqueId:canonicalArena,arenaBoundRevision:result.arenaBoundRevision,physicalArenaBoundRevision:result.physicalArenaBoundRevision,policyBoundRevision:result.policyBoundRevision}));
        }
      }
    }
    const sideTotals={};
    for (const side of sides) {
      const totals={};
      for (const metric of LOG_METRICS) {
        const values=expected.get(side).map(c=>c.values.get(metric));
        if (values.some(v=>v===undefined)) continue;
        let total=0;
        for (const value of values) { total+=value;if (!Number.isSafeInteger(total)) fail('fixture_metric_overflow'); }
        totals[metric]=total;
      }
      sideTotals[side]=Object.freeze(totals);
    }
    const expectedReceipts=[...expected.values()].reduce((count,contributions)=>count+contributions.length*LOG_METRICS.length,0);
    // Completeness here is limited to expected contributions from bound games.
    const completeEvidence=expectedReceipts>0 && receipts.length===expectedReceipts;
    return Object.freeze({eventId,fixtureKey,revision:expectedRevision,status:'review_required',official:false,
      sideTotals:Object.freeze(sideTotals),receipts:Object.freeze(receipts),unqualifiedMetrics:Object.freeze(fixedMetrics.filter(m=>!LOG_METRICS.includes(m))),
      blockers:Object.freeze([...(completeEvidence?[]:['physical_evidence_not_revalidated','evidence_policy_not_approved']),'actual_playing_roster_not_verified','complete_fixture_schedule_not_verified','manual_and_team_authority_not_reconciled'])});
  };
}
