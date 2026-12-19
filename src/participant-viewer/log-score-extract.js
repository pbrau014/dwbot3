const RESULT_MARKER = '[SysMessagesFactory] Got message: ';
const FIELDS = Object.freeze({ damage: 'damage', kills: 'shipsKilled' });
const ECONOMY = Object.freeze({ credits: 'credits', ship_xp: 'exp', free_xp: 'freeXP' });
export const measurementLabels = Object.freeze({
  damage:'Damage', kills:'Kills', credits:'Credits', ship_xp:'Ship XP', free_xp:'Free XP'
});

// Supplemental claims use catalog IDs. Ship XP is never Base XP.
export function allowedClaimPreview(values, allowed) {
  const result={};
  for (const [key,id] of Object.entries({damage:'damage',kills:'kills',credits:'credits',ship_xp:'ship_xp',free_xp:'freeXp'})) {
    if(allowed.has(id)&&Object.hasOwn(values??{},key)&&Number.isSafeInteger(values[key])&&values[key]>=0)
      result[id]=values[key];
  }
  return result;
}

function economicValues(entries) {
  const result = {};
  if (!Array.isArray(entries)) return result;
  for (const [id, subtype] of Object.entries(ECONOMY)) {
    const matches = entries.filter(item => item?.subtype === subtype);
    if (matches.length !== 1) continue;
    const value = matches[0].amount;
    if (Number.isSafeInteger(value) && value >= 0) result[id] = value;
  }
  return result;
}

const MAX_LINE = 1024 * 1024;

/** Scan a participant-selected local file, rejecting conflicting matches. */
export async function extractScoreFromLog(file, metric, arenaId) {
  if (typeof metric !== 'string' || !Object.hasOwn(FIELDS, metric)) return null;
  return scanMeasurements(file, arenaId, [metric]);
}

const discoverBattle=Symbol('local battle discovery');

export function monitoringAdvice(error) {
  if(error?.name==='NotAllowedError'||error?.name==='SecurityError')
    return 'Folder access denied. Select the folder again and allow read access, or choose a local file manually.';
  if(error?.name==='AbortError')return 'Folder selection cancelled. Nothing was sent.';
  if(error?.message==='Monitoring timed out')
    return 'No matching result yet. Check the battle ID and folder. If the game restarted, include rotated logs and try again.';
  if(error?.message==='Multiple new battles. Enter the battle ID.')
    return 'Multiple new battles found. Enter the matching battle ID and retry.';
  if(/conflicting/i.test(error?.message||''))
    return 'Conflicting values found. Verify the battle ID and check the result with the organizer before submitting.';
  return 'Monitoring stopped. Select the local file manually or try again.';
}

