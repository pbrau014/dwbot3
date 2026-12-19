// Shared by the hosted Reader, the installed loopback proxy and the organizer.
// Reconstruct a small, closed message. No File, log text, paths, arbitrary metadata or identity fields.
// Reject pasted game records before the Reader sends any free-text operation.
export function containsLog(value) {
  if (typeof value !== 'string') return false;
  return /\[(?:SysMessagesFactory|BattleReplay)\]|['"]arenaUniqueID['"]\s*:|['"]type['"]\s*:\s*['"]BattleResults['"]/i.test(value) ||
    /(?:^|\n)\s*\d{4}[-.]\d{2}[-.]\d{2}\s+\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\s*:?\s*(?:\[|(?:INFO|DEBUG|WARNING|ERROR|NOTICE)\b)/i.test(value) ||
    /(?:[a-z]:\\|\/(?:Users|home)\/)[^\r\n]*[\\/]python(?:_\d+)?\.log\b/i.test(value);
}

const token = /^[a-zA-Z0-9_-]{16,80}$/;
const gameKey = /^[a-zA-Z0-9_-]{1,100}$/;
const sha = /^[a-f0-9]{64}$/;
const valid = (pattern,value) => typeof value === 'string' && pattern.test(value);
const exact = (value,keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));

export const reportMetrics = Object.freeze([
  'damage','kills','base_xp','warships_damaged','spotting_damage','potential_damage','warships_spotted',
  'squadrons_spotted','objective_points','key_area_defense','fires','incapacitated','aircraft_damage',
  'artillery_hits','artillery_damage','he_hits','he_damage','ap_hits','ap_damage',
]);
export const validReportValue = value => Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647;

export function requestedEvidenceAvailable(request,reply) {
  return Boolean(request && Array.isArray(reply?.requests) && reply.requests.some(item=>
    item.kind===request.kind && item.submissionId===request.submissionId &&
    item.gameId===request.gameId && item.round===request.round && item.game===request.game &&
    item.field===request.field));
}

function measurement(field) {
  if (!reportMetrics.includes(field?.id) || !validReportValue(field.value)) return null;
  const {id,value,source} = field;
  if (source === 'participant' && exact(field,['id','source','value'])) return {id,value,source};
  if (source === 'organizer_verified' && ['damage','kills','base_xp'].includes(id) &&
      exact(field,['id','source','value'])) return {id,value,source};
  if (!['damage','kills'].includes(id)) return null;
  if (source === 'local_measurement' && exact(field,['id','source','value'])) return {id,value,source};
  if (source === 'participant_correction' && exact(field,['id','source','value','original']) &&
      validReportValue(field.original) && field.original !== value) return {id,value,source,original:field.original};
  return null;
}

export function matchRequest(data) {
  const eventCode = data?.eventCode;
  if (!valid(/^[A-Z0-9][A-Z0-9_-]{0,39}$/,eventCode)) return null;
  if (exact(data,['eventCode'])) return {eventCode};
  const {retryKey,gameId,revision,arenaId,outcome} = data;
  if (!valid(token,retryKey) || !valid(gameKey,gameId)) return null;
  if (exact(data,['eventCode','gameId','retryKey'])) return {eventCode,gameId,retryKey};
  if (!exact(data,['eventCode','gameId','retryKey','revision','arenaId','outcome','values','confirmed']) ||
      data.confirmed !== true || !valid(sha,revision) ||
      !(arenaId === null || valid(/^[1-9][0-9]{0,39}$/,arenaId)) ||
      !['win','loss','draw'].includes(outcome) || !Array.isArray(data.values) ||
      data.values.length < 1 || data.values.length > reportMetrics.length) return null;
  const values = Array.from(data.values,measurement);
  if (values.some(v => !v || (v.source !== 'participant' && !arenaId)) ||
      new Set(values.map(v => v.id)).size !== values.length) return null;
  values.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {eventCode,gameId,retryKey,revision,arenaId,outcome,values,confirmed:true};
}
