import { createRoundScoringPreviewService } from './round-scoring-preview.js';
export function createRoundCalculationService({opened,now=()=>new Date()}={}) {
 if(!opened?.writeQueue || !opened.repositories?.scoreResults) throw new Error('Round calculation persistence is required.');
 const preview=createRoundScoringPreviewService({eventGamesRepository:opened.repositories.eventGames,eventConfigurationsRepository:opened.repositories.eventConfigurations,eventScoringCoefficientsRepository:opened.repositories.eventScoringCoefficients});
 async function calculate({eventId,roundNumber,actor}={}) {
  if(actor?.role!=='administrator') throw new Error('Round score calculation requires an administrator.');
  return opened.writeQueue.run(()=>{
   const prepared=preview.previewConfirmed({eventId,roundNumber,actor});
   if(!prepared.ready) return Object.freeze({stored:false,blockers:prepared.blockers});
   const event=opened.repositories.events.getEventDetails({eventId})?.event;
   const calculatedAt=now().toISOString();
   const selectedTimes=(prepared.inputEvidence?.players||[]).flatMap(player=>player.games||[])
    .map(game=>game.selectedAt).filter(value=>typeof value==='string'&&!Number.isNaN(Date.parse(value)));
   if(selectedTimes.some(value=>value>calculatedAt)) return Object.freeze({stored:false,blockers:Object.freeze([{code:'calculation_precedes_latest_selected_record'}])});
   const stored=opened.repositories.scoreResults.saveRoundCalculation({eventId,roundNumber,configurationId:prepared.configurationId,ruleSetId:event?.scoringRuleSetId,calculation:prepared.calculation,inputEvidence:prepared.inputEvidence,calculatedAt,actor});
   return Object.freeze({stored:true,eventId,roundNumber,calculation:prepared.calculation,results:stored.results});
  });
 }
 return Object.freeze({calculate});
}