// Session-only folder access. Never enumerate entries or send file data.
export async function waitForBattleMeasurement(directory,arenaId,metric,signal,
  pause=()=>new Promise(resolve=>setTimeout(resolve,10000)),preview=false,
  {includeRotated=false,maxChecks=180}={}) {
  if(!['damage','kills'].includes(metric)||typeof arenaId!=='string'||!/^\d{0,40}$/.test(arenaId)||
     !Number.isSafeInteger(maxChecks)||maxChecks<1||maxChecks>360)throw new Error('Invalid battle selection');
  const names=includeRotated?['python.log',...Array.from({length:5},(_,i)=>'python_'+(i+1)+'.log')]:['python.log'];
  const armedAt=Date.now();
  let baseline;
  for(let attempt=0;attempt<maxChecks&&!signal.aborted;attempt++){
    const candidates=new Map();
    let readable=false,interrupted=false;
    for(const name of names){
      if(signal.aborted)return null;
      try {
        const handle=await directory.getFileHandle(name);
        if(signal.aborted)return null;
        const file=await handle.getFile();
        if(signal.aborted)return null;
        if(file.name!==name)throw new Error('Unexpected log file');
        if(!arenaId && name!=='python.log' && file.lastModified<armedAt)continue;
        readable=true;
        if(!file.size)continue;
        if(!arenaId){
          for(const [id,value] of await scanMeasurements(file,discoverBattle,[metric])){
            if(baseline?.has(id))continue;
            const prior=candidates.get(id);
            candidates.set(id,{file,value:prior && prior.value!==value?null:value});
          }
        }else{
          const values=preview?await extractBattleMeasurements(file,arenaId):await extractScoreFromLog(file,metric,arenaId);
          if(!values || !Object.hasOwn(values,metric))continue;
          const prior=candidates.get(arenaId)?.values;
          if(prior && Object.keys(values).some(key=>Object.hasOwn(prior,key) && values[key]!==prior[key]))
            throw new Error('Conflicting battle results.');
          candidates.set(arenaId,{values:{...prior,...values}});
        }
      }catch(error){
        if(signal.aborted)return null;
        if(error.name==='NotReadableError')interrupted=true;
        else if(error.name!=='NotFoundError')throw error;
      }
    }
    if(signal.aborted)return null;
    if(!interrupted && readable){
      if(arenaId && candidates.has(arenaId)){
        const {values}=candidates.get(arenaId);
        return preview?values:{[metric]:values[metric]};
      }
      if(!arenaId){
        if(!baseline)baseline=new Set(candidates.keys());
        else if(candidates.size>1)throw new Error('Multiple new battles. Enter the battle ID.');
        else if(candidates.size===1){
          const [[id,{file,value}]]=candidates;
          if(value===null)throw new Error('Conflicting battle results.');
          const scores=preview?await extractBattleMeasurements(file,id):{[metric]:value};
          if(signal.aborted)return null;
          if(scores?.[metric]!==value)throw new Error('Battle changed during preview');
          return {arenaId:id,...scores};
        }
      }
    }
    if(!signal.aborted && attempt+1<maxChecks)await pause();
  }
  if(signal.aborted)return null;
  throw new Error('Monitoring timed out');
}

export async function extractBattleMeasurements(file, arenaId) {
  if (/\.wowsreplay$/i.test(file?.name)) return extractReplayMeasurements(file,arenaId);
  return scanMeasurements(file, arenaId, [...Object.keys(FIELDS), 'economy']);
}

