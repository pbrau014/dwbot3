function text(value){return value==null?'':String(value);}
function label(value){return text(value).replaceAll('_',' ');}
function durationLabel(milliseconds){let minutes=Math.ceil(milliseconds/60000);const hours=Math.floor(minutes/60);minutes%=60;return [hours&&`${hours} hour${hours===1?'':'s'}`,minutes&&`${minutes} minute${minutes===1?'':'s'}`].filter(Boolean).join(' ');}

export function renderAdminAppealCases(target,items,{document=target?.ownerDocument||globalThis.document,requestJson,onSaved=async()=>{}}={}){
  if(!target||!document||typeof requestJson!=='function')throw new Error('The administrator appeal view requires a target and local request function.');
  target.replaceChildren();
  const cases=Array.isArray(items)?items.slice(0,100):[];
  for(const item of cases){
    const card=document.createElement('section');card.className='screenshot-review-item';
    const heading=document.createElement('h4');heading.textContent=`${text(item.eventId)} · ${text(item.appealId)} · ${label(item.status)}`;
    const grace=Number.isSafeInteger(item.deadlineGraceMs)&&item.deadlineGraceMs>0
      ? ` · Original deadline: ${text(item.originalDeadlineAt)} · Discord outage extension: ${durationLabel(item.deadlineGraceMs)}` : '';
    const reference=document.createElement('p');reference.textContent=`Participant: ${text(item.participantId)} · Reference: ${text(item.reference)} · Received: ${text(item.receivedAt)} · Appeal deadline: ${item.deadlineAt||'assigned from the event policy at closeout'}${grace}`;
    const details=document.createElement('p');details.textContent=text(item.details);
    const notification=document.createElement('p');notification.className='help';notification.textContent=item.notificationStatus==='delivered'?'Private Discord admin notice delivered.':'Private Discord notice is pending; the case is still saved locally in this queue.';
    card.append(heading,reference,details,notification);
    if(['received','under_review'].includes(item.status)){
      const form=document.createElement('form');form.className='form-stack';
      const decision=document.createElement('select');decision.required=true;decision.setAttribute('aria-label','Appeal case decision');
      const addOption=(label,value)=>{const option=document.createElement('option');option.value=value;option.textContent=label;decision.add(option);};
      addOption('Choose action','');
      if(item.status==='received')addOption('Mark under review','under_review');
      addOption('Uphold appeal','upheld');addOption('Deny appeal','denied');addOption('Mark invalid','invalid');
      const reason=document.createElement('textarea');reason.required=true;reason.maxLength=800;reason.rows=3;reason.placeholder='Record the ruling and evidence considered.';reason.setAttribute('aria-label','Appeal ruling reason');
      const impartialLabel=document.createElement('label');impartialLabel.className='acknowledgement';
      const impartial=document.createElement('input');impartial.type='checkbox';
      impartialLabel.append(impartial,document.createTextNode(' I am an impartial reviewer, did not make the original ruling, and have no conflict with this participant or match.'));
      const save=document.createElement('button');save.type='submit';save.className='button secondary';save.textContent='Save appeal action';
      const status=document.createElement('p');status.className='help';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
      form.append(decision,reason,impartialLabel,save,status);
      form.addEventListener('submit',async(event)=>{
        event.preventDefault();save.disabled=true;status.textContent='Saving the append-only appeal decision…';
        try{
          const result=await requestJson(`/api/appeals/${encodeURIComponent(text(item.appealId))}/status`,{method:'POST',body:JSON.stringify({
            nextStatus:decision.value,reason:reason.value.trim(),impartialityConfirmed:impartial.checked,
          })});
          status.textContent=result.status==='upheld'
            ?'Appeal upheld. This records the ruling only; use the normal administrator correction, scoring, and approved Discord publication steps separately if a result changes.'
            :result.status==='denied'?'Appeal denied and the reason was saved.'
              :result.status==='invalid'?'Appeal marked invalid with a recorded reason.'
                :'Appeal moved to administrator review.';
        }catch(error){status.textContent=error?.message==='appeal_transition_rejected'?'The appeal action was rejected. Check the required impartiality confirmation and current case status.':'Appeal action was not saved. Check local administrator access and try again.';save.disabled=false;return;}
        try{await onSaved();}catch{status.textContent+=' The decision was saved, but the case list could not refresh. Reload the cases to confirm their current status.';}
      });
      card.append(form);
    }else{
      const ruling=document.createElement('p');ruling.className='help';ruling.textContent=`Decision by ${text(item.adjudicator)} at ${text(item.decidedAt)}. Impartiality confirmed: ${item.impartialityConfirmed?'yes':'no'}. Reason: ${text(item.decisionReason)}`;card.append(ruling);
    }
    if(item.status==='upheld'){
      const form=document.createElement('form');form.className='form-stack';
      const help=document.createElement('p');help.textContent='Before archiving, record how you carried out this ruling. Load and select a saved correction with its recalculated score for this appeal’s submission. Choose “No score change” only when the ruling does not affect a score or result.';
      const outcome=document.createElement('select');outcome.setAttribute('aria-label','Appeal implementation outcome');
      for(const [value,name] of [['corrected_score','Score correction and recalculation completed'],['non_score','Ruling carried out without a score or result change']]){const option=document.createElement('option');option.value=value;option.textContent=name;outcome.add(option);}
      let pairs=[];
      const selection=document.createElement('select');selection.setAttribute('aria-label','Saved correction and recalculation');
      const resetSelection=(message)=>{selection.replaceChildren();const option=document.createElement('option');option.value='';option.textContent=message;selection.add(option);};
      resetSelection('Load eligible saved results first');
      const load=document.createElement('button');load.type='button';load.textContent='Load or refresh eligible saved results';
      const reason=document.createElement('textarea');reason.required=true;reason.maxLength=400;reason.placeholder='Explain the completed action and supporting evidence.';reason.setAttribute('aria-label','Appeal implementation reason');
      const sync=()=>{selection.disabled=load.disabled=outcome.value==='non_score';selection.required=outcome.value==='corrected_score';};outcome.addEventListener('change',sync);sync();
      const save=document.createElement('button');save.type='submit';save.textContent='Record or reverify completed ruling';
      const status=document.createElement('p');status.setAttribute('role','status');
      load.addEventListener('click',async()=>{load.disabled=true;status.textContent='Loading eligible corrections and recalculations…';
        try{const result=await requestJson(`/api/appeals/${encodeURIComponent(text(item.appealId))}/implementation`);
          if(!Array.isArray(result.items)||result.items.length>50)throw new Error('Invalid choices');
          pairs=result.items;resetSelection(pairs.length?'Choose a completed correction and calculation':'No eligible result: complete correction and recalculation, then refresh');
          pairs.forEach((pair,index)=>{const option=document.createElement('option');option.value=String(index);option.textContent=`${text(pair.fieldName)} corrected ${text(pair.correctedAt)} · calculated ${text(pair.calculatedAt)}`;selection.add(option);});
          status.textContent=pairs.length?'Choose the saved action that carried out this ruling.':'No current post-ruling correction and calculation is available for this appeal’s submission.';
        }catch{pairs=[];resetSelection('Could not load eligible results');status.textContent='Check local administrator access and retry.';}finally{sync();}
      });
      form.append(help,outcome,load,selection,reason,save,status);
      form.addEventListener('submit',async(event)=>{event.preventDefault();save.disabled=true;
        try{if(outcome.value==='corrected_score'&&(selection.value===''||!pairs[Number(selection.value)]))throw new Error('Choose an eligible result');
          await requestJson(`/api/appeals/${encodeURIComponent(text(item.appealId))}/implementation`,{method:'POST',body:JSON.stringify({outcome:outcome.value,reason:reason.value.trim(),
          correctionId:outcome.value==='corrected_score'?pairs[Number(selection.value)]?.correctionId:null,scoreResultId:outcome.value==='corrected_score'?pairs[Number(selection.value)]?.scoreResultId:null})});
          status.textContent='Completed action recorded in appeal history. Preview and publish the current closed standings before archive.';
        }catch{status.textContent='Action was not recorded. Check administrator access, the upheld ruling, reason, correction ownership and current recalculated score.';}finally{save.disabled=false;}
      });card.append(form);
    }
    target.append(card);
  }
  return cases.length;
}
