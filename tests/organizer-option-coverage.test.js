import {QUESTIONNAIRE_CATALOG as c,evaluateQuestionnaireAnswers as evaluate} from '../src/setup/tournament-questionnaire.js';
import {getQuestionnaireScreens} from '../src/domain/tournament-questionnaire-evaluator.js';
import {createPilotSetup,projectPilotSetup,PILOT_EXTRA_IDS,pilotOptionAvailable} from '../src/domain/pilot-setup.js';
import {buildQuestionnaireDerivedArtifacts as build} from '../src/domain/questionnaire-derived-artifacts.js';
import {isBetaQuestionOptionAvailable as betaOption,isBetaQuestionVisible as visible,isBetaQuestionScreenAvailable as available} from '../src/domain/beta-availability.js';
import {createOrganizerSetupDraftService} from '../src/application/organizer-setup-drafts.js';
import {matchEvent} from './helpers/reader-match-event.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {isPublicViewSelectionSupported} from '../src/domain/public-view-capabilities.js';

// A changed rulebook paragraph alone cannot prove propagation into operational settings.
function expectedConsumers(id) {
  if (/^score_(damage|kills|race|class)_/.test(id)) return ['compiledScoringProfile'];
  if (/^evidence_(requirement_|policy_scope$)/.test(id))
    return ['evidenceCollectionPolicy','reader.evidenceRequirements'];
  if (['participant_python_log_retention','replay_retention_period','evidence_appeal_window'].includes(id))
    return ['evidenceRetentionPolicy'];
  if (['prize_policy','prize_pool_schedule'].includes(id)) return ['prizeConfiguration'];
  return ({
    timezone:['reader.timezone'], uses_training_room:['reviewFlags'], registration_method:['reviewFlags'],
    required_score_fields:['scoreFieldPolicy','reader.requiredScoreFieldIds'],
    optional_battleresults_groups:['scoreFieldPolicy'], optional_manual_screenshot_metrics:['scoreFieldPolicy'],
    metric_collection_policy:['metricCollectionPolicy','reader.metricCollectionPolicy'],
    wants_participant_viewer:['reader.participantReaderEnabled','reader.deliveryPriority'],
    participant_view_pages:['reader.pageIds'], participant_public_fields:['reader.publicFieldIds'],
    participant_viewer_sync_methods:['reader.deliveryMethods','reader.deliveryPriority','reader.refreshPolicy'],
    participant_connection_mode:['reader.liveConnectionMode'], signed_update_formats:['reader.signedUpdateFormats'],
  })[id] ?? [];
}

