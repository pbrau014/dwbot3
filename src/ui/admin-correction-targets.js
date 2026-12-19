const RECORD_ID = /^[A-Za-z0-9_-]{1,100}$/;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9]{0,39}$/;

export function adminCorrectionTargets(evidence) {
  if (evidence?.format !== 'dwbot-submission-evidence' || ![1, 2, 3].includes(evidence.formatVersion) || !Array.isArray(evidence.reconciliations)) return [];
  const targets = [];
  for (const record of evidence.reconciliations.slice(0, 20)) {
    if (!RECORD_ID.test(record?.recordId || '') || !Array.isArray(record.fields)) continue;
    for (const field of record.fields.slice(0, 80)) {
      if (!FIELD_NAME.test(field?.fieldName || '')) continue;
      const value = JSON.stringify(field.selectedValue);
      targets.push(Object.freeze({
        value: record.recordId + '|' + field.fieldName,
        label: record.recordId + ' · ' + field.fieldName + ' · current: ' + (value === undefined ? 'not recorded' : value.slice(0, 160)),
      }));
      if (targets.length === 160) return Object.freeze(targets);
    }
  }
  return Object.freeze(targets);
}

export function reviewedScoreMessage(status) {
  if(status==='recalculated') return 'Round recalculated. Enabled publication channels will refresh automatically.';
  if(status==='current') return 'The saved round score is current.';
  if(status==='unassigned') return 'Assign the retained submission to a game before scoring.';
  return 'Score refresh pending. Check round readiness and retry after review.';
}

export function showReviewedScoreAction(submission, panel, {requestJson,sessionToken,onChanged}) {
  document.getElementById('reviewed-score-action')?.remove();
  if(!sessionToken || !submission?.submissionId) return;
  const assessment=submission.metadata?.automatic_acceptance_assessment;
  const conflict=submission.status==='review_required' && assessment?.reason_code==='same_battle_conflict';
  const ids=assessment?.conflict?.submissionIds;
  if(conflict ? !Array.isArray(ids)||!ids.length||!Array.isArray(assessment.conflict.fields) : submission.status!=='completed') return;
  if(conflict && (assessment.conflict.replayRunId || onChanged)) {
    return showDispute(submission.submissionId,panel,requestJson,onChanged);
  }
  const multiple=conflict && ids.length>1;
  const select=document.createElement('select');
  if(multiple){
    select.setAttribute('aria-label','Original result to retain');
    select.add(new Option('Choose the original to retain',''));
    for(const id of ids)select.add(new Option(id,id));
  }
  const box=document.createElement('section');
  box.id='reviewed-score-action';
  const note=document.createElement('p');
  note.setAttribute('role','status');
  note.textContent=conflict
    ? multiple ? 'Conflicting fields: '+assessment.conflict.fields.join(', ')+'. Review each original before choosing. The incoming submission and other unassigned originals will be cancelled. Evidence stays available. Assigned or scored alternatives block this action.'
    : 'Conflicting fields: '+assessment.conflict.fields.join(', ')+'. Review original '+ids[0]+' and correct it first if needed. Retaining it cancels only this competing submission and preserves both evidence files.'
    : 'Review all round inputs before refreshing scores and enabled publications.';
  const button=document.createElement('button');
  button.type='button';
  button.textContent=conflict?'Retain original and refresh round':'Refresh reviewed round';
  if(multiple){
    box.append(select);
    button.disabled=true;
    select.addEventListener('change',()=>{button.disabled=!select.value;});
  }
  button.addEventListener('click',async()=>{
    const originalId=multiple?select.value:conflict?ids[0]:undefined;
    if(multiple&&!originalId)return;
    if(!window.confirm(button.textContent+' for '+(originalId||submission.submissionId)+' and update enabled publications?')) return;
    button.disabled=true;
    select.disabled=true;
    try {
      const result=await requestJson('/api/submissions/'+encodeURIComponent(submission.submissionId)+'/reviewed-score',{
        method:'POST',body:JSON.stringify({confirmed:true,originalId,reviewedIds:multiple?ids:undefined})});
      note.textContent=(conflict?'Original retained. ':'')+reviewedScoreMessage(result.status);
      button.disabled=['current','recalculated'].includes(result.status);
    } catch {
      note.textContent='Review was not confirmed. Check for other assigned or scored originals and reload the evidence.';
    }
  });
  box.append(note,button);
  panel.before(box);
}

