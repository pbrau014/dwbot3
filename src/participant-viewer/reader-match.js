import {matchStorage,prepareReport} from './match-delivery.js';
import {validReportValue} from './match-request.js';

// The handle lives only in this tab. Every scan still needs a button click.
export function sessionFolder(optIn, pick = () => window.showDirectoryPicker({mode:'read'})) {
  let saved, owner, generation=0;
  function clear() {
    generation++;
    saved=owner=undefined;
    optIn.checked=false;
  }
  optIn.addEventListener('change',()=>{if(!optIn.checked)clear();});
  async function select(scope,signal) {
    if(owner!==undefined && scope!==owner)clear();
    if(signal.aborted)return null;
    const request=++generation;
    let directory=optIn.checked?saved:null;
    try {
      if(directory?.queryPermission && await directory.queryPermission({mode:'read'})!=='granted')
        throw new DOMException('Folder permission expired','NotAllowedError');
      if(!directory)directory=await pick();
    } catch(error) {
      if(signal.aborted || request!==generation)return null;
      if(directory)clear();
      throw error;
    }
    if(signal.aborted || request!==generation)return null;
    if(optIn.checked){owner=scope;saved=directory;}
    return directory;
  }
  return {select,clear};
}

const add=(parent,tag,text)=>{
  const node=document.createElement(tag);
  if (text!==undefined) node.textContent=text;
  parent.append(node);return node;
};
const button=(parent,label,action)=>{
  const node=add(parent,'button',label);node.type='button';node.addEventListener('click',action);return node;
};
const when=(match,timezone)=>new Intl.DateTimeFormat(undefined,{
  dateStyle:'medium',timeStyle:'short',timeZone:timezone
}).format(new Date(match.startsAt));
const label=match=>'Round '+match.round+' · Game '+match.number+' · '+match.map;
const states={
  scheduled:'Scheduled. Check the time and teams before play.',
  waiting_for_replay:'Waiting for replay. Choose the completed battle in the replay folder.',
  waiting_for_results:'Waiting for final results. The Reader will check again automatically.',
  organizer_review:'Action needed. Ask the organizer to review the match assignment or evidence policy.',
  organizer_timing:'The organizer will enter the race time.',
  ready:'After the battle, check your team and enter the requested values.',
};
const refusal={
  assignment_changed:'The match assignment changed. Review the current match before sending.',
  battle_mismatch:'This battle reference does not match the schedule. Check the match or contact the organizer.',
  check_measurements:'Check the requested measurements and their source.',
  submission_cap_reached:'The event submission limit was reached. Contact the organizer.',
  submission_deadline_passed:'The submission deadline passed. Contact the organizer.',
  invalid_match_request:'Review the match and measurements again.',
};
const numeric=value=>/^\d+$/.test(value) && validReportValue(Number(value))?Number(value):null;