test('organizer questionnaire round trips every enabled case and accounts for every gated case',async()=>{
  const now='2026-12-01T10:00:00.000Z';

  const pilot=createPilotSetup(now), {answers:base}=projectPilotSetup(pilot,c,now);
  const compiler=answers=>build({answers,eventConfigVersion:'mapping-1',generatedAt:now});
  const known=c.screens.flatMap(screen=>screen.questions);
  const pick=o=>({choiceId:o.id,...o.requiresDetail?{detail:'Organizer review required'}:{}});
  function variant(q,o){
   if(o)return q.answerType==='multi'?[pick(o)]:pick(o);
   if(q.answerType==='text')return 'Test'+q.id.slice(0,6);
   if(q.answerType==='boolean')return q.mustBeTrue?true:!base[q.id];
   if(q.answerType==='number')return Math.min(q.maximum??999,Math.max(q.minimum??1,(base[q.id]??1)+1));
   if(q.answerType==='metricPolicy')return {...base[q.id],defaultPrimaryMetric:'kills',defaults:{...base[q.id].defaults,kills:'required'}};
   return base[q.id]||variant(q,q.options.find(o=>betaOption(q.id,o)));
  }
  const seed={...base,includes_race:{choiceId:'yes'},uses_training_room:{choiceId:'yes'},wants_participant_viewer:{choiceId:'yes'},
   participant_viewer_sync_methods:[{choiceId:'live_gateway'},{choiceId:'signed_update'}]};
  const variants=[base,...['managed_tunnel','direct_port_forward'].map(choiceId=>({...seed,participant_connection_mode:{choiceId},direct_forwarding_method:{choiceId:'manual_router_forward'}}))];
  function shape(sample,forceKey){
   let answers={...sample};
   for(let i=0;i<7;i++){
     const questions=getQuestionnaireScreens(answers,c).flatMap(s=>s.questions);
     const set=new Set(questions.map(q=>q.id));
     for(const id of Object.keys(answers)) if(!set.has(id)&&id!==forceKey)delete answers[id];
     const invalid=new Set(evaluate(answers).invalidAnswers.map(r=>r.questionId));
     for(const q of questions){
      if(q.id===forceKey)continue;
      if(!Object.hasOwn(answers,q.id)&&q.required||invalid.has(q.id)){
       const attempt=variant(q);
       if(attempt!==undefined)answers[q.id]=attempt;
      }
     }
   }
   return answers;
  }
  const routes=variants.map(sample=>shape(sample));
  const cleanup=[];
  const {opened}=await matchEvent({after:fn=>cleanup.push(fn)});
  const actor={identity:'synthetic-organizer',role:'administrator'};
  const service=createOrganizerSetupDraftService({repository:opened.repositories.organizerSetupDrafts,authorize:a=>a.role==='administrator',now:()=>now});
  const rows=[];
  const shapeDiff=(a,b)=>{
   const changed=[];
   for(const k of new Set([...Object.keys(a??{}),...Object.keys(b??{})])) if(JSON.stringify(a?.[k])!==JSON.stringify(b?.[k]))changed.push(k);
   return changed;
  };
  const compare=(a,b)=>[...shapeDiff(a.rulePackage,b.rulePackage),...shapeDiff(a.participantViewManifest,b.participantViewManifest).map(k=>'reader.'+k)];
  try{
   await assert.rejects(service.saveDraft({registryVersion:c.registryVersion,answers:base,actor:{...actor,role:'participant'}}),/authorized/);
   const fixtures=routes.map(r=>({answers:r,e:evaluate(r),screens:getQuestionnaireScreens(r,c)}));
   for(const {questions,id:screen} of c.screens)for(const q of questions){
    const route=fixtures.find(r=>r.screens.some(s=>s.id===screen&&s.questions.some(n=>n.id===q.id)));
    const row={screen,question:q.id,purpose:q.prompt,field:q.answerType,owner:'organizer',required:q.required,visible:!!route,betaScreen:available(screen),
      minimum:q.minimum,maximum:q.maximum,maxLength:q.maxLength,server:'evaluateQuestionnaireAnswers',save:'saveDraft / getDraft',
      examples:[]};
    if(route) {
      const invalid={...route.answers,[q.id]:{unrecognized:'invalid'}};
      await assert.rejects(service.saveDraft({actor,answers:invalid,registryVersion:c.registryVersion}),
        error=>error.code==='invalid_questionnaire_answers' && error.validation.invalidAnswers.some(r=>r.questionId===q.id));
      row.invalidDenied=true;
      const missing={...route.answers};
      delete missing[q.id];
      row.missing=evaluate(missing).missingQuestionIds.includes(q.id)?'required':'optional';
      if(q.required)assert.equal(row.missing,'required',q.id);
      if(q.answerType==='metricPolicy'){
        const attempted={...base[q.id],defaultPrimaryMetric:'kills',defaults:{...base[q.id].defaults,kills:'optional'}};
        const result=evaluate({...route.answers,[q.id]:attempted}).invalidAnswers.find(i=>i.questionId===q.id);
        assert.match(result.reason,/must be required/);
      }
    }
    for(const opt of q.options?.length?q.options:[null]){
     const item={id:opt?.id??q.answerType,label:opt?.label,requiresDetail:opt?.requiresDetail,
       eligible:opt?betaOption(q.id,opt):undefined,
       pilotOption:opt&&PILOT_EXTRA_IDS.has(q.id)?pilotOptionAvailable(q.id,opt):undefined};
     row.examples.push(item);
     if(!route){item.result=visible(q.id)?'outside_active_paths':'hidden';continue;}
     const value=variant(q,opt),candidate=shape({...route.answers,[q.id]:value},q.id);
     const ev=evaluate(candidate);
     const reason=ev.invalidAnswers.find(n=>n.questionId===q.id);
     if(reason){item.result=reason.reason;continue;}
     if(ev.invalidAnswers.length){item.result='blocked_by_related_answer';item.fields=ev.invalidAnswers.map(n=>n.questionId);continue;}
     const {draft}=await service.saveDraft({answers:candidate,actor,registryVersion:c.registryVersion});
     const reloaded=(await service.getDraft({draftId:draft.draftId,actor})).draft;
     assert.deepEqual(reloaded.answers[q.id],value);
     assert.deepEqual(reloaded.answers,candidate);
     item.roundTrip=true;
     if(ev.missingQuestionIds.length){item.result='additional_answers_required';item.fields=ev.missingQuestionIds;continue;}
     try{
      const generated=compiler(reloaded.answers);
      let before=route.answers;
      const defaultValue=JSON.stringify(value)===JSON.stringify(before[q.id]);
      if(defaultValue && opt){
        const other=q.options.find(o=>o.id!==opt.id&&betaOption(q.id,o));
        if(other)before=shape({...before,[q.id]:variant(q,other)},q.id);
      }
      item.result='compiled';
      if(JSON.stringify(before[q.id])===JSON.stringify(value)){item.comparison='default_only';continue;}
      try{item.changed=compare(compiler(before),generated);}catch{item.comparison='alternative_incomplete';}
     }catch(e){item.result='compiler_rejected';item.reason=e.code||'review_required';}
    }
    rows.push(row);
   }
   const checks=rows.flatMap(r=>r.examples);
   const counts={};
   for(const x of checks)counts[x.result]=(counts[x.result]??0)+1;
   const summary={questions:rows.length,options:known.reduce((n,q)=>n+(q.options?.length??0),0),checks:checks.length,
     screens:c.screens.length,visible:rows.filter(r=>r.visible).length,
     roundTrip:checks.filter(x=>x.roundTrip).length,counts,changes:checks.filter(x=>x.changed?.length).length,
     invalidDenied:rows.filter(r=>r.invalidDenied).length,deniedParticipant:true,
     integrity:opened.db.prepare('pragma integrity_check').get().integrity_check};
   assert.equal(rows.length,104);
   assert.equal(summary.integrity,'ok');
   assert.deepEqual(summary.counts,{compiled:246,selection_unavailable_in_this_build:27,hidden:2,outside_active_paths:21});
   assert.equal(summary.invalidDenied,90);
   assert.equal(summary.roundTrip,246);
   assert.equal(summary.options,237);
   assert.equal(summary.changes,233);
   for(const row of rows) for(const item of row.examples){
     if(item.result==='selection_unavailable_in_this_build') {
       assert.equal(item.eligible && isPublicViewSelectionSupported(row.question,item.id),false,row.question);
     }
     if(item.result==='compiled') for(const target of expectedConsumers(row.question))
       assert.ok(item.changed?.includes(target),row.question+' '+item.id+' should change '+target);
     if(item.result==='outside_active_paths') assert.ok(['season-structure','advancement','scoring-side-prizes','scoring-coefficients-grand','streaming'].includes(row.screen),row.question);
     if(item.result==='hidden') assert.equal(row.question,'streaming_enabled');
   }
  }finally{for(const fn of cleanup.reverse())await fn();}
});