async function showDispute(id,panel,requestJson,onChanged) {
  const url='/api/submissions/'+encodeURIComponent(id)+'/reviewed-score';
  const box=document.createElement('section'),note=document.createElement('p');
  box.id='reviewed-score-action';
  note.setAttribute('role','status');note.textContent='Checking the disputed fields…';
  panel.before(box);box.append(note);
  const post=body=>requestJson(url,{method:'POST',body:JSON.stringify(body)});
  async function refresh() {
    try {
      const {dispute}=await requestJson(url);
      if(!box.isConnected)return;
      if(dispute)render(dispute);
      else {box.replaceChildren(note);note.textContent='This conflict is already resolved. Activity has been refreshed.';onChanged?.();}
    } catch {note.textContent='Could not confirm this dispute. Reload the submission before deciding.';}
  }
  function render(view) {
    const originals=view.claims.filter(c=>!c.competing);
    const heading=document.createElement('h3'),target=document.createElement('select');
    heading.textContent='Review competing results for '+view.name;
    target.setAttribute('aria-label','Original to keep');
    if(originals.length>1)target.add(new Option('Choose the original to keep',''));
    for(const c of originals)target.add(new Option(c.id+' · '+c.source+(c.gameId?' · '+c.gameId:''),c.id));
    const form=document.createElement('form');
    form.className='form-stack';
    note.textContent='Keep a submitted value or enter a correction. Unassigned alternatives are retired and all evidence is preserved.';
    box.replaceChildren(heading,note,target,form);
    const draw=()=>{
      form.replaceChildren();
      const retained=originals.find(c=>c.id===target.value);
      if(!retained)return;
      const choices=[];
      const reason=document.createElement('input'),reasonLabel=document.createElement('label');
      reason.type='text';reason.maxLength=300;reasonLabel.append('Reason for the correction',reason);
      const updateReason=()=>{
        reason.required=choices.some(c=>c.select.value==='correct');
        reasonLabel.hidden=!reason.required;
      };
      for(const field of view.fields){
        const group=document.createElement('fieldset'),title=document.createElement('legend');
        title.textContent='Disputed '+field;
        const list=document.createElement('ul'),select=document.createElement('select');
        select.setAttribute('aria-label','Decision for '+field);
        select.required=true;select.add(new Option('Choose a value',''));
        const value=retained.values.find(v=>v.field===field);
        for(const claim of view.claims){
          const row=claim.values.find(v=>v.field===field),li=document.createElement('li');
          li.textContent=claim.id+' · '+claim.source+' · '+row.origin+' · '+(row.value??'missing')+
            (row.parsedValue!=null&&row.parsedValue!==row.value?' (parsed '+row.parsedValue+')':'');
          list.append(li);
          if(row.value==null || (field==='occurrence' && claim!==retained) ||
             (claim.gameId && claim.gameId!==retained.gameId) || (!retained.recordId && claim!==retained))continue;
          select.add(new Option('Accept '+row.value+' from '+claim.id,'accept:'+claim.id));
        }
        const control=document.createElement(field==='result'?'select':'input');
        control.setAttribute('aria-label','Corrected '+field);
        if(field==='result')for(const result of ['win','loss','draw'])control.add(new Option(result,result));
        else {control.type='number';control.min='0';control.step='1';control.max=String(Number.MAX_SAFE_INTEGER);}
        if(retained.recordId && field!=='occurrence')select.add(new Option('Enter a corrected value','correct'));
        control.value=value.value??'';control.hidden=true;control.disabled=true;
        select.onchange=()=>{
          control.hidden=control.disabled=select.value!=='correct';
          control.required=!control.hidden;
          updateReason();
        };
        group.append(title,list,select,control);
        const proof=value.screenshot;
        if(proof){
          const label=document.createElement('p');
          const kind=proof.kind.replaceAll('_',' ');
          label.textContent=kind+' · '+proof.status+' · '+proof.state+(proof.requested?' · requested':'');
          group.append(label);
          if(proof.status==='required'&&!proof.requested&&['missing','rejected'].includes(proof.state)){
            const request=document.createElement('button');request.type='button';
            request.textContent='Request '+kind+' in the Reader for '+retained.gameId;
            request.onclick=async()=>{
              if(!window.confirm('Request '+kind+' from '+view.name+' for '+retained.gameId+'?'))return;
              request.disabled=true;
              try{
                const result=await post({action:'request_screenshot',revision:view.revision,originalId:retained.id,field});
                view.revision=result.dispute.revision;
                request.textContent='Requested in the Reader';onChanged?.();
              }catch{await refresh();}
            };
            group.append(request);
          }
        }
        choices.push({field,select,control});
        form.append(group);
      }
      updateReason();
      const submit=document.createElement('button');
      submit.type='submit';submit.textContent='Confirm decisions and refresh standings';
      form.append(reasonLabel,submit);
      form.onsubmit=async event=>{
        event.preventDefault();
        if(reason.required&&!reason.value.trim()){reason.focus();return;}
        if(!window.confirm('Apply these decisions to '+retained.id+' and refresh enabled publications?'))return;
        const decision={revision:view.revision,reason:reason.required?reason.value.trim():'',
          choices:choices.map(({field,select,control})=>select.value==='correct'
            ? {field,action:'correct',value:field==='result'?control.value:control.valueAsNumber}
            : {field,action:'accept',submissionId:select.value.slice(7)})};
        submit.disabled=target.disabled=true;
        try{
          const answer=await post({confirmed:true,originalId:retained.id,reviewedIds:originals.map(c=>c.id),decision});
          box.replaceChildren(note);note.textContent='Decision recorded. '+reviewedScoreMessage(answer.status);onChanged?.();
        }catch{
          await refresh();
          if(box.querySelector('form'))note.textContent='Decision not saved. Review the latest claims and keep the assigned or previously scored original.';
        }
      };
    };
    target.onchange=draw;draw();
  }
  await refresh();
}
