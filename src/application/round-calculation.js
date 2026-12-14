import { createRoundScoringPreviewService } from './round-scoring-preview.js';
export function createRoundCalculationService({opened,now=()=>new Date()}={}) {
 if(!opened?.writeQueue || !opened.repositories?.scoreResults || typeof opened.db?.exec!=='function') throw new Error('Round calculation persistence is required.');
 const preview=createRoundScoringPreviewService({eventGamesRepository:opened.repositories.eventGames,eventConfigurationsRepository:opened.repositories.eventConfigurations,eventScoringCoefficientsRepository:opened.repositories.eventScoringCoefficients});
 async function calculate({eventId,roundNumber,actor}={}) {
  if(actor?.role!=='administrator') throw new Error('Round score calculation requires an administrator.');
  return opened.writeQueue.run(()=>{
   const db=opened.db;
   db.exec('BEGIN IMMEDIATE');
   try {
    const prepared=preview.previewConfirmed({eventId,roundNumber,actor,insideTransaction:true});
    if(!prepared.ready) { db.exec('ROLLBACK'); return Object.freeze({stored:false,blockers:prepared.blockers}); }
   const event=opened.repositories.events.getEventDetails({eventId})?.event;
   const calculatedAt=now().toISOString();
   const selectedTimes=(prepared.inputEvidence?.players||[]).flatMap(player=>player.games||[])
    .map(game=>game.selectedAt).filter(value=>typeof value==='string'&&!Number.isNaN(Date.parse(value)));
   if(selectedTimes.some(value=>value>calculatedAt)) { db.exec('ROLLBACK'); return Object.freeze({stored:false,blockers:Object.freeze([{code:'calculation_precedes_latest_selected_record'}])}); }
   const stored=opened.repositories.scoreResults.saveRoundCalculation({eventId,roundNumber,configurationId:prepared.configurationId,ruleSetId:event?.scoringRuleSetId,calculation:prepared.calculation,inputEvidence:prepared.inputEvidence,calculatedAt,actor,insideTransaction:true});
   db.exec('COMMIT');
   return Object.freeze({stored:true,eventId,roundNumber,calculation:prepared.calculation,results:stored.results});
   } catch(error) { if(db.isTransaction) db.exec('ROLLBACK'); throw error; }
  });
 }
 return Object.freeze({calculate});
}
