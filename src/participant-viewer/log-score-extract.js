const RESULT_MARKER = '[SysMessagesFactory] Got message: ';
const FIELDS = Object.freeze({ damage: 'damage', kills: 'shipsKilled' });
const MAX_LINE = 1024 * 1024;

/** Scan a participant-selected local file, rejecting conflicting matches. */
export async function extractScoreFromLog(file, metric, arenaId) {
  if (typeof file?.name !== 'string' || !/^python(?:_[0-9]+)?\.log$/i.test(file.name) || !Number.isSafeInteger(file.size) ||
      file.size < 1 || file.size > 16 * 1024 * 1024 || typeof file.stream !== 'function') {
    throw new Error('Choose a nonempty Python log (python.log or a rotated copy) no larger than 16 MiB.');
  }
  let result = null;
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
    const score = extractBattleScore(RESULT_MARKER + suffix, metric, arenaId);
    if (!score) return;
    if (result && result[metric] !== score[metric]) throw new Error('The battle log contains conflicting scores for this battle.');
    result = score;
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
  if (!Object.hasOwn(FIELDS, metric) || !/^[0-9]{1,40}$/.test(arenaId) ||
      typeof line !== 'string' || line.length > MAX_LINE) return null;
  const marker = line.indexOf(RESULT_MARKER);
  if (marker < 0) return null;
  const tokens = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|[{}\[\]():,]|[^{}\[\]():,'"\s]+|\s+|./gy;
  tokens.lastIndex = marker + RESULT_MARKER.length;
  const stack = [];
  const values = new Map();
  let dataDepth = 0;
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
  const raw = /^([0-9]+)L?$/.exec(values.get(FIELDS[metric]) || '');
  const value = raw ? Number(raw[1]) : NaN;
  return (arena?.[1] || arena?.[2]) === arenaId && Number.isSafeInteger(value) ? { [metric]: value } : null;
}
