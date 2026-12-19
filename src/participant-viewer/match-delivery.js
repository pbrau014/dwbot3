import {matchRequest,reportMetrics,validReportValue} from './match-request.js';

const storageKey=(scope,gameId)=>'dwbot-reader-match-v1:'+scope+':'+gameId;
const retryable=new Set(['queued','checking']);
const refused=new Set(['check_measurements','assignment_changed','battle_mismatch','invalid_match_request',
  'submission_cap_reached','submission_deadline_passed']);
const hash=value=>typeof value==='string' && /^[0-9a-f]{64}$/.test(value);
const key=value=>typeof value==='string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const receipt=(data,gameId)=>data?.gameId===gameId && ['received','action_needed'].includes(data.status) &&
  key(data.reportId) && key(data.submissionId) && typeof data.receivedAt==='string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(data.receivedAt) &&
  Number.isFinite(Date.parse(data.receivedAt));

function received({gameId,reportId,submissionId,receivedAt,status,needsScreenshot}) {
  return {phase:'received',receipt:{gameId,reportId,submissionId,receivedAt,status,
    ...(needsScreenshot===true?{needsScreenshot:true}:{})}};
}

// Drafts are strictly numeric game data. Session credentials, source lines,
// file handles and display names never become part of a saved report.
function cleanDraft(draft) {
  const draftNumbers=values=>Object.fromEntries(reportMetrics.flatMap(id=>{
    const n=values?.[id];
    return validReportValue(n)?[[id,n]]:[];
  }));
  return {phase:'draft',revision:hash(draft.revision)?draft.revision:null,
    arenaId:typeof draft.arenaId==='string' && /^[1-9]\d{0,39}$/.test(draft.arenaId)?draft.arenaId:null,
    outcome:['win','loss','draw'].includes(draft.outcome)?draft.outcome:null,
    values:draftNumbers(draft.values),originals:draftNumbers(draft.originals),
    ...(refused.has(draft.refusal)?{refusal:draft.refusal}:{})};
}

export function reopen(body,refusal=null) {
  const values={},originals={};
  for (const item of body.values) {
    values[item.id]=item.value;
    if (['participant_correction','local_measurement'].includes(item.source)) originals[item.id]=item.original??item.value;
  }
  return cleanDraft({...body,values,originals,refusal});
}

export function prepareReport({eventCode,match,draft,retryKey}) {
  if (match.state!=='ready' || draft.revision!==match.revision || !draft.outcome ||
      (match.arenaId && match.arenaId!==draft.arenaId) ||
      (match.verifiedOutcome && draft.outcome!==match.verifiedOutcome)) return null;
  const values=match.inputs.map(({id,verified})=>{
    const value=draft.values[id],original=draft.originals[id];
    if (validReportValue(verified)) return value===verified?{id,value,source:'organizer_verified'}:null;
    if (!validReportValue(original)) return {id,value,source:'participant'};
    if (!match.logAllowed) return null;
    return value===original ? {id,value,source:'local_measurement'} :
      {id,value,source:'participant_correction',original};
  });
  if (match.logMetric && !values.some(v=>v?.id===match.logMetric && v.source==='local_measurement')) return null;
  return matchRequest({eventCode,gameId:match.gameId,revision:match.revision,retryKey,confirmed:true,
    arenaId:draft.arenaId??null,outcome:draft.outcome,values});
}

export function matchStorage(storage,scope,eventCode) {
  if (!hash(scope)) throw Error('missing_report_scope');
  const path=id=>{
    if (!key(id)) throw Error('invalid_match');
    return storageKey(scope,id);
  };
  function read(id) {
    const raw=storage.getItem(path(id));
    if (raw===null) return null;
    const data=JSON.parse(raw);
    if (data?.phase==='draft') return cleanDraft(data);
    if (data?.phase==='received' && receipt(data.receipt,id)) return received(data.receipt);
    const body=matchRequest(data?.body);
    if (retryable.has(data?.phase) && body?.confirmed && body.eventCode===eventCode && body.gameId===id)
      return {phase:data.phase,body};
    throw Error('invalid_local_receipt');
  }
  const write=(id,data)=>{storage.setItem(path(id),JSON.stringify(data));return data;};
  function draft(id,data) {
    const prior=read(id);
    if (prior && prior.phase!=='draft') throw Error('already_confirmed');
    return write(id,cleanDraft(data));
  }
  function accept(data) {
    const body=matchRequest(data);
    if (!body?.confirmed || body.eventCode!==eventCode || read(body.gameId)?.phase!=='draft') throw Error('review_again');
    return write(body.gameId,{phase:'queued',body});
  }
  function cancel(id) {
    const saved=read(id);
    if (saved?.phase!=='queued') throw Error('reconcile_first');
    return write(id,reopen(saved.body));
  }
  // Mark uncertain delivery before the first request. A lost response cannot
  // turn into a second consent or a replacement with different field values.
  async function deliver(id,send,current=()=>true) {
    let item=read(id);
    if (!retryable.has(item?.phase) || !current()) return item;
    const {body}=item;
    const same=()=>{
      const now=read(id);
      return now?.phase==='checking' && now.body.retryKey===body.retryKey;
    };
    try {
      let answer;
      if (item.phase==='checking') {
        answer=await send({eventCode,gameId:id,retryKey:body.retryKey});
        if (!same() || !current()) return read(id);
        if (answer?.status==='not_received' && answer.gameId===id) answer=null;
        else if (!receipt(answer,id)) return item;
      } else {
        item=write(id,{phase:'checking',body});
      }
      if (!answer && same() && current()) answer=await send(body);
      if (!same()) return read(id);
      if (receipt(answer,id)) return write(id,received(answer));
      if (refused.has(answer?.error)) return write(id,reopen(body,answer.error));
      return item;
    } catch { return read(id); }
  }
  return {read,draft,accept,cancel,deliver};
}
