export function bindReaderValues({el,getSession,call,clearRecent,loadParser}) {
  let correctionKey;
  function resetCorrection() {
    correctionKey = null;
    el('correct-confirm').checked = false;
    el('correct-status').textContent = '';
  }
  for (const id of ['correct-record','correct-field','correct-value']) el(id).oninput = resetCorrection;
  el('correction').onsubmit = async event => {
    event.preventDefault();
    const current = getSession();
    if (!current?.replayUploadAvailable || el('correction').inert || !el('correct-confirm').checked) return;
    const correctedValue = el('correct-value').valueAsNumber;
    if (!Number.isSafeInteger(correctedValue) || correctedValue < 0) return;
    correctionKey ??= crypto.randomUUID();
    el('correction').inert = true;
    try {
      const receipt = await call('/v1/corrections','POST',{eventCode:current.eventCode,
        submissionId:el('correct-record').value.trim(),fieldName:el('correct-field').value,
        correctedValue,confirmed:true,retryKey:correctionKey},current.token);
      if (getSession() !== current) return;
      if (receipt.correctionRecorded !== true) throw Error('Missing receipt');
      el('correction').reset();
      resetCorrection();
      clearRecent();
      el('correct-status').textContent = 'Correction recorded. Standings update after recalculation and publication.';
    } catch (error) {
      if (getSession() === current) el('correct-status').textContent = error.status === 403 ?
        'Check that the submission is yours and has a completed result.' : 'Unconfirmed. Retry without changing the values.';
    } finally { el('correction').inert = false; }
  };
  let manualRevision = 0, retryKey;
  const manualStatus = text => { el('manual-status').textContent = text; };
  const imported=new Map();
  function changeSource(){
    for(const [input,value] of imported){
      if(input.value===value)input.value='';
    }
    imported.clear();
    el('reviewed').checked=false;
    retryKey=null;
    manualStatus('');
  }
  el('claim-log').oninput=el('claim-arena').oninput=changeSource;
  function clearManual() {
    imported.clear();
    manualRevision++;
    el('claim-log').value='';
    el('claim-arena').value='';
    el('manual').hidden = true;
    el('fields').replaceChildren();
    el('reviewed').checked = false;
    retryKey = null;
    manualStatus('');
  }
  el('record').oninput = clearManual;
  el('lookup').onsubmit = async event => {
    event.preventDefault();
    if (!getSession()?.replayUploadAvailable) return;
    clearManual();
    const revision = manualRevision;
    const submissionId = el('record').value;
    try {
      const {definitions,required} = await call('/v1/manual-metrics','POST',{
        eventCode:getSession().eventCode,submissionId,retryKey:crypto.randomUUID()
      },getSession().token);
      if (revision !== manualRevision) return;
      if (!definitions.length) { manualStatus('No manual measurements requested.'); return; }
      for (const {id,label,valueShape} of definitions) {
        const pair = valueShape === 'pair';
        for (const part of pair ? ['earned','total'] : ['']) {
          const row = document.createElement('label');
          const input = document.createElement('input');
          input.type = 'number';
          input.step = valueShape === 'decimal' ? 'any' : '1';
          if (valueShape !== 'signed_integer') input.min = '0';
          input.required = required.includes(id);
          input.dataset.metric = id;
          input.dataset.part = part;
          input.oninput = () => { imported.delete(input); retryKey = null; el('reviewed').checked = false; };
          row.textContent = label + (part ? ' · '+part : '') + (input.required ? ' (required)' : '');
          row.append(input);
          el('fields').append(row);
        }
      }
      el('manual').hidden = false;
      el('claim-preview').hidden=!definitions.some(({id})=>['credits','freeXp','ship_xp','damage','kills'].includes(id));
    } catch { if (revision === manualRevision) manualStatus('Check your submission ID and connection.'); }
  };
  el('manual').onsubmit = async event => {
    event.preventDefault();
    if (!getSession()?.replayUploadAvailable || !el('reviewed').checked || el('manual').inert) return;
    const revision = manualRevision;
    const values = Object.create(null);
    for (const input of el('fields').querySelectorAll('input')) {
      if (!input.value) continue;
      const {metric,part} = input.dataset;
      if (part) (values[metric] ??= {})[part] = input.valueAsNumber;
      else values[metric] = input.valueAsNumber;
    }
    if (!Object.keys(values).length || Object.values(values).some(v => typeof v === 'object' &&
        (v.earned === undefined || v.total === undefined || v.earned > v.total))) {
      manualStatus('Enter a value and complete both parts of each selected pair.'); return;
    }
    retryKey ??= crypto.randomUUID();
    el('manual').inert = true;
    el('lookup').inert = true;
    try {
      const receipt = await call('/v1/manual-metrics','POST',{eventCode:getSession().eventCode,
        submissionId:el('record').value,retryKey,confirmed:true,values},getSession().token);
      if (revision !== manualRevision) return;
      if (!receipt.recorded) throw Error('Unconfirmed');
      clearManual();
      manualStatus('Received for review · '+receipt.metrics.join(', '));
    } catch { if (revision === manualRevision) manualStatus('Unconfirmed. Retry unchanged values or reload the requirements.'); }
    finally { el('manual').inert = el('lookup').inert = false; }
  };

  el('claim-fill').onclick=async()=>{
    const revision=manualRevision;
    const file=el('claim-log').files[0],arena=el('claim-arena').value.trim();
    if(!file||!/^\d{1,40}$/.test(arena)){manualStatus('Select a local log and enter the battle ID.');return;}
    const inputs=[...el('fields').querySelectorAll('input')].filter(input=>!input.dataset.part);
    const allowed=new Set(inputs.map(input=>input.dataset.metric));
    try{
      const {allowedClaimPreview,extractBattleMeasurements}=await loadParser();
      const values=allowedClaimPreview(await extractBattleMeasurements(file,arena),allowed);
      if(revision!==manualRevision||el('manual').inert||el('claim-log').files[0]!==file||el('claim-arena').value.trim()!==arena)return;
      let count=0;
      for(const input of inputs){
        if(input.value||!Object.hasOwn(values,input.dataset.metric))continue;
        input.value=String(values[input.dataset.metric]);
        input.oninput();
        imported.set(input,input.value);
        count++;
      }
      manualStatus(count?'Filled '+count+' empty fields from battle '+arena+'. Verify the submission and values before sending.':'No eligible empty fields. Existing entries were preserved.');
    }catch{if(revision===manualRevision)manualStatus('Cannot read an unambiguous result. Check the battle ID or enter values manually.');}
  };
  function reset(){
    clearManual();resetCorrection();
    el('record').value='';
    el('correction').reset();
  }
  return {clearManual,resetCorrection,reset};
}
