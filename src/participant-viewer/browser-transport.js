import {scheduleLines,standingColumns, submissionScore} from './public-standings.js';
import {bindReaderValues} from './reader-values.js';
import {bindReaderMatch,sessionFolder} from './reader-match.js';
import {containsLog, requestedEvidenceAvailable} from './match-request.js';
const decode = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));

export async function verifyBrowserUpdate(envelope, key, eventCode, previous) {
  const {schemaVersion, updateSequence, signature, snapshot} = envelope;
  if (schemaVersion !== 2 || !Number.isSafeInteger(updateSequence) || updateSequence < 1 ||
      snapshot?.event?.eventCode !== eventCode || !Array.isArray(snapshot.standings) ||
      (previous && (updateSequence < previous.updateSequence ||
        (updateSequence === previous.updateSequence && signature !== previous.signature)))) throw Error('Invalid update');
  const bytes = new TextEncoder().encode(JSON.stringify({snapshot,updateSequence}));
  if (!await crypto.subtle.verify('Ed25519',key,decode(signature),bytes)) throw Error('Invalid signature');
  return snapshot;
}

async function start() {
  const el = id => document.getElementById(id);
  const report = text => { el('status').textContent = text; };
  let session, previous, key;
  const matchReports=bindReaderMatch({
    root:el('reader-match'),
    request:(current,data)=>{
      if(current!==session || current.eventCode!==data.eventCode)throw Error('session_changed');
      return call('/v1/match-reports','POST',data,current.token);
    },
    loadParser:()=>import('/reader-log.js'),
    openRequests:()=>{el('messages').open=true;void loadMessages();el('messages').scrollIntoView({block:'center'});},
    openEvidence:match=>{
      const index=categories.findIndex(c=>c.id==='replay'&&(!c.gameId||c.gameId===match.gameId));
      if(index<0){report('The replay checklist is unavailable. Refresh the event or contact the organizer.');return;}
      el('kind').value=String(index);resetFile();el('attachment').focus();
    },
    openCorrection:submissionId=>{
      if(el('correction').inert || (el('correct-value').value && !window.confirm('Discard your unsent correction?')))return;
      el('correction').reset();resetCorrection();
      el('correct-record').value=submissionId;
      el('correction').parentElement.open=true;el('correct-field').focus();
    }
  });
  let draft, games = [], generation = 0;
  const watchButton=el('watch-log');
  const folder=sessionFolder(el('reuse-folder'));
  window.addEventListener('pagehide',()=>{stopWatching();folder.clear();});
  let watch;
  function stopWatching(){
    watch?.abort();
    watch=null;
    watchButton.textContent='Watch a folder for this battle';
  }
  function invalidate() {
    stopWatching();
    el('submit-score').textContent='Send reviewed value';
    generation++;
    draft = null;
    el('submit-score').disabled = true;
    el('preview').textContent = '';
  }
  el('measurement').oninput = event=>{
    if(event.target.type==='checkbox'){
      if(!watch)return;
      invalidate();
      el('preview').textContent='Monitoring stopped. Start again to apply your folder choices.';
      return;
    }
    invalidate();
  };
  if(typeof window.showDirectoryPicker==='function'){
    watchButton.hidden=el('watch-help').hidden=false;
    watchButton.onclick=async()=>{
      if(watch){invalidate();el('preview').textContent='Monitoring stopped.';return;}
      const game=games.find(item=>item.gameId===el('game').value);
      const id=el('arena').value.trim();
      if(!session?.replayUploadAvailable||!game||!/^\d{0,40}$/.test(id)){
        el('preview').textContent='Choose a game and check the battle ID.';
        return;
      }
      invalidate();
      const controller=watch=new AbortController();
      watchButton.textContent='Stop monitoring';
      try{
        const dir=await folder.select(session,controller.signal);
        if(controller.signal.aborted)return;
        const {waitForBattleMeasurement,measurementLabels}=await import('/reader-log.js');
        if(controller.signal.aborted)return;
        const includeRotated=el('watch-rotated').checked;
        el('preview').textContent='Checking selected logs locally every 10 seconds.';
        const metric=game.logScoreMetric;
        const values=await waitForBattleMeasurement(dir,id,metric,controller.signal,undefined,true,{includeRotated});
        if(!values||controller.signal.aborted||!session?.replayUploadAvailable)return;
        const arenaId=id||values.arenaId;
        el('arena').value=arenaId;
        matchReports.applyMeasurements(game.gameId,arenaId,values);
        draft={eventCode:session.eventCode,gameId:game.gameId,arenaId,metric,value:values[metric],submissionId:crypto.randomUUID()};
        el('preview').textContent='Battle '+arenaId+' · '+Object.entries(values).filter(([key])=>Object.hasOwn(measurementLabels,key))
          .map(([key,value])=>measurementLabels[key]+' '+value).join(' · ')+'. Review before sending. Only '+measurementLabels[metric]+' will be sent.';
        el('submit-score').disabled=false;
      }catch(error){
        if(!controller.signal.aborted && ['NotAllowedError','SecurityError'].includes(error.name))folder.clear();
        const parser=await import('/reader-log.js').catch(()=>null);
        if(!controller.signal.aborted)el('preview').textContent=parser?.monitoringAdvice(error) ??
          'Reconnect and refresh the Reader before monitoring again.';
      }finally{if(watch===controller)stopWatching();}
    };
  }
  el('measurement').onsubmit = async event => {
    event.preventDefault();
    invalidate();
    const revision = generation;
    const game = games.find(item => item.gameId === el('game').value);
    const arenaId = el('arena').value;
    const file = el('file').files[0];
    el('file').value = '';
    if (!game || !session || !file) return;
    try {
      const {extractBattleMeasurements,measurementLabels} = await import('/reader-log.js');
      const values = await extractBattleMeasurements(file,arenaId);
      if (revision !== generation) return;
      const metric = game.logScoreMetric;
      if (!Number.isSafeInteger(values?.[metric])) throw Error('Missing measurement');
      draft = {eventCode:session.eventCode,gameId:game.gameId,arenaId,metric,value:values[metric],submissionId:crypto.randomUUID()};
      el('preview').textContent = 'Review ' + metric + ' · ' + values[metric] + ' for battle ' + arenaId +
        '. Only this score will be sent. Local preview · ' +
        Object.entries(values).map(([id,value]) => measurementLabels[id] + ' ' + value).join(' · ');
      el('submit-score').disabled = false;
    } catch {
      if (revision === generation) el('preview').textContent = 'No unambiguous measurement found. Check the log and battle ID.';
    }
  };
  el('submit-score').onclick = async () => {
    const pending = draft;
    if (!pending || !session?.replayUploadAvailable || el('submit-score').disabled) return;
    el('submit-score').textContent='Sending reviewed value…';
    el('submit-score').disabled = true;
    const fields=el('measurement-fields');
    fields.disabled=true;
    try {
      setReference(pending.submissionId);
      const receipt = await call('/v1/measurements','POST',pending,session.token);
      if (draft !== pending) return;
      if (receipt.status !== 'score_received' || receipt.submissionId !== pending.submissionId ||
          receipt.gameId !== pending.gameId || receipt.scoreMetrics?.[pending.metric] !== pending.value) throw Error('Invalid receipt');
      invalidate();
      el('arena').value='';
      el('file').value='';
      el('preview').textContent = 'Received for review · ' + receipt.submissionId;
    } catch {
      if (draft === pending) {
        el('submit-score').textContent='Retry reviewed value';
        el('submit-score').disabled = false;
        report('Delivery unconfirmed. Retry with the same reference or contact the organizer.');
      }
    } finally {
      fields.disabled=false;
    }
  };
  try {
    key = await crypto.subtle.importKey('spki',decode(new URLSearchParams(location.hash.slice(1)).get('key')),
      'Ed25519',false,['verify']);
  } catch {
    el('access').hidden = true;
    report('Open the complete organizer link in a browser that supports signed updates.');
    return;
  }
  async function call(path, method, body, token) {
    const headers = {'x-dwbot-reader':'1'};
    if (body) headers['content-type'] = 'application/json';
    if (token) headers.authorization = 'Bearer ' + token;
    const response = await fetch(path,{method,headers,signal:AbortSignal.timeout(15000),body:JSON.stringify(body),redirect:'error',credentials:'omit',cache:'no-store'});
    if (!response.ok) throw Object.assign(Error('Request failed'), {status:response.status});
    return response.json();
  }
  let messageRetry;
  const compose=el('compose');
  el('audience').onchange=()=>{
    const appeal=el('audience').value==='appeal';
    el('case-label').hidden=!appeal;
    el('case-reference').required=appeal;
    el('send-message').textContent=appeal?'File formal appeal':'Send message';
  };
  compose.oninput=()=>{messageRetry=null;};
  let before, pageRequest=0;
  el('messages').ontoggle=()=>{if(el('messages').open)void loadMessages();};
  el('read-messages').onclick=()=>loadMessages();
  el('older-messages').onclick=()=>loadMessages(before);
  async function loadMessages(cursor){
    const request=++pageRequest;
    const current=session;
    if(!current)return;
    try{
      const result=await call('/v1/messages','POST',{eventCode:current.eventCode,before:cursor},current.token);
      if(session!==current||request!==pageRequest)return;
      before=result.before;
      el('discord-chat').hidden=!result.discordChat;
      el('older-messages').hidden=!before;
      if(!cursor)el('message-list').replaceChildren();
      for(const row of result.requests||[]){
        const item=document.createElement('li'),choose=document.createElement('button');
        choose.type='button';
        choose.textContent='Prepare '+labels[row.kind]+' · Round '+row.round+' · Game '+row.game+(row.field?' · '+row.field:'');
        choose.onclick=async()=>{
          if(session!==current)return;
          let latest;
          try{latest=await call('/v1/messages','POST',{eventCode:current.eventCode},current.token);}
          catch{el('message-status').textContent='Reconnect to verify the request before choosing a file.';return;}
          if(session!==current || !choose.isConnected || sending)return;
          if(!requestedEvidenceAvailable(row,latest)){
            item.remove();el('message-status').textContent='This request has changed or is complete. Refresh messages.';return;
          }
          const index=categories.findIndex(c=>c.id===row.kind && c.gameId===row.gameId);
          if(index<0){el('message-status').textContent='Refresh the event to load the required screenshot category.';return;}
          if(el('attachment').files?.length&&!window.confirm('Clear the current file selection and prepare this request?'))return;
          el('kind').value=String(index);
          resetFile();el('related').value=row.submissionId;pendingProof=row;
          el('file-status').textContent='Choose the requested screenshot, review it and confirm before sending.';
          el('attachment').focus();
        };
        item.append(choose);el('message-list').append(item);
      }
      for(const node of [...result.appeals,...result.messages].map(row=>{
        const item=document.createElement('li');
        item.textContent=row.status?'Appeal '+row.id+' · '+row.reference+' · '+row.status+(row.decision?' · '+row.decision:''):
          row.kind+' · '+row.author+' · '+row.content+(row.reply?' · Organizer reply: '+row.reply:'');
        return item;
      }))el('message-list').append(node);
    }catch{if(session===current&&request===pageRequest)el('message-status').textContent='Could not refresh messages.';}
  };
  compose.onsubmit=async event=>{
    event.preventDefault();
    const current=session;
    if(!current||compose.inert)return;
    const kind=el('audience').value;
    if(containsLog(el('message-body').value)||containsLog(el('case-reference').value)){
      el('message-status').textContent='Remove copied log records. Use the local measurement picker for python.log.';
      return;
    }
    messageRetry??=crypto.randomUUID();
    compose.inert=true;
    try{
      const result=await call('/v1/messages','POST',{eventCode:current.eventCode,kind,retryKey:messageRetry,
        content:el('message-body').value,...(kind==='appeal'?{reference:el('case-reference').value}:{})},current.token);
      if(session!==current)return;
      if(!result.id){el('message-status').textContent='Not filed. '+String(result.declined).replaceAll('_',' ');return;}
      el('message-status').textContent='Received · '+result.id;
      messageRetry=null;compose.reset();el('audience').onchange();
      await el('read-messages').onclick();
    }catch{if(session===current)el('message-status').textContent='Delivery unconfirmed. Retry without changing the message.';}
    finally{compose.inert=false;}
  };
  let categories = [], uploadId, pendingProof, sending = false;
  const replayRecords = new Map();
  const labels = {replay:'Complete replay',personal_score:'Personal score',team_score:'Team score',
    detailed_report:'Detailed report',credits_xp:'Credits and XP'};
  const selected = () => categories[Number(el('kind').value)];
  function resetFile() {
    pendingProof=null;
    el('attachment').value = '';
    el('attachment').accept = selected()?.id === 'replay' ? '.wowsreplay' : 'image/png,image/jpeg';
    el('confirm').checked = false;
    el('related').value = replayRecords.get(selected()?.gameId) || '';
    el('related-label').hidden = selected()?.id === 'replay';
    el('file-status').textContent = '';
    uploadId = null;
  }
  el('kind').onchange = resetFile;
  el('related').oninput = el('attachment').onchange = () => { el('confirm').checked = false; uploadId = null; };
  function offerEvidence(policy) {
    const next = [];
    const groups = policy?.scope === 'per_occurrence_override' ? policy.occurrences : [policy];
    for (const group of groups || []) {
      for (const item of group?.items || []) {
        if (!Object.hasOwn(labels,item.id) || (item.status !== 'required' &&
            !(item.id === 'replay' && item.status === 'optional'))) continue;
        next.push({id:item.id,gameId:group.gameId || null,label:(group.gameId ?
          'Round '+group.roundNumber+' · Game '+group.gameNumber+' · ' : '')+labels[item.id]});
      }
    }
    if (JSON.stringify(categories) !== JSON.stringify(next)) {
      categories = next;
      el('kind').replaceChildren(...next.map((item,i)=>new Option(item.label,String(i))));
      resetFile();
    }
    el('evidence').hidden = !session.replayUploadAvailable || !categories.length;
  }
  el('evidence').onsubmit = async event => {
    event.preventDefault();
    const current = session, choice = selected(), file = el('attachment').files[0];
    if (sending || !current || !choice || !file || !el('confirm').checked) return;
    sending = true;
    el('evidence').inert = true;
    try {
      const replay = choice.id === 'replay';
      const related = el('related').value.trim();
      if(pendingProof){
        const proof=pendingProof;
        const latest=await call('/v1/messages','POST',{eventCode:current.eventCode},current.token);
        if(session!==current || proof!==pendingProof || selected()!==choice)return;
        if(!requestedEvidenceAvailable(proof,latest) || proof.submissionId!==related ||
          proof.kind!==choice.id || proof.gameId!==choice.gameId){
          resetFile();el('file-status').textContent='This request has changed or is complete. No file was sent.';
          void loadMessages();return;
        }
      }
      if (!replay && choice.gameId && !related) {
        el('file-status').textContent = 'Submit the matching game replay first.'; return;
      }
      if (!file.size || file.size > (replay ? 64 : 20)*1024*1024) throw Error('File size');
      const prefix = new Uint8Array(await file.slice(0,8).arrayBuffer());
      const starts = bytes => bytes.every((v,i)=>prefix[i]===v);
      if (replay ? !/\.wowsreplay$/i.test(file.name) || !starts([18,50,52,17]) :
          !(file.type==='image/png' && /\.png$/i.test(file.name) && starts([137,80,78,71,13,10,26,10]) ||
            file.type==='image/jpeg' && /\.jpe?g$/i.test(file.name) && starts([255,216,255]))) throw Error('File type');
      const retry = Boolean(uploadId);
      uploadId ||= crypto.randomUUID();
      const id = uploadId;
      const headers = {'x-dwbot-reader':'1',authorization:'Bearer '+current.token,'x-dwbot-idempotency-key':id};
      if (choice.gameId) headers['x-dwbot-occurrence-id'] = choice.gameId;
      let body = file;
      if (replay) {
        const {buildReplayUpload} = await import('/reader-package.js');
        body = buildReplayUpload(new File([file],'battle.wowsreplay'),null,null,choice.gameId);
        headers['content-type']='application/vnd.dwbot.replay-package';
        headers['x-dwbot-confirm-replay']='yes';
      } else {
        headers['content-type']=file.type;
        headers['x-dwbot-private-evidence-ack']='true';
        headers['x-dwbot-screenshot-kind']=choice.id;
        if (related) headers['x-dwbot-related-submission-id']=related;
      }
      const digest = async blob => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),
        byte=>byte.toString(16).padStart(2,'0')).join('');
      const hash = await digest(file);
      if (session !== current || selected() !== choice || !el('confirm').checked) return;
      if (replay) setReference(id);
      let receipt;
      if (replay && retry) {
        const requestSha256 = await digest(body);
        if (session !== current || selected() !== choice) return;
        try {
          receipt = await call('/v1/receipt-status','POST',{eventCode:current.eventCode,submissionId:id,requestSha256},current.token);
        } catch (error) { if (error.status !== 404) throw error; }
      }
      if (session !== current || selected() !== choice || !el('confirm').checked) return;
      if (!receipt || receipt.status === 'pending') {
        const response = await fetch('/v1/events/'+current.eventCode+'/'+(replay?'replay-submissions':'screenshot-evidence'),
          {method:'POST',headers,body,signal:AbortSignal.timeout(120000),redirect:'error',credentials:'omit'});
        if (!response.ok) throw Object.assign(Error('Unconfirmed'),{status:response.status});
        receipt = await response.json();
      }
      if (session !== current || choice !== selected()) return;
      if (receipt.sha256 !== hash || (replay ?
          receipt.status !== 'replay_received' || receipt.submissionId !== id || receipt.gameId !== choice.gameId || !receipt.recordId :
          receipt.status !== 'review_required' || receipt.uploadId !== id)) throw Error('Invalid receipt');
      if (replay) { clearManual(); el('record').value = receipt.recordId; }
      if (replay) replayRecords.set(choice.gameId,receipt.recordId);
      if(pendingProof)void loadMessages();
      resetFile();
      el('file-status').textContent = 'Received for organizer review · '+(replay ? receipt.recordId : id);
    } catch (error) {
      if(current!==session)return;
      const unavailable=error.name==='TimeoutError'||error.name==='TypeError'||error.status>=500;
      el('file-status').textContent=choice.id==='replay' && current.discordReplayFallback && unavailable
        ? 'Delivery unconfirmed. Retry here first to check the receipt. If still unavailable, you can use /submit-replay in the tournament Discord with the same replay. Never attach python.log.'
        : 'Delivery unconfirmed. Check the selected category, file type and connection.';
    } finally { sending = false; el('evidence').inert = false; }
  };
  let olderSubmission;
  function clearRecent() {
    olderSubmission=undefined;
    el('older-submissions').hidden=true;
    el('recent-list').replaceChildren();
    el('recent-status').textContent = '';
  }
  el('recent').onclick=()=>loadRecent();
  el('older-submissions').onclick=()=>loadRecent(olderSubmission);
  async function loadRecent(cursor){
    const current = session;
    if (!current || el('recent').disabled) return;
    el('recent').disabled = true;
    if(!cursor)clearRecent();
    try {
      const {items,before} = await call('/v1/my-submissions','POST',{eventCode:current.eventCode,before:cursor},current.token);
      if (current !== session) return;
      const list = items.slice(0,10).map(item => {
        const row = document.createElement('li');
        const score = submissionScore(item);
        row.textContent = [new Date(item.receivedAt).toLocaleString(),item.submissionId,
          item.submissionStatus.replaceAll('_',' '),score].join(' · ');
        if (current.replayUploadAvailable && item.submissionStatus === 'completed') {
          const use = document.createElement('button');
          use.textContent = 'Use for correction';
          use.onclick = () => {
            if (session !== current || el('correction').inert) return;
            if (el('correct-value').value && !window.confirm('Discard your unsent correction?')) return;
            el('correction').reset();
            resetCorrection();
            el('correct-record').value = item.submissionId;
            el('correction').parentElement.open = true;
            el('correct-field').focus();
          };
          row.append(use);
        }
        return row;
      });
      olderSubmission=before;
      el('older-submissions').hidden=!before;
      el('recent-list').append(...list);
      el('recent-status').textContent = list.length ? 'Your latest submissions across channels.' : 'No submissions yet.';
    } catch {
      if (current === session) el('recent-status').textContent = 'Could not load your submissions. Check your connection.';
    } finally { el('recent').disabled = false; }
  };
  const {clearManual,resetCorrection,reset:resetValues}=bindReaderValues({
    el,getSession:()=>session,call,clearRecent,loadParser:()=>import('/reader-log.js')
  });
  let receiptRevision = 0;
  function setReference(id) {
    receiptRevision++;
    el('reference').value = id;
    el('delivery').textContent = '';
  }
  el('reference').oninput = () => { receiptRevision++; el('delivery').textContent = ''; };
  el('receipt').onsubmit = async event => {
    event.preventDefault();
    if (!session) return;
    const revision = ++receiptRevision;
    const submissionId = el('reference').value.trim();
    const output = el('delivery');
    output.textContent = 'Checking delivery…';
    try {
      const receipt = await call('/v1/receipt-status','POST',{eventCode:session.eventCode,submissionId},session.token);
      if (revision !== receiptRevision) return;
      if (receipt.submissionId !== submissionId) throw Error('Reference mismatch');
      if (receipt.status === 'pending') { output.textContent = 'Pending confirmation. Keep this reference and check again.'; return; }
      if (receipt.status === 'score_rejected') { output.textContent = 'Score declined. Check the scheduled game with the organizer.'; return; }
      if (!['replay_received','score_received'].includes(receipt.status) || !receipt.recordId) throw Error('Invalid receipt');
      const score = submissionScore(receipt);
      output.textContent = [receipt.status === 'replay_received' ? 'Replay received' : 'Measurement received',
        'Organizer submission '+receipt.recordId,receipt.submissionStatus.replaceAll('_',' '),score].join(' · ');
    } catch (error) {
      if (revision === receiptRevision) output.textContent = error.status === 404 ?
        'No receipt found for this reference in your tournament. Check the reference before retrying.' :
        'Could not verify delivery. Check your connection and try again.';
    }
  };
  let timer, failures = 0;
  window.addEventListener('online', () => { if (session) void refresh(); });
  async function refresh() {
    const current = session;
    if (!current || el('refresh').disabled) return;
    clearTimeout(timer);
    el('refresh').disabled = true;
    try {
      const {signedSnapshot,replayUploadAvailable} = await call('/v1/events/' + current.eventCode + '/snapshot','GET',undefined,current.token);
      const snapshot = await verifyBrowserUpdate(signedSnapshot,key,current.eventCode,previous);
      if (session !== current) return;
      if(typeof replayUploadAvailable==='boolean')current.replayUploadAvailable=replayUploadAvailable;
      const closed=snapshot.event.status==='closed';
      if(closed)current.replayUploadAvailable=false;
      el('lookup').parentElement.hidden=!current.replayUploadAvailable;
      for(const option of el('audience').options)option.disabled=closed&&option.value!=='appeal';
      if(closed && el('audience').value!=='appeal'){
        compose.reset();messageRetry=null;el('audience').value='appeal';el('audience').onchange();
      }
      const policy = snapshot.view?.evidenceRequirements;
      offerEvidence(policy);
      void matchReports.sync(current.replayUploadAvailable||closed?current:null);
      el('receipt').hidden = !current.replayUploadAvailable;
      el('correction').parentElement.hidden = !current.replayUploadAvailable;
      const eligible = (policy?.scoreGames || policy?.occurrences || []).filter(game =>
        ['damage','kills'].includes(game.logScoreMetric) && (game.items || policy.items).some(item =>
          item.id === 'python_log' && ['required','optional'].includes(item.status)));
      if (JSON.stringify(eligible) !== JSON.stringify(games)) {
        invalidate();
        games = eligible;
        el('game').replaceChildren(...games.map(game =>
          new Option('Round ' + game.roundNumber + ' · Game ' + game.gameNumber,game.gameId)));
      }
      if(!current.replayUploadAvailable){invalidate();resetValues();}
      el('measurement').hidden = !games.length || !current.replayUploadAvailable;
      previous = signedSnapshot;
      failures = 0;
      const lines=scheduleLines(snapshot);
      el('published-schedule').hidden=!lines.length;
      el('schedule-lines').replaceChildren(...lines.map(line=>{
        const item=document.createElement('li');
        item.textContent=line;
        return item;
      }));
      el('results').replaceChildren(...snapshot.standings.map(row => {
        const item = document.createElement('li');
        item.textContent = standingColumns(snapshot.view,row).map(column=>column.value).join(' · ');
        return item;
      }));
      report(current.eventCode + ' · Verified update ' + signedSnapshot.updateSequence +
        (closed?' · Event closed. View history or file an eligible appeal.':'') +
        (snapshot.standings.length ? '' : ' · No standings published yet.'));
    } catch (error) {
      if (session !== current) return;
      if (error.status === 401 || error.status === 403) {
        disconnect();
        report('Session expired or revoked. Request a new invitation.');
        return;
      }
      failures++;
      const delay=Math.min(60,5*2**(failures-1));
      report('Unable to verify a new update. '+(previous?'Showing the last verified results. ':'No verified results yet. ')+
        'Retrying automatically in '+delay+' seconds.');
    } finally {
      el('refresh').disabled = false;
      if (session === current) timer = setTimeout(refresh, failures ? Math.min(60000,5000 * 2 ** (failures-1)) : 25000);
    }
  }
  for (const id of ['register','connect']) el(id).onsubmit = async event => {
    event.preventDefault();
    const eventCode = el('event').value.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(eventCode)) { report('Enter the tournament event code.'); return; }
    el('access').inert = true;
    try {
      if (id === 'register') {
        await call('/v1/registration-requests','POST',{eventCode,name:el('name').value,realm:el('realm').value});
        report('Request sent. Contact your organizer privately to receive a code.');
      } else {
        const code = el('code').value.trim();
        el('code').value = '';
        const reply = await call('/v1/viewer-sessions','POST',{eventCode,code});
        if (reply.eventCode !== eventCode || !reply.token) throw Error('Invalid session');
        session = reply;
        el('messages').hidden=!reply.messagesAvailable;
        el('access').hidden = true;
        el('connected').hidden = false;
        await refresh();
      }
    } catch (error) {
      if (id==='register') report(error.status===429?
        'Registration is busy. Wait and try again or contact the organizer privately.':
        'Request failed. Check the event code, game name, realm and connection, then try again.');
      else report('Check your event code, invitation and connection. Ask for a fresh code if it expired or was already used.');
    }
    finally { el('access').inert = false; }
  };
  el('refresh').onclick = refresh;
  function disconnect() {
    folder.clear();
    clearTimeout(timer);
    failures = 0;
    categories = [];
    session = previous = null;
    matchReports.reset();
    messageRetry=null;compose.reset();el('audience').onchange();
    el('discord-chat').hidden=true;before=undefined;pageRequest++;el('older-messages').hidden=true;
    el('message-list').replaceChildren();el('message-status').textContent='';
    invalidate();
    games = [];
    replayRecords.clear();
    clearRecent();
    el('correction').reset();
    resetCorrection();
    setReference('');
    el('receipt').hidden = true;
    clearManual();
    el('record').value = '';
    resetFile();
    el('evidence').hidden = true;
    el('measurement').reset();
    el('measurement').hidden = true;
    el('published-schedule').hidden=true;
    el('schedule-lines').replaceChildren();
    el('results').replaceChildren();
    el('connected').hidden = true;
    el('access').hidden = false;
  }
  el('leave').onclick = async () => {
    const current = session;
    disconnect();
    try {
      await call('/v1/viewer-sessions','DELETE',undefined,current.token);
      if (!session) report('Disconnected.');
    } catch { if (!session) report('Disconnected locally. The server could not confirm revocation.'); }
  };
}

if (typeof document !== 'undefined') start();