export function bindReaderMatch({root,request,loadParser,openEvidence,openCorrection,openRequests,getStorage=()=>window.localStorage}) {
  let session=null,version=0,view=null,matchId='',queue,storage,selection,editor,notice,refreshing=false;
  const inFlight=new Set();
  function reset() {
    version++;session=view=queue=storage=editor=notice=null;selection=matchId='';refreshing=false;
    root.replaceChildren();root.hidden=true;
  }
  const report=message=>{if (notice) notice.textContent=message;};
  const unavailable=()=>{
    root.replaceChildren();root.hidden=false;
    notice=add(root,'p','Action needed. Allow local storage or reopen this event in the same browser to recover your report.');
    notice.setAttribute('role','alert');
  };
  const present=()=>view?.matches.find(m=>m.gameId===matchId);
  async function deliver(gameId,manual=false) {
    if ((!manual && !navigator.onLine) || !queue || inFlight.has(queueKey(gameId))) return;
    const target=session,scope=view.scope,pending=queueKey(gameId);
    const current=()=>session===target && view?.scope===scope;
    inFlight.add(pending);
    try {
      const entry=await queue.deliver(gameId,body=>request(target,body),current);
      if (current() && matchId===gameId && entry?.phase!=='draft') draw();
      else if (current() && matchId===gameId && entry?.refusal) draw();
    }catch{if(current())unavailable();}
    finally{inFlight.delete(pending);}
  }
  const queueKey=gameId=>view.scope+':'+gameId;
  function draw() {
    editor=null;root.hidden=false;root.replaceChildren();
    add(root,'h3','My match · '+view.name);
    const select=add(add(root,'label','Scheduled match '),'select');
    select.id='reader-match-choice';
    add(select,'option','Choose your match').value='';
    for(const match of view.matches) {
      add(select,'option',label(match)+' · '+when(match,view.timezone)+(match.receipt?' · Received':'')).value=match.gameId;
    }
    select.value=matchId;
    select.onchange=()=>{
      matchId=select.value;
      try{storage.setItem(selection,matchId);draw();}catch{unavailable();}
    };
    notice=add(root,'p');notice.setAttribute('role','status');
    const match=present();
    if (!match) {
      report(view.matches.length?'Several matches are available. Choose the one you played.':'No eligible match is scheduled yet.');
      return;
    }
    const id=match.gameId;
    add(root,'p',[match.teams.join(' vs '),match.team?'Your team: '+match.team:'',match.mode,match.map].filter(Boolean).join(' · '));
    add(root,'p',when(match,view.timezone)+' ('+view.timezone+') · '+when(match,undefined)+' (this device)');
    const local=queue.read(id);
    const receipt=match.receipt||local?.receipt;
    if (receipt) {
      report((receipt.needsScreenshot?'Action needed · Attach the requested screenshot':
        receipt.status==='action_needed'?'Action needed · Waiting for organizer review':'Received')+
        ' · '+new Date(receipt.receivedAt).toLocaleString()+' · '+receipt.submissionId);
      if (receipt.needsScreenshot && openRequests) button(root,'Open evidence requests',openRequests);
      if (openCorrection) button(root,'Review a correction',()=>openCorrection(receipt.submissionId));
      return;
    }
    if (local?.phase==='checking' || local?.phase==='queued') {
      const unsent=local.phase==='queued';
      report(unsent?'Saved on this PC. Delivery will resume when connected.':
        'Saved on this PC. Checking the receipt before retrying the same report.');
      add(root,'p',local.body.outcome+' · '+local.body.values.map(v=>v.id.replaceAll('_',' ')+' '+v.value).join(' · '));
      if (unsent) button(root,'Cancel and reopen draft',()=>{
        try{queue.cancel(id);draw();}catch{report('Delivery may have started. Check the receipt before editing.');}
      });
      button(root,'Check delivery',()=>deliver(id,true));
      return;
    }
    report(states[match.state]);
    if (match.state==='waiting_for_replay' && openEvidence) button(root,'Choose replay',()=>openEvidence(match));
    if (match.state!=='ready') return;
    if (match.required.length) add(root,'p','Separate evidence checks: '+match.required.map(key=>
      key==='python_log'?'verified local measurement':key.replaceAll('_',' ')).join(', ')+'. Review each attachment separately.');
    if (local && local.revision!==match.revision) {
      report(refusal.assignment_changed);
      button(root,'Confirm updated assignment',()=>{
        const sameArena=local.arenaId && local.arenaId===match.arenaId;
        try {
          queue.draft(id,{...(sameArena?local:{}),revision:match.revision,arenaId:match.arenaId,refusal:null});draw();
        } catch{unavailable();}
      });
      return;
    }
    if (local?.refusal) report(refusal[local.refusal]);
    edit(match,local??{phase:'draft',revision:match.revision,arenaId:match.arenaId,values:{},originals:{}});
  }
  function edit(match,draft) {
    const target=session;
    if (match.verifiedOutcome) draft.outcome=match.verifiedOutcome;
    for (const {id,verified} of match.inputs) if (validReportValue(verified)) {
      draft.values[id]=verified;
      delete draft.originals[id];
    }
    if (match.reviewedSubmissionId) {
      add(root,'p','Check the organizer-verified values below. Request a correction if a verified value is wrong.');
      if (openCorrection) button(root,'Review a correction',()=>openCorrection(match.reviewedSubmissionId));
    }
    const form=add(root,'form');form.id='reader-match-form';
    const group=add(form,'fieldset');
    const inputs=new Map(),sources=new Map();
    const arena=add(add(group,'label','Battle reference'+(match.logMetric?'':' (if available)')+' '),'input');
    arena.id='match-arena';arena.inputMode='numeric';arena.maxLength=40;arena.pattern='[1-9][0-9]{0,39}';
    arena.value=match.arenaId||draft.arenaId||'';arena.readOnly=Boolean(match.arenaId);
    arena.required=Boolean(match.logMetric);
    const source=id=>{
      const value=numeric(inputs.get(id).value),found=draft.originals[id];
      sources.get(id).textContent=inputs.get(id).readOnly?'Organizer-verified':validReportValue(found)?(found===value?'Local measurement':
        'Participant correction · original '+found):'Participant-entered';
    };
    const persist=()=>{
      if (target!==session || match.gameId!==matchId || !form.isConnected) return false;
      try{draft=queue.draft(matchId,{...draft,refusal:null});return true;}
      catch{unavailable();return false;}
    };
    const clearLocal=()=>{
      for (const id of Object.keys(draft.originals)) {
        delete draft.originals[id];delete draft.values[id];
        if(inputs.has(id)){inputs.get(id).value='';source(id);}
      }
    };
    arena.oninput=()=>{clearLocal();draft.arenaId=arena.value;persist();};
    const local=match.inputs.filter(i=>i.verified===undefined && (i.id==='damage'||i.id==='kills'));
    if (match.logAllowed && local.length) {
      add(group,'p','Read the matching battle on this device. Only the values you confirm will be sent. The log stays here.');
      const file=add(add(group,'label','Read a local python.log or rotated copy '),'input');
      file.type='file';file.accept='.log';file.id='match-log';
      file.onchange=async()=>{
        const selected=file.files?.[0],arenaId=arena.value;
        file.value='';
        if (!selected) return;
        if (!/^[1-9]\d{0,39}$/.test(arenaId)) {report('Enter the battle reference before reading a log.');arena.focus();return;}
        group.disabled=true;
        try {
          const parser=await loadParser();
          const result=await parser.extractBattleMeasurements(selected,arenaId);
          if (target!==session || arenaId!==arena.value || !form.isConnected) return;
          applyMeasurements(match.gameId,arenaId,result);
        }catch{
          if (form.isConnected) report('Could not read that battle. Try a completed log or check the battle reference.');
        }finally{group.disabled=false;}
      };
    }
    for (const {id,label,unit,verified} of match.inputs) {
      const node=add(add(group,'label',label+' ('+unit.replaceAll('_',' ')+') '),'input');
      node.type='number';node.required=true;node.step='1';node.min='0';node.max='2147483647';
      node.value=draft.values[id]??'';node.id='match-value-'+id;node.readOnly=validReportValue(verified);
      inputs.set(id,node);sources.set(id,add(group,'small'));source(id);
      node.oninput=()=>{
        draft.values[id]=numeric(node.value);
        source(id);persist();
      };
    }
    editor={gameId:match.gameId,fill:(arenaId,data)=>{
      if (match.arenaId && match.arenaId!==arenaId || !match.logAllowed || !/^[1-9]\d{0,39}$/.test(arenaId)) return false;
      const found=local.filter(({id})=>validReportValue(data?.[id]));
      if (!found.length){report('No matching measurements. Check the battle reference and the current or rotated log.');return false;}
      if (found.some(({id})=>validReportValue(draft.values[id]) && data[id]!==draft.values[id]) &&
          !window.confirm('Replace the displayed entries with the newly found values for this battle?')) return false;
      if (arena.value!==arenaId) clearLocal();
      arena.value=draft.arenaId=arenaId;
      for (const {id} of found) {
        draft.values[id]=draft.originals[id]=data[id];inputs.get(id).value=data[id];source(id);
      }
      persist();report('Local values filled. Check each measurement before sending.');return true;
    }};
    const outcome=add(add(group,'label','Your team’s result '),'select');outcome.id='match-outcome';outcome.required=true;
    for(const text of ['Choose result','Win','Loss','Draw'])add(outcome,'option',text).value=text==='Choose result'?'':text.toLowerCase();
    outcome.value=draft.outcome||'';
    if (match.verifiedOutcome) {outcome.disabled=true;add(group,'small','Organizer-verified team result');}
    outcome.onchange=()=>{draft.outcome=outcome.value;persist();};
    const review=add(group,'button','Review match');review.type='submit';
    form.onsubmit=event=>{
      event.preventDefault();
      if (!form.reportValidity() || !persist()) return;
      const body=prepareReport({eventCode:view.eventCode,match,draft,retryKey:crypto.randomUUID()});
      if (!body) {report(match.logMetric?'Read the required local measurement for this battle. Contact the organizer if the value is disputed.':
        'Enter a whole number for each field and choose your team’s result.');return;}
      editor=null;
      form.replaceChildren();report('Review your match. No data has been sent.');
      const title=add(form,'h4',view.name+' · '+label(match));title.tabIndex=-1;
      add(form,'p',(match.team?match.team+' · ':'')+body.outcome+(match.verifiedOutcome?' (organizer-verified)':'')+
        (body.arenaId?' · Battle '+body.arenaId:''));
      for(const value of body.values){
        const info=match.inputs.find(m=>m.id===value.id);
        add(form,'p',info.label+' · '+value.value+' '+info.unit.replaceAll('_',' ')+' · '+
          (value.source==='organizer_verified'?'Organizer-verified':value.source==='participant'?'Participant-entered':value.source==='local_measurement'?'Local measurement':
            'Participant correction from '+value.original));
      }
      add(form,'p','Only these match details and their receipt reference will be sent. No files are included.');
      button(form,'Edit draft',draw);
      const accept=button(form,'Accept and Send',async()=>{
        if (target!==session || !form.isConnected) return;
        accept.disabled=true;
        try {
          const latest=queue.read(match.gameId);
          const now=latest?.phase==='draft' && prepareReport({eventCode:view.eventCode,match,draft:latest,retryKey:body.retryKey});
          if (JSON.stringify(now)!==JSON.stringify(body)) {draw();report('The draft changed. Review the current values.');return;}
          queue.accept(body);
          draw();
          if (navigator.onLine) await deliver(match.gameId);
        } catch {unavailable();}
      });
      title.focus();
    };
  }
  function applyMeasurements(gameId,arenaId,values) {
    if (gameId!==editor?.gameId) return false;
    return editor.fill(arenaId,values);
  }
  async function sync(next) {
    if (!next) { reset();return; }
    if (session!==next) {reset();session=next;}
    if (refreshing) return;
    const run=version;
    refreshing=true;
    try {
      const data=await request(next,{eventCode:next.eventCode});
      if (version!==run || session!==next) return;
      if (data.eventCode!==next.eventCode || !Array.isArray(data.matches)) {reset();return;}
      try {
        const changed=JSON.stringify(view)!==JSON.stringify(data);
        const before=present(),priorScope=view?.scope;
        view=data;
        storage=getStorage();
        queue=matchStorage(storage,data.scope,data.eventCode);
        selection='dwbot-reader-choice-v1:'+data.scope;
        if (priorScope!==data.scope) matchId=storage.getItem(selection)||'';
        if (!present()) {
          const waiting=data.matches.filter(m=>['checking','queued','draft'].includes(queue.read(m.gameId)?.phase));
          const ready=data.matches.filter(m=>m.state==='ready');
          const open=data.matches.filter(m=>m.state!=='reported');
          const candidates=waiting.length?waiting:ready.length?ready:open;
          matchId=(candidates.length===1 || candidates[0]?.state==='scheduled') ?
            candidates[0].gameId : candidates.length?'':data.matches.at(-1)?.gameId||'';
        }
        if (changed && (priorScope!==data.scope || !before || JSON.stringify(before)!==JSON.stringify(present()) ||
            root.querySelector('#reader-match-choice')?.options.length!==data.matches.length+1))draw();
        for(const m of data.matches){
          if (version!==run) return;
          const local=queue.read(m.gameId);
          if (!['checking','queued'].includes(local?.phase))continue;
          if (local.phase==='queued' && (m.state!=='ready' || m.revision!==local.body.revision)) {
            if (m.state!=='reported') queue.cancel(m.gameId);
            if (m.gameId===matchId) draw();
          } else await deliver(m.gameId);
        }
      } catch {unavailable();}
    } catch (error) {
      if (version!==run) return;
      if ([401,403].includes(error?.status)) reset();
      else if (view) report('Connection lost. Keep your match on this device until the Reader reconnects.');
    } finally {if(version===run)refreshing=false;}
  }
  window.addEventListener('online',()=>{if(session)void sync(session);});
  window.addEventListener('storage',event=>{
    if (view && event.key==='dwbot-reader-match-v1:'+view.scope+':'+matchId) {
      try{draw();report('This match changed in another tab. Check the saved values.');}catch{unavailable();}
    }
  });
  return {sync,reset,applyMeasurements};
}