async function scanMeasurements(file, arenaId, metrics) {
  const discovering=arenaId===discoverBattle;
  if (!discovering && (typeof arenaId !== 'string' || !/^[0-9]{1,40}$/.test(arenaId))) return null;
  if (typeof file?.name !== 'string' || !/^python(?:_[0-9]+)?\.log$/i.test(file.name) || !Number.isSafeInteger(file.size) ||
      file.size < 1 || file.size > 16 * 1024 * 1024 || typeof file.stream !== 'function') {
    throw new Error('Choose a nonempty Python log (python.log or a rotated copy) no larger than 16 MiB.');
  }
  let result = discovering?new Map():null;
  const markerBytes = new TextEncoder().encode(RESULT_MARKER);
  const markerPrefix = new Uint8Array(markerBytes.length);
  for (let i = 1, prefix = 0; i < markerBytes.length; i += 1) {
    while (prefix && markerBytes[i] !== markerBytes[prefix]) prefix = markerPrefix[prefix - 1];
    if (markerBytes[i] === markerBytes[prefix]) prefix += 1;
    markerPrefix[i] = prefix;
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let markerMatch = 0;
  let candidateBytes = null;
  const inspectCandidate = () => {
    if (!candidateBytes) return;
    let suffix;
    try { suffix = decoder.decode(Uint8Array.from(candidateBytes)); }
    catch { throw new Error('The score record in python.log is not valid UTF-8. Choose the original file.'); }
    for (const metric of metrics) {
      const score = extractBattleScore(RESULT_MARKER + suffix, metric, arenaId);
      if (!score) continue;
      if(discovering){
        const id=score.arenaId;
        result.set(id,result.has(id)&&result.get(id)!==score[metric]?null:score[metric]);
        continue;
      }
      if (result && Object.keys(score).some(id => Object.hasOwn(result,id) && result[id] !== score[id]))
        throw new Error('The battle log contains conflicting scores for this battle.');
      result = { ...result, ...score };
    }
  };
  const resetLine = () => { markerMatch = 0; candidateBytes = null; };
  try {
    for await (const chunk of file.stream()) {
      for (const byte of chunk) {
        if (byte === 0x0a) {
          inspectCandidate();
          resetLine();
          continue;
        }
        if (candidateBytes) {
          candidateBytes.push(byte);
          if (candidateBytes.length > MAX_LINE) throw new Error('The score record in python.log is oversized.');
          continue;
        }
        while (markerMatch && byte !== markerBytes[markerMatch]) markerMatch = markerPrefix[markerMatch - 1];
        if (byte === markerBytes[markerMatch]) markerMatch += 1;
        if (markerMatch === markerBytes.length) candidateBytes = [];
      }
    }
  } catch (error) {
    if (error instanceof TypeError && /decode|utf-8/i.test(error.message || '')) throw new Error('The score record in python.log is not valid UTF-8. Choose the original file.');
    throw error;
  }
  inspectCandidate();
  return result;
}

/** Scan a local result line without decoding or copying unrelated values into a result. */
export function extractBattleScore(line, metric, arenaId) {
  if (typeof metric !== 'string' || (metric !== 'economy' && !Object.hasOwn(FIELDS, metric)) ||
      (arenaId!==discoverBattle && (typeof arenaId !== 'string' || !/^[0-9]{1,40}$/.test(arenaId))) ||
      typeof line !== 'string' || line.length > MAX_LINE) return null;
  const marker = line.indexOf(RESULT_MARKER);
  if (marker < 0) return null;
  const tokens = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|[{}\[\]():,]|[^{}\[\]():,'"\s]+|\s+|./gy;
  tokens.lastIndex = marker + RESULT_MARKER.length;
  const stack = [];
  const values = new Map();
  let dataDepth = 0;
  let currencyDepth = 0;
  const entries = [];
  let entry, field, phase;
  let state = 'key';
  let key;
  const take = () => {
    let token;
    do { token = tokens.exec(line)?.[0]; } while (token && /^\s+$/.test(token));
    return token;
  };
  if (take() !== '{') return null;
  stack.push('}');
  for (let token; (token = take());) {
    if (currencyDepth && stack.length === currencyDepth && token === '{') {
      entry = {};
      phase = 'key';
      entries.push(entry);
    } else if (currencyDepth && stack.length === currencyDepth + 1 && entry) {
      if (phase === 'key') field = /^['"](amount|subtype)['"]$/.exec(token)?.[1];
      if (phase === 'value' && field) {
        if (Object.hasOwn(entry,field)) return null;
        const end = tokens.lastIndex;
        if (![',','}'].includes(take())) return null;
        tokens.lastIndex = end;
        entry[field] = field === 'subtype' ? /^['"](credits|exp|freeXP)['"]$/.exec(token)?.[1]
          : Number(/^([0-9]+)L?$/.exec(token)?.[1]);
      }
      phase = token === ':' ? 'value' : token === ',' ? 'key' : 'other';
      if (token === '}') entry = null;
    }
    if (currencyDepth === stack.length && token === ']') currencyDepth = 0;
    if (stack.length === 1 || (dataDepth && stack.length === dataDepth)) {
      if (state === 'key' && /^['"][A-Za-z]+['"]$/.test(token)) key = token.slice(1, -1);
      else if (state === 'key') key = null;
      if (state === 'value' && ((stack.length === 1 && (key === 'type' || key === 'typeId')) ||
          (stack.length === dataDepth && (key === 'arenaUniqueID' || key === FIELDS[metric])))) {
        if (values.has(key)) return null;
        const next = tokens.lastIndex;
        if (![',', '}'].includes(take())) return null;
        tokens.lastIndex = next;
        values.set(key, token);
      }
      if (metric === 'economy' && state === 'value' && stack.length === dataDepth && key === 'economicCurrency') {
        if (values.has(key) || token !== '[') return null;
        values.set(key,true);
        currencyDepth = dataDepth + 1;
      }
      if (state === 'value' && stack.length === 1 && key === 'data' && token === '{') {
        if (dataDepth || values.has('data')) return null;
        dataDepth = 2;
        values.set('data', true);
      }
      state = token === ':' ? 'value' : token === ',' || (token === '{' && dataDepth === 2 && stack.length === 1) ? 'key' : 'other';
    }
    if (token === '{' || token === '[' || token === '(') stack.push({ '{': '}', '[': ']', '(': ')' }[token]);
    if (token === '}' || token === ']' || token === ')') {
      if (stack.length === dataDepth) dataDepth = 0;
      if (stack.pop() !== token) return null;
      if (!stack.length) break;
    }
  }
  if (stack.length) return null;
  const legacyResult = /^(['"])BattleResults\1$/.test(values.get('type') || '');
  const currentResult = values.get('typeId') === '5' &&
    /^, builder: (?:[\w]+\.)*BattleResultsMessageBuilder;/.test(line.slice(tokens.lastIndex));
  if (!legacyResult && !currentResult) return null;
  const arena = /^(?:([0-9]{1,40})L?|['"]([0-9]{1,40})['"])$/.exec(values.get('arenaUniqueID') || '');
  if (metric === 'economy') {
    const scores = economicValues(entries);
    return (arena?.[1] || arena?.[2]) === arenaId && Object.keys(scores).length ? scores : null;
  }
  const raw = /^([0-9]+)L?$/.exec(values.get(FIELDS[metric]) || '');
  const value = raw ? Number(raw[1]) : NaN;
  if(arenaId===discoverBattle && arena && Number.isSafeInteger(value))return {arenaId:arena[1]||arena[2],[metric]:value};
  return (arena?.[1] || arena?.[2]) === arenaId && Number.isSafeInteger(value) ? { [metric]: value } : null;
}

/** Only explicit, arena-bound personal results in local JSON blocks are eligible.
 * Encrypted packet streams, team lists and player identities are never submitted.
 */
async function extractReplayMeasurements(file, arenaId) {
  if (typeof arenaId !== 'string' || !/^[0-9]{1,40}$/.test(arenaId) ||
      file.size < 12 || file.size > 64 * 1024 * 1024) return null;
  const header = new DataView(await file.slice(0,8).arrayBuffer());
  if (header.getUint32(0) !== 0x12323411) return null;
  const count = header.getUint32(4,true);
  if (!count || count > 16) return null;
  const scores = {};
  let offset = 8;
  for (let index=0;index<count;index++) {
    if (offset + 4 > file.size) return null;
    const length = new DataView(await file.slice(offset,offset+4).arrayBuffer()).getUint32(0,true);
    offset += 4;
    if (!length || length > 8*1024*1024 || offset+length > file.size) return null;
    let block;
    try {
      const bytes = await file.slice(offset,offset+length).arrayBuffer();
      block = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes), (key,value,context) =>
        key === 'arenaUniqueID' && typeof value === 'number' ? context?.source ?? (Number.isSafeInteger(value)?String(value):null) : value);
    } catch { return null; }
    offset += length;
    if (block?.type !== 'BattleResults' || block.data?.arenaUniqueID !== arenaId) continue;
    for (const [metric,value] of Object.entries(economicValues(block.data.economicCurrency))) {
      if (Object.hasOwn(scores,metric) && scores[metric] !== value) return null;
      scores[metric] = value;
    }
    for (const [metric,field] of Object.entries(FIELDS)) {
      const value = block.data[field];
      if (!Number.isSafeInteger(value) || value < 0) continue;
      if (Object.hasOwn(scores,metric) && scores[metric] !== value) return null;
      scores[metric] = value;
    }
  }
  return Object.keys(scores).length ? scores : null;
}
