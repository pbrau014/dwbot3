import { mapRoundScoringInputs } from '../scoring/round-input-mapping.js';
import { scoreDWBOTEvent, SCORING_VERSION } from '../scoring/workbook-scorer.js';
import { createTournamentPrizePoolSummaryService } from './tournament-prize-pool-summary.js';
export function createRoundScoringPreviewService({eventGamesRepository,eventConfigurationsRepository,eventScoringCoefficientsRepository=null}) {
 if(typeof eventGamesRepository?.getRoundEvidence!=='function') throw new Error('Round evidence repository is required.');
 const prizePoolSummary=typeof eventGamesRepository?.list==='function'&&typeof eventConfigurationsRepository?.getLatest==='function'&&typeof eventScoringCoefficientsRepository?.getLatest==='function'
  ?createTournamentPrizePoolSummaryService({eventGamesRepository,eventConfigurationsRepository,eventScoringCoefficientsRepository}):null;
 function preview({eventId,roundNumber,actor,classWeights,settings}) {
  if(actor?.role!=='administrator') throw new Error('Round scoring preview requires an administrator.');
  const evidence=eventGamesRepository.getRoundEvidence({eventId,roundNumber});
  const mapped=mapRoundScoringInputs({evidence,classWeights,tierPower:settings?.tierPower});
  if(!mapped.ready) return Object.freeze({preview:true,authoritative:false,ready:false,blockers:mapped.blockers});
  const calculation=scoreDWBOTEvent({kind:mapped.scoreKind,metricCode:mapped.metricCode,players:mapped.players,settings,singleGamePilot:evidence.singleGamePilot,gamesPerPlayer:evidence.gamesPerPlayer});
  return Object.freeze({preview:true,authoritative:false,ready:true,eventId,roundNumber,configurationId:mapped.configurationId,calculation});
 }
 function previewConfirmed({eventId,roundNumber,actor,allowPoolConfigurationPreview=false,insideTransaction=false}) {
  if(actor?.role!=='administrator') throw new Error('Round scoring preview requires an administrator.');
  const configuration=eventConfigurationsRepository?.getLatest({eventId});
  const compiled=configuration?.configuration?.rulePackage?.compiledScoringProfile;
  const evidence=eventGamesRepository.getRoundEvidence({eventId,roundNumber,...(insideTransaction?{insideTransaction:true}:{})});
  if(Object.hasOwn(evidence,'scoringPolicySha256')&&!/^[a-f0-9]{64}$/.test(evidence.scoringPolicySha256||'')) return Object.freeze({preview:true,authoritative:false,ready:false,blockers:[{code:'current_round_scoring_policy_unavailable'}]});
  if((!compiled?.coefficientsReady&&!compiled?.ready) || !compiled.profile || compiled.profile?.formulaProfile!==SCORING_VERSION || compiled.profile.gamesPerPlayer!==7 && evidence.gamesPerPlayer!==1) return Object.freeze({preview:true,authoritative:false,ready:false,blockers:[{code:'confirmed_scoring_profile_unavailable'}]});
  const initialScoreKind=evidence.games?.find(game=>game.status!=='void')?.score_kind;
  const initialTierPower=compiled.profile?.[initialScoreKind]?.tierPower;
  const mapped=mapRoundScoringInputs({evidence,classWeights:compiled.profile.classWeights,tierPower:initialTierPower});
  if(!mapped.ready) return Object.freeze({preview:true,authoritative:false,ready:false,blockers:mapped.blockers});
  if(mapped.configurationId!==configuration.event_configuration_id) return Object.freeze({preview:true,authoritative:false,ready:false,blockers:[{code:'round_configuration_is_not_current'}]});
  const nightKeys=Array.isArray(evidence.scoringNightKeysInRound)?evidence.scoringNightKeysInRound:[];
  if(eventScoringCoefficientsRepository && (nightKeys.length!==1 || typeof nightKeys[0]!=='string')) return Object.freeze({preview:true,authoritative:false,ready:false,blockers:[{code:'scoring_night_key_is_ambiguous'}]});
  const coefficientProfile=eventScoringCoefficientsRepository?eventScoringCoefficientsRepository.getLatest({eventId,scoringNightKey:nightKeys[0],eventConfigurationId:configuration.event_configuration_id})||null:null;
  if(coefficientProfile && coefficientProfile.scoreKind!==mapped.scoreKind) return Object.freeze({preview:true,authoritative:false,ready:false,blockers:[{code:'saved_scoring_profile_formula_mismatch'}]});
  const poolScheduleChoice=configuration.configuration?.rulePackage?.prizeConfiguration?.equationPoolSchedule?.choiceId||null;
  const phases=Array.isArray(evidence.nightPhases)?[...new Set(evidence.nightPhases.filter(value=>typeof value==='string'))]:[];
  if(poolScheduleChoice==='amount_by_phase'&&phases.length!==1) return Object.freeze({preview:true,authoritative:false,ready:false,blockers:[{code:'scoring_night_phase_missing_or_ambiguous'}]});
  const tournamentPhase=poolScheduleChoice==='amount_by_phase'?phases[0]:null;
  const phasePool=tournamentPhase&&typeof eventScoringCoefficientsRepository?.getLatestPhasePool==='function'
    ?eventScoringCoefficientsRepository.getLatestPhasePool({eventId,tournamentPhase,eventConfigurationId:configuration.event_configuration_id}):null;
  const baseSettings=coefficientProfile?.settings||compiled.profile[mapped.scoreKind];
  const activeSettings=poolScheduleChoice==='amount_by_phase'&&!coefficientProfile&&phasePool
    ?Object.freeze({...baseSettings,pool:phasePool.poolAmount}):baseSettings;
  if(mapped.scoreKind!=='grand'&&(!Number.isFinite(activeSettings?.pool)||activeSettings.pool<0)) return Object.freeze({preview:true,authoritative:false,ready:false,blockers:[{code:'scoring_night_pool_unassigned'}]});
  if(!allowPoolConfigurationPreview&&prizePoolSummary){
   const poolSummary=prizePoolSummary.get({eventId,actor});
   if(poolSummary.status!=='ready') return Object.freeze({preview:true,authoritative:false,ready:false,blockers:poolSummary.blockers.length?poolSummary.blockers:[{code:'tournament_scoring_pool_summary_incomplete'}]});
  }
  const activeClassWeights=coefficientProfile?.classWeights||compiled.profile.classWeights;
  const recalculatedInputs=coefficientProfile?mapRoundScoringInputs({evidence,classWeights:activeClassWeights,tierPower:activeSettings?.tierPower}):mapped;
  if(!recalculatedInputs.ready) return Object.freeze({preview:true,authoritative:false,ready:false,blockers:recalculatedInputs.blockers});
  const calculation=scoreDWBOTEvent({kind:recalculatedInputs.scoreKind,metricCode:recalculatedInputs.metricCode,players:recalculatedInputs.players,settings:activeSettings,singleGamePilot:evidence.singleGamePilot,gamesPerPlayer:evidence.gamesPerPlayer});
  const profileEvidence=Object.freeze({profileVersion:coefficientProfile?.profileVersion??0,profileSha256:coefficientProfile?.profileSha256??null,profileId:coefficientProfile?.scoringProfileId??null,scoringNightKey:nightKeys[0]||null,settings:activeSettings,classWeights:activeClassWeights,
    poolSource:coefficientProfile?'night_override':phasePool?'phase_default':'event_default',tournamentPhase,phasePoolVersion:phasePool?.profileVersion??null,phasePoolSha256:phasePool?.profileSha256??null});
  return Object.freeze({preview:true,authoritative:false,ready:true,eventId,roundNumber,configurationId:configuration.event_configuration_id,configurationSha256:configuration.configuration_sha256,
    scoringNightKey:nightKeys[0]||null,scoringCoefficientProfile:profileEvidence,
    inputEvidence:{players:recalculatedInputs.players,openingSnapshots:evidence.openingSnapshots??null,scoringPolicySha256:evidence.scoringPolicySha256??null,profile:compiled.profile,configurationSha256:configuration.configuration_sha256,scoringCoefficientProfile:profileEvidence},calculation});
 }
 return Object.freeze({preview,previewConfirmed});
}


