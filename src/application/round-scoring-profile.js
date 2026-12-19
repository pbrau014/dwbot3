import { createHash } from 'node:crypto';
import { createRoundScoringPreviewService } from './round-scoring-preview.js';
import { validateEventScoringCoefficientProfile } from '../persistence/event-scoring-coefficients-repository.js';

export function createRoundScoringProfileService({eventGamesRepository,eventConfigurationsRepository,eventScoringCoefficientsRepository}) {
  if(typeof eventGamesRepository?.getRoundEvidence!=='function' || typeof eventConfigurationsRepository?.getLatest!=='function' ||
     typeof eventScoringCoefficientsRepository?.getLatest!=='function' || typeof eventScoringCoefficientsRepository?.save!=='function') {
    throw new Error('Round-scoped scoring coefficient dependencies are required.');
  }
  const previewService=createRoundScoringPreviewService({eventGamesRepository,eventConfigurationsRepository,eventScoringCoefficientsRepository});

  function get({eventId,roundNumber,actor}={}) {
    if(actor?.role!=='administrator') throw new Error('Scoring coefficient controls require an administrator.');
    const evidence=eventGamesRepository.getRoundEvidence({eventId,roundNumber});
    const nightKeys=Array.isArray(evidence.scoringNightKeysInRound)?evidence.scoringNightKeysInRound:[];
    if(nightKeys.length!==1 || typeof nightKeys[0]!=='string') return Object.freeze({ready:false,blockers:[{code:'scoring_night_key_is_ambiguous'}]});
    const scoreKind=evidence.games?.find(game=>game.status!=='void')?.score_kind;
    if(!['damage','kills','race','grand'].includes(scoreKind)) return Object.freeze({ready:false,blockers:[{code:'scoring_formula_unavailable'}]});
    const configuration=eventConfigurationsRepository.getLatest({eventId});
    const compiled=configuration?.configuration?.rulePackage?.compiledScoringProfile;
    if(!compiled?.coefficientsReady && !compiled?.ready || !compiled.profile || compiled.profile?.gamesPerPlayer!==7 && evidence.gamesPerPlayer!==1 || !compiled.profile[scoreKind]) return Object.freeze({ready:false,blockers:[{code:'confirmed_scoring_profile_unavailable'}]});
    if(evidence.games.some(game=>game.event_configuration_id!==configuration.event_configuration_id)) return Object.freeze({ready:false,blockers:[{code:'round_configuration_is_not_current'}]});
    const profile=eventScoringCoefficientsRepository.getLatest({eventId,scoringNightKey:nightKeys[0],eventConfigurationId:configuration.event_configuration_id});
    if(profile && profile.scoreKind!==scoreKind) return Object.freeze({ready:false,blockers:[{code:'saved_scoring_profile_formula_mismatch'}]});
    const poolScheduleChoice=configuration.configuration?.rulePackage?.prizeConfiguration?.equationPoolSchedule?.choiceId||null;
    const phases=Array.isArray(evidence.nightPhases)?[...new Set(evidence.nightPhases.filter(value=>typeof value==='string'))]:[];
    if(poolScheduleChoice==='amount_by_phase'&&phases.length!==1) return Object.freeze({ready:false,blockers:[{code:'scoring_night_phase_missing_or_ambiguous'}]});
    const tournamentPhase=poolScheduleChoice==='amount_by_phase'?phases[0]:null;
    const phasePool=poolScheduleChoice==='amount_by_phase'&&typeof eventScoringCoefficientsRepository.getLatestPhasePool==='function'
      ?eventScoringCoefficientsRepository.getLatestPhasePool({eventId,tournamentPhase,eventConfigurationId:configuration.event_configuration_id}):null;
    const baseSettings=profile?.settings||compiled.profile[scoreKind];
    const settings=poolScheduleChoice==='amount_by_phase'&&!profile&&phasePool
      ?Object.freeze({...baseSettings,pool:phasePool.poolAmount}):baseSettings;
    return Object.freeze({ready:true,eventId,roundNumber,scoringNightKey:nightKeys[0],scoreKind,configurationId:configuration.event_configuration_id,
      configurationSha256:configuration.configuration_sha256,profileVersion:profile?.profileVersion??0,profileSha256:profile?.profileSha256??null,
      settings,classWeights:profile?.classWeights||compiled.profile.classWeights,
      poolScheduleChoice,poolAssignmentRequired:poolScheduleChoice==='amount_by_night'||(poolScheduleChoice==='amount_by_phase'&&!profile&&!phasePool),nightOverride:Boolean(profile),
      tournamentPhase,phasePoolVersion:phasePool?.profileVersion??null,phasePoolSha256:phasePool?.profileSha256??null,
      neutralCoefficient:1,minimumCoefficient:0.1,maximumCoefficient:5,step:0.1,authoritative:false});
  }

  function preview({eventId,roundNumber,actor,settings,classWeights,expectedVersion}={}) {
    const current=get({eventId,roundNumber,actor});
    if(!current.ready) return Object.freeze({ready:false,blockers:current.blockers});
    if(expectedVersion!==current.profileVersion) return Object.freeze({ready:false,blockers:[{code:'scoring_profile_version_conflict'}]});
    let normalized;
    try { normalized=validateEventScoringCoefficientProfile(current.scoreKind,settings,classWeights); }
    catch { return Object.freeze({ready:false,blockers:[{code:'invalid_scoring_coefficient_values'}]}); }
    const evidence=eventGamesRepository.getRoundEvidence({eventId,roundNumber});
    const scheduled=evidence.games.filter(game=>game.status!=='void');
    if(scheduled.length && scheduled.every(game=>game.status==='planned' && game.event_configuration_id===current.configurationId &&
        game.score_kind===current.scoreKind) && evidence.assignments?.length===0) {
      // Nothing has been played yet. Bind the preview to the actual schedule and
      // prior coefficients, so rescheduling or opening play invalidates the form.
      const previewToken=createHash('sha256').update(JSON.stringify({current,normalized,
        schedule:scheduled.map(game=>[game.game_id,game.starts_at,game.ends_at,game.primary_metric])})).digest('hex');
      return Object.freeze({ready:true,authoritative:false,preplay:true,eventId,roundNumber,scoringNightKey:current.scoringNightKey,
        scoreKind:current.scoreKind,configurationId:current.configurationId,expectedVersion:current.profileVersion,
        priorSettings:current.settings,priorClassWeights:current.classWeights,settings:normalized.settings,
        classWeights:normalized.classWeights,priorInputsHash:null,proposedInputsHash:null,previewToken,impact:Object.freeze([])});
    }
    const before=previewService.previewConfirmed({eventId,roundNumber,actor,allowPoolConfigurationPreview:true});
    const after=previewService.preview({eventId,roundNumber,actor,classWeights:normalized.classWeights,settings:normalized.settings});
    const priorBlockers=before.ready?[]:(before.blockers||[]).filter(item=>!String(item.code||'').includes('pool'));
    if(priorBlockers.length || !after.ready) return Object.freeze({ready:false,blockers:[...priorBlockers,...(after.blockers||[])]});
    const oldById=new Map((before.calculation?.results||[]).map(item=>[item.participantId,item.score]));
    const impact=after.calculation.results.map(item=>Object.freeze({participantId:item.participantId,priorScore:oldById.get(item.participantId)??null,proposedScore:item.score,
      delta:oldById.has(item.participantId)?item.score-oldById.get(item.participantId):null}));
    const snapshot={eventId,roundNumber,scoringNightKey:current.scoringNightKey,configurationId:current.configurationId,configurationSha256:current.configurationSha256,
      profileVersion:current.profileVersion,settings:normalized.settings,classWeights:normalized.classWeights,beforeInputsHash:before.calculation?.inputsHash??null,afterInputsHash:after.calculation.inputsHash};
    const previewToken=createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
    return Object.freeze({ready:true,authoritative:false,eventId,roundNumber,scoringNightKey:current.scoringNightKey,scoreKind:current.scoreKind,
      configurationId:current.configurationId,expectedVersion:current.profileVersion,settings:normalized.settings,classWeights:normalized.classWeights,
      priorInputsHash:before.calculation?.inputsHash??null,proposedInputsHash:after.calculation.inputsHash,previewToken,impact:Object.freeze(impact)});
  }

  function save({eventId,roundNumber,actor,settings,classWeights,expectedVersion,previewToken,reason,createdAt}={}) {
    const checked=preview({eventId,roundNumber,actor,settings,classWeights,expectedVersion});
    if(!checked.ready || typeof previewToken!=='string' || previewToken!==checked.previewToken) throw Object.assign(new Error('A current successful impact preview is required before saving.'),{code:'scoring_profile_preview_required'});
    return eventScoringCoefficientsRepository.save({eventId,eventConfigurationId:checked.configurationId,scoringNightKey:checked.scoringNightKey,scoreKind:checked.scoreKind,
      settings:checked.settings,classWeights:checked.classWeights,expectedVersion,actor,reason,createdAt});
  }

  return Object.freeze({get,preview,save});
}

