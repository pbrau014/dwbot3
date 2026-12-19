import { assessRoundCohort } from '../scoring/round-cohort.js';
import { createRoundScoringPreviewService } from './round-scoring-preview.js';
export function createRoundScoringReadinessService({eventGamesRepository,eventConfigurationsRepository,eventScoringCoefficientsRepository=null,eventsRepository,scoreResultsRepository}) {
 if(typeof eventGamesRepository?.getRoundEvidence!=='function') throw new Error('Round evidence repository is required.');
 if(typeof scoreResultsRepository?.getRoundCalculationStatus!=='function') throw new Error('Round score status repository is required.');
 const preview=createRoundScoringPreviewService({eventGamesRepository,eventConfigurationsRepository,eventScoringCoefficientsRepository});
 function get({eventId,roundNumber,actor,insideTransaction=false}) {
  if(actor?.role!=='administrator') throw new Error('Round scoring readiness requires an administrator.');
  const evidence=eventGamesRepository.getRoundEvidence({eventId,roundNumber,...(insideTransaction?{insideTransaction}: {})});
  const cohort=assessRoundCohort(evidence);
  const scoring=cohort.complete?preview.previewConfirmed({eventId,roundNumber,actor,insideTransaction}):null;
  const blockers=[...(scoring?.blockers||cohort.blockers)];
  let scoreStatus=null;
  if(scoring?.ready===true){
   const event=eventsRepository?.getEventDetails({eventId})?.event;
   const markers=new Map();
   for(const assignment of evidence.assignments){
    const selectedAt=assignment.selected_at;
    if(!selectedAt) continue;
    const current=markers.get(assignment.participant_id);
    if(!current||selectedAt>current) markers.set(assignment.participant_id,selectedAt);
   }
   scoreStatus=scoreResultsRepository.getRoundCalculationStatus({
    eventId,roundNumber,configurationId:scoring.configurationId,ruleSetId:event?.scoringRuleSetId,
    calculationVersion:scoring.calculation.version,inputsSha256:scoring.calculation.inputsHash,
    sourceSha256:scoring.calculation.sourceSha256,
    participantIds:evidence.participants.map(item=>item.participant_id),
    selectionMarkers:[...markers].map(([participantId,selectedAt])=>({participantId,selectedAt})),
   });
   if(!scoreStatus.calculationAllowed) blockers.push(...scoreStatus.blockers);
  }
  const calculationReady=scoring?.ready===true&&scoreStatus?.calculationAllowed===true;
  const calculationBlockers=Object.freeze(blockers);
  return Object.freeze({eventId,roundNumber,cohort,calculationReady,
   authoritativeScoreAvailable:calculationReady&&scoreStatus.authoritativeScoreAvailable,
   storedParticipantCount:scoreStatus?.storedParticipantCount??0,
   participantCount:scoreStatus?.participantCount??evidence.participants.length,
   scoreCalculatedAt:scoreStatus?.calculatedAt??null,
   calculationVersion:scoring?.ready?scoring.calculation.version:null,
   calculationBlockers,
   remainingInputMapping:Object.freeze(calculationBlockers.map(item=>item.code)),evidence});
 }
 return Object.freeze({get});
}
