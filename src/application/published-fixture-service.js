import { randomUUID } from 'node:crypto';
import { advanceFixtureStage, initialSeeds, publishedFixturePolicy, recordFixtureOutcome, recordFixtureTiebreakMetrics } from '../domain/published-fixtures.js';
import { FIXED_METRIC_TIEBREAKS, fixtureStandings } from '../domain/fixture-standings.js';
import { readGameOpeningSnapshot } from '../persistence/game-opening-snapshot.js';
import { createFixtureLogMetricPreview } from '../persistence/fixture-log-metric-preview.js';
import { createFixtureLogPolicyAuthority } from '../persistence/fixture-log-policy-authority.js';
import { createFixtureBindingRepository } from '../persistence/fixture-binding-repository.js';
import { createAcceptedFixtureResultReader } from '../persistence/accepted-fixture-result-reader.js';
import { createAcceptedPythonLogProvenanceReader } from '../persistence/accepted-python-log-provenance.js';
import { fourNightScoringRosterPredicate } from '../persistence/scoring-roster.js';

export function createPublishedFixtureService({db,artifactsPath}) {
  const latest=db.prepare('SELECT revision,state_json FROM published_fixture_revisions WHERE event_id=? ORDER BY revision DESC LIMIT 1');
  const published=db.prepare(`SELECT configuration_json FROM event_configuration_versions
    WHERE event_id=? ORDER BY configuration_version DESC,event_configuration_id DESC LIMIT 1`);
  function policyFromConfiguration(document) {
    try {
      const compiled=document.rulePackage?.tournamentPolicy;
      if(compiled?.status!=='host_review_required' || !compiled.policy) return null;
      return publishedFixturePolicy(compiled.policy);
    } catch { return null; }
  }
  function approvedPolicy(eventId) {
    try { return policyFromConfiguration(JSON.parse(published.get(eventId)?.configuration_json||'{}')); }
    catch { return null; }
  }
  let bindingRepository;
  function bindings() {
    bindingRepository ??= createFixtureBindingRepository({db,rosterPredicate:fourNightScoringRosterPredicate,
      validatePolicy:(configuration,policy)=>{
        const approved=policyFromConfiguration(configuration);
        return approved!==null && JSON.stringify(approved)===JSON.stringify(policy);
      }});
    return bindingRepository;
  }
  // Internal resolver: caller must hold the shared write transaction, and must
  // separately verify the accepted submission and its policy revision.
  function resolveGameBinding(input) { return bindings().resolve(input); }
  let acceptedResultReader;
  function acceptedResults() {
    acceptedResultReader ??= createAcceptedFixtureResultReader({db,resolveBinding:resolveGameBinding});
    return acceptedResultReader;
  }
  function inspectAcceptedGameResult(input) { return acceptedResults().inspect(input); }
  function verifyAcceptedGameResult(input) { return acceptedResults().verify(input); }
  function inspectOpeningBoundResult(input) { return acceptedResults().inspectOpeningBound(input); }
  function verifyOpeningBoundResult(input) { return acceptedResults().verifyOpeningBound(input); }
  let logProvenanceReader;
  function logProvenance() {
    logProvenanceReader ??= createAcceptedPythonLogProvenanceReader({db,artifactsPath,inspectOpeningBound:inspectOpeningBoundResult});
    return logProvenanceReader;
  }
  function inspectOpeningBoundLogMetric(input) { return logProvenance().inspect(input); }
  function verifyOpeningBoundLogMetric(input) { return logProvenance().verify(input); }
  function inspectArenaBoundLogMetric(input) { return logProvenance().inspectArenaBound(input); }
  function verifyArenaBoundLogMetric(input) { return logProvenance().verifyArenaBound(input); }
  let policyAuthorityReader;
  function inspectPolicyBoundLogMetric(input) {
    policyAuthorityReader ??= createFixtureLogPolicyAuthority({db,artifactsPath,
      inspectPhysicalArenaBound:request=>logProvenance().inspectPhysicalArenaBound(request)});
    return policyAuthorityReader.inspect(input);
  }
  // Transaction-owned internal review only; never route this directly to the
  // public standings or use it as authority for official fixture mutation.
  const previewAcceptedLogMetrics=createFixtureLogMetricPreview({
    db,fixedMetrics:FIXED_METRIC_TIEBREAKS,readOpeningSnapshot:readGameOpeningSnapshot,
    inspectPolicyBound:inspectPolicyBoundLogMetric,
  });
  function loadRevision(eventId) {
    const row=latest.get(eventId);
    return row ? {revision:row.revision,state:JSON.parse(row.state_json)} : {revision:0,state:null};
  }
  function read(eventId) {
    const {revision,state}=loadRevision(eventId);
    const tournamentPolicy=approvedPolicy(eventId);
    if (revision===0) return {revision,state,standings:[],tournamentPolicy};
    return {revision,state,standings:fixtureStandings(state.stageSeeds,state.rounds,state.policy),tournamentPolicy};
  }
  function reject(message) { throw Object.assign(new Error(message),{status:409}); }
  function change(eventId,input,actor) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const event=db.prepare('SELECT format,status FROM events WHERE event_id=?').get(eventId);
      if(!event || ['closed','archived'].includes(event.status))reject('Choose an open tournament.');
      // A reviewed metric correction can repair a historical overflow that
      // makes the previous standings unreadable. Load the exact prior revision
      // without ranking only for this administrator action. The domain range
      // guard and final read still validate the prospective state before commit.
      const metricCorrection=input?.action==='tiebreak_metrics';
      if(metricCorrection && actor?.role!=='administrator')reject('Only an administrator may correct fixture metrics.');
      const {revision,state:prior}=metricCorrection?loadRevision(eventId):read(eventId);
      if(input?.revision!==revision)reject('Reload these fixtures before making another change.');
      let state, gameBinding;
      if(input.action==='configure'){
        if(prior || event.format==='pilot' || !['draft','scheduled'].includes(event.status) ||
          typeof input.rulesReference!=='string' || !input.rulesReference.trim() || input.rulesReference.length>400 ||
          input.confirmPublishedRules!==true)reject('Use the published rules of a scheduled recurring tournament to configure fixtures before play.');
        const roster=db.prepare(`SELECT ep.participant_id, ep.team_assignment, ep.registration_sequence
          FROM event_participants ep JOIN participants p USING(participant_id)
          WHERE ep.event_id=? AND ep.event_role IN ('participant','captain') AND p.deletion_state='active'
          AND ep.withdrawn_from_round IS NULL ORDER BY ep.registration_sequence,ep.participant_id`).all(eventId);
        if(!['individual','team'].includes(input.rosterMode))reject('Choose the roster type published for the event.');
        if(input.rosterMode==='team' && roster.some(row=>!row.team_assignment))reject('Assign all eligible participants to their published teams first.');
        const ids=[...new Set(roster.map(row=>input.rosterMode==='team'?row.team_assignment:row.participant_id))];
        const entrants=ids.map((id,registration)=>({id,registration,rating:Object.hasOwn(input.ratings||{},id)?input.ratings[id]:null,
          group:Object.hasOwn(input.groups||{},id)&&typeof input.groups[id]==='string'?input.groups[id].slice(0,120):null}));
        const policy=approvedPolicy(eventId);
        if(!policy || JSON.stringify(policy)!==JSON.stringify(publishedFixturePolicy(input.policy))) reject('Complete host review of the structured published tournament policy before creating fixtures.');
        state={policy,entrants,rulesReference:input.rulesReference.trim(),rosterMode:input.rosterMode,
          stageIndex:0,stageSeeds:initialSeeds(entrants,policy),withdrawn:[],rounds:[],completed:[],finished:false};
      } else {
        if(!prior || prior.finished)reject('Choose an unfinished tournament with published fixtures.');
        const previousRoundCount = prior.completed.reduce((count, stage) => count + stage.rounds.length, 0);
        if(input.action==='advance')state=advanceFixtureStage(prior);
        else if(input.action==='result')state=recordFixtureOutcome(prior,input);
        else if(input.action==='tiebreak_metrics')state=recordFixtureTiebreakMetrics(prior,input);
        else if(input.action==='bind_game') {
          if(actor?.role!=='administrator' || typeof input.gameId!=='string' || !/^[A-Za-z0-9_-]{1,80}$/.test(input.gameId) ||
             typeof input.reason!=='string' || !input.reason.trim() || input.reason.length>500)reject('Select a planned game and enter the reason for its fixture association.');
          const selection=bindings().bind({eventId,gameId:input.gameId,expectedRevision:revision,
            stageIndex:prior.stageIndex,roundIndex:input.roundIndex,fixtureIndex:input.index});
          gameBinding=selection.binding;
          if(selection.reused) { const result=read(eventId); db.exec('COMMIT'); return {...result,gameBinding,reused:true}; }
          state=prior;
        }
        else if(input.action==='seed' && !prior.rounds.length && prior.stageIndex===0 && Array.isArray(input.seeds) &&
          input.seeds.length===prior.stageSeeds.length && new Set(input.seeds).size===input.seeds.length &&
          input.seeds.every(id=>prior.stageSeeds.includes(id)))state={...prior,stageSeeds:input.seeds};
        else if(input.action==='withdraw' && prior.stageSeeds.includes(input.entrant) && !prior.withdrawn.includes(input.entrant)) {
          const activeRound=previousRoundCount+prior.rounds.length+1;
          const rosterColumn = prior.rosterMode === 'team' ? 'team_assignment' : 'participant_id';
          const changed = db.prepare(`UPDATE event_participants SET withdrawn_from_round=?
            WHERE event_id=? AND ${rosterColumn}=? AND withdrawn_from_round IS NULL`).run(activeRound,eventId,input.entrant);
          if(!changed.changes)reject('The selected entrant is not on the active event roster.');
          state={...prior,withdrawn:[...prior.withdrawn,input.entrant]};
        } else if(input.action==='late_entry' && prior.policy.lateEntry===true &&
          !prior.policy.stages[prior.stageIndex].format.endsWith('_elimination') &&
          !prior.rounds.at(-1)?.some(match=>!match.outcome)) {
          const row=db.prepare(`SELECT ep.participant_id,ep.team_assignment,ep.registration_sequence,p.deletion_state
            FROM event_participants ep JOIN participants p USING(participant_id)
            WHERE ep.event_id=? AND ep.participant_id=?`).get(eventId,input.participantId);
          if(!row || row.deletion_state!=='active')reject('Select an active participant already enrolled in this event.');
          const entrantId=prior.rosterMode==='team'?row.team_assignment:row.participant_id;
          if(!entrantId || prior.entrants.some(item=>item.id===entrantId))reject('This entrant is already scheduled or has no published team assignment.');
          const entrant={id:entrantId,registration:row.registration_sequence,rating:Number.isFinite(input.rating)?input.rating:null,
            group:typeof input.group==='string'?input.group.slice(0,120):null};
          state={...prior,entrants:[...prior.entrants,entrant],stageSeeds:[...prior.stageSeeds,entrantId]};
          db.prepare('UPDATE event_participants SET first_eligible_round=? WHERE event_id=? AND participant_id=?')
            .run(previousRoundCount+prior.rounds.length+1,eventId,row.participant_id);
        }
        else reject('Select an available fixture action.');
      }
      if(typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>500)reject('Enter the reason for this change.');
      db.prepare('INSERT INTO published_fixture_revisions VALUES(?,?,?)').run(eventId,revision+1,JSON.stringify(state));
      db.prepare(`INSERT INTO admin_audit_events(audit_event_id,actor_identity,actor_role,action,target_type,target_id,occurred_at,redacted_after_json)
        VALUES(?,?,?,?,'event',?,?,?)`).run(randomUUID(),actor.identity,actor.role,'fixtures.'+input.action,eventId,new Date().toISOString(),JSON.stringify({revision:revision+1,reason:input.reason.trim(),...(gameBinding?{gameBinding}:{})}));
      const result=read(eventId);
      db.exec('COMMIT');
      return gameBinding?{...result,gameBinding,reused:false}:result;
    } catch(error) {db.exec('ROLLBACK');throw error;}
  }
  return {read,change,resolveGameBinding,inspectAcceptedGameResult,verifyAcceptedGameResult,inspectOpeningBoundResult,verifyOpeningBoundResult,inspectOpeningBoundLogMetric,verifyOpeningBoundLogMetric,inspectArenaBoundLogMetric,verifyArenaBoundLogMetric,previewAcceptedLogMetrics};
}
