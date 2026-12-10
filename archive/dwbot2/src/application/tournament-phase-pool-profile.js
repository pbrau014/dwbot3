import { createHash } from 'node:crypto';
import { createRoundScoringProfileService } from './round-scoring-profile.js';

const ID=/^[A-Za-z0-9_-]{1,80}$/;
const PHASES=new Set(['pilot','single_event','regular_season','postseason','custom']);
const MAX_POOL=1_000_000_000;

export function createTournamentPhasePoolProfileService({eventGamesRepository,eventConfigurationsRepository,eventScoringCoefficientsRepository}){
 if(typeof eventGamesRepository?.list!=='function'||typeof eventConfigurationsRepository?.getLatest!=='function'||
    typeof eventScoringCoefficientsRepository?.getLatestPhasePool!=='function'||typeof eventScoringCoefficientsRepository?.savePhasePool!=='function'){
  throw new Error('Tournament phase-pool profile dependencies are required.');
 }
 const roundProfiles=createRoundScoringProfileService({eventGamesRepository,eventConfigurationsRepository,eventScoringCoefficientsRepository});
 function get({eventId,tournamentPhase,actor}={}){
  if(actor?.role!=='administrator')throw new Error('Phase-pool controls require an administrator.');
  if(!ID.test(eventId||''))throw new Error('Event identity is invalid.');
  if(!PHASES.has(tournamentPhase))return Object.freeze({ready:false,blockers:[{code:'phase_pool_not_applicable'}]});
  const configuration=eventConfigurationsRepository.getLatest({eventId});
  const choice=configuration?.configuration?.rulePackage?.prizeConfiguration?.equationPoolSchedule?.choiceId;
  if(choice!=='amount_by_phase')return Object.freeze({ready:false,blockers:[{code:'phase_pool_policy_not_selected'}]});
  const games=eventGamesRepository.list({eventId}).filter(game=>game.status!=='void'&&game.tournament_phase===tournamentPhase);
  if(!games.length)return Object.freeze({ready:false,blockers:[{code:'phase_has_no_scheduled_games'}]});
  if(games.some(game=>game.event_configuration_id!==configuration.event_configuration_id))return Object.freeze({ready:false,blockers:[{code:'scoring_night_configuration_not_current'}]});
  const rounds=[...new Set(games.map(game=>game.round_number).filter(Number.isSafeInteger))].sort((a,b)=>a-b);
  if(!rounds.length)return Object.freeze({ready:false,blockers:[{code:'phase_rounds_unavailable'}]});
  const profile=eventScoringCoefficientsRepository.getLatestPhasePool({eventId,tournamentPhase,eventConfigurationId:configuration.event_configuration_id});
  return Object.freeze({ready:true,eventId,tournamentPhase,configurationId:configuration.event_configuration_id,configurationSha256:configuration.configuration_sha256,
   profileVersion:profile?.profileVersion??0,profileSha256:profile?.profileSha256??null,poolAmount:profile?.poolAmount??null,roundNumbers:Object.freeze(rounds),roundCount:rounds.length,
   blockers:Object.freeze([])});
 }
 function preview({eventId,tournamentPhase,poolAmount,expectedVersion,actor}={}){
  const current=get({eventId,tournamentPhase,actor});
  if(!current.ready)return Object.freeze({ready:false,blockers:current.blockers});
  if(typeof poolAmount!=='number'||!Number.isFinite(poolAmount)||poolAmount<0||poolAmount>MAX_POOL||!Number.isSafeInteger(expectedVersion)||expectedVersion!==current.profileVersion){
   return Object.freeze({ready:false,blockers:[{code:expectedVersion!==current.profileVersion?'phase_pool_version_conflict':'invalid_phase_pool_amount'}]});
  }
  const impact=[];const overrides=[];const roundPreviewTokens=[];const blockers=[];
  for(const roundNumber of current.roundNumbers){
   const round=roundProfiles.get({eventId,roundNumber,actor});
   if(!round.ready){blockers.push(...round.blockers.map(item=>({...item,roundNumber})));continue;}
   if(round.tournamentPhase!==tournamentPhase){blockers.push({code:'round_phase_does_not_match',roundNumber});continue;}
   if(round.nightOverride){overrides.push(roundNumber);continue;}
   const settings={...round.settings,pool:poolAmount};
   const checked=roundProfiles.preview({eventId,roundNumber,actor,settings,classWeights:round.classWeights,expectedVersion:round.profileVersion});
   if(!checked.ready){blockers.push(...checked.blockers.map(item=>({...item,roundNumber})));continue;}
   roundPreviewTokens.push({roundNumber,previewToken:checked.previewToken,proposedInputsHash:checked.proposedInputsHash});
   for(const score of checked.impact)impact.push(Object.freeze({roundNumber,participantId:score.participantId,priorScore:score.priorScore,proposedScore:score.proposedScore,delta:score.delta}));
  }
  if(blockers.length)return Object.freeze({ready:false,blockers:Object.freeze(blockers)});
  const snapshot={eventId,tournamentPhase,configurationId:current.configurationId,configurationSha256:current.configurationSha256,
   expectedVersion,poolAmount,roundPreviewTokens,nightOverrides:overrides};
  const previewToken=createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  return Object.freeze({ready:true,eventId,tournamentPhase,configurationId:current.configurationId,poolAmount,expectedVersion,previewToken,roundPreviewTokens:Object.freeze(roundPreviewTokens),
   overriddenRoundNumbers:Object.freeze(overrides),impact:Object.freeze(impact)});
 }
 function save({eventId,tournamentPhase,poolAmount,expectedVersion,previewToken,actor,reason,createdAt}={}){
  const checked=preview({eventId,tournamentPhase,poolAmount,expectedVersion,actor});
  if(!checked.ready||typeof previewToken!=='string'||previewToken!==checked.previewToken)throw Object.assign(new Error('A current phase-pool impact preview is required before saving.'),{code:'phase_pool_preview_required'});
  return eventScoringCoefficientsRepository.savePhasePool({eventId,eventConfigurationId:checked.configurationId,tournamentPhase,poolAmount,expectedVersion,actor,reason,createdAt});
 }
 return Object.freeze({get,preview,save});
}
