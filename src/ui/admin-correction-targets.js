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

export function showReviewedScoreAction(submission, panel, {requestJson,sessionToken}) {
  document.getElementById('reviewed-score-action')?.remove();
  if(!sessionToken || !submission?.submissionId) return;
  const assessment=submission.metadata?.automatic_acceptance_assessment;
  const conflict=submission.status==='review_required' && assessment?.reason_code==='same_battle_conflict';
  const ids=assessment?.conflict?.submissionIds;
  if(conflict ? !Array.isArray(ids)||!ids.length||!Array.isArray(assessment.conflict.fields) : submission.status!=='completed') return;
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
