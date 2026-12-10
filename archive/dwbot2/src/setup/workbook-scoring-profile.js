export const WORKBOOK_PROFILE_QUESTIONS = Object.freeze([
 ...['damage','kills','race'].flatMap(kind=>['pool','multiplier','tierPower'].map(key=>({id:'score_'+kind+'_'+key,kind,key,minimum:key==='tierPower'?0.1:key==='pool'?0:0.1,maximum:key==='pool'?1000000000:5,...(key==='pool'?{}:{defaultValue:1})}))),
 ...['multiplier','tierWeight','damageWeight','killsWeight','timeWeight'].map(key=>({id:'score_grand_'+key,kind:'grand',key,minimum:0.1,maximum:5,defaultValue:1})),
 ...['Destroyer','Cruiser','Battleship'].map(key=>({id:'score_class_'+key,kind:'classWeights',key,minimum:0.1,maximum:5,defaultValue:1})),
]);
export function compileWorkbookProfile(answers={}) {
 const settings={damage:{},kills:{},race:{},grand:{},classWeights:{}};
 const missingPools=[];const invalid=[];
 for(const question of WORKBOOK_PROFILE_QUESTIONS){
  const supplied=answers[question.id];
  if(question.key==='pool' && supplied===undefined){settings[question.kind][question.key]=null;missingPools.push(question.id);continue;}
  const value=supplied===undefined ? question.defaultValue : supplied;
  if(typeof value!=='number' || !Number.isFinite(value) || value<question.minimum || value>question.maximum){invalid.push(question.id);continue;}
  settings[question.kind][question.key]=value;
 }
 if(invalid.length) return Object.freeze({ready:false,coefficientsReady:false,missingQuestionIds:Object.freeze(missingPools),invalidQuestionIds:Object.freeze(invalid),profile:null});
 for(const value of Object.values(settings)) Object.freeze(value);
 const profile=Object.freeze({schemaVersion:2,formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,...settings});
 return Object.freeze({ready:missingPools.length===0,coefficientsReady:true,missingQuestionIds:Object.freeze(missingPools),invalidQuestionIds:Object.freeze([]),profile});
}
