import { scoreDWBOTEvent } from './workbook-scorer.js';

const incompatible=Object.freeze({compatible:false});
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const hash=/^[a-f0-9]{64}$/;
const missing=Object.freeze({field:'grand_elapsed_seconds',observedValue:null,effectiveValue:1,reason:'missing_score_input_projected_to_one',evidenceStatePreserved:'missing',policyId:'DWBOT-SCORE-INPUT-ONE-001'});
const zero=Object.freeze({field:'grand_elapsed_seconds',observedValue:0,effectiveValue:1,reason:'zero_score_input_projected_to_one',evidenceStatePreserved:'observed_zero',policyId:'DWBOT-SCORE-INPUT-ONE-001'});

// Recognize only the precisely reproduced legacy standard-round receipt.
// The result is a diagnostic, never authorization to rewrite or alias a score.
export function classifyLegacyStandardReceiptTransition({historical,current}={}){
 try{
  if(!historical?.calculation||!current?.calculation)return incompatible;
  const old=historical.calculation,next=current.calculation;
  if(!['damage','kills'].includes(old.kind)||old.kind!==next.kind||old.metricCode!==next.metricCode||
     !hash.test(old.inputsHash||'')||!hash.test(next.inputsHash||'')||old.inputsHash===next.inputsHash)return incompatible;
  function recompute(receipt){
   const players=receipt.inputEvidence.players;
   const settings=receipt.inputEvidence.scoringCoefficientProfile.settings;
   return scoreDWBOTEvent({kind:receipt.calculation.kind,metricCode:receipt.calculation.metricCode,players,settings,gamesPerPlayer:players[0].games.length});
  }
  if(!same(recompute(historical),old)||!same(recompute(current),next))return incompatible;
  let removed=0;
  const players=historical.inputEvidence.players.map(player=>({...player,games:player.games.map(game=>{
   if(!Array.isArray(game.scoreInputDefaults))throw Error('missing defaults');
   const receipts=game.scoreInputDefaults;
   const found=receipts.filter(item=>item?.field==='grand_elapsed_seconds');
   if(!found.length)return game;
   if(found.length!==1||receipts[0]!==found[0]||!same(found[0],missing)&&!same(found[0],zero))throw Error('unexpected elapsed projection');
   removed++;
   return {...game,scoreInputDefaults:receipts.slice(1)};
  })}));
  if(!removed)return incompatible;
  // All other input evidence, settings, authority, participant and envelope
  // must agree exactly after removal. Recompute the entire corrected result.
  const normalized={...historical,inputEvidence:{...historical.inputEvidence,players}};
  normalized.calculation=recompute(normalized);
  if(!same(normalized,current))return incompatible;
  return Object.freeze({compatible:true,historicalInputsHash:old.inputsHash,currentInputsHash:next.inputsHash});
 }catch{return incompatible;}
}
