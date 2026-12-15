import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { publicSnapshotSha256, validatePublicTournamentSnapshot, publicSnapshotLimits } from './public-feed-contract.js';

const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const tokenHash = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

export function createJsonSnapshotStore({ directory, clock = () => Date.now(), viewerSessionTtlMs = 4 * 60 * 60 * 1000 } = {}) {
  if (typeof directory !== 'string' || !directory.trim()) throw new Error('A feed snapshot directory is required.');
  const root = path.resolve(directory);
  const issuedCodes = new Map();
  const viewerSessions = new Map();
  const pathFor = (code) => {
    if (typeof code !== 'string' || !EVENT_CODE.test(code)) throw new Error('Event code is invalid.');
    return path.join(root, code + '.json');
  };
  // Keep one atomic record per event. Retired records retain a revision
  // watermark but contain no public payload. Older on-disk records are read
  // without migration; missing pre-upgrade records cannot be reconstructed.
  const pending = new Map();
  function serialize(eventCode, operation) {
    const destination=pathFor(eventCode);
    const previous=pending.get(destination) || Promise.resolve();
    const task=previous.catch(()=>{}).then(async()=>{
      await fs.mkdir(root,{recursive:true,mode:0o700});
      const lock=destination+'.lock';
      try { await fs.mkdir(lock,{mode:0o700}); }
      catch(error) {
        if(error.code==='EEXIST') throw Object.assign(new Error('Feed event storage is locked; retry or inspect an interrupted writer.'),{code:'feed_storage_busy'});
        throw error;
      }
      try { return await operation(destination); }
      finally { await fs.rmdir(lock); }
    });
    pending.set(destination,task);
    return task.finally(()=>{if(pending.get(destination)===task)pending.delete(destination);});
  }
  async function readRecord(eventCode) {
    const file=pathFor(eventCode);
    let metadata;
    try { metadata=await fs.lstat(file); }
    catch(error) {if(error.code==='ENOENT')return null;throw error;}
    const limit=publicSnapshotLimits().maxBytes+1024;
    if(!metadata.isFile()||metadata.isSymbolicLink())throw new Error('Stored feed snapshot has an unsafe record type.');
    if(metadata.size<1||metadata.size>limit)throw new Error('Stored feed snapshot exceeds its size limit.');
    const handle=await fs.open(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    let bytes;
    try {
      const before=await handle.stat();
      if(!before.isFile()||before.dev!==metadata.dev||before.ino!==metadata.ino||before.size<1||before.size>limit)throw new Error('Stored feed snapshot integrity check failed.');
      const buffer=Buffer.alloc(before.size+1);
      let total=0;
      while(total<buffer.length){
        const {bytesRead}=await handle.read(buffer,total,buffer.length-total,total);
        if(!bytesRead)break;
        total+=bytesRead;
      }
      const after=await handle.stat();
      if(total!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw new Error('Stored feed snapshot integrity check failed.');
      bytes=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,total));
    } finally {await handle.close();}
    const stored=JSON.parse(bytes);
    if(!stored || !/^[a-f0-9]{64}$/.test(stored.sha256||'') || !Number.isSafeInteger(stored.expiresAt) || stored.expiresAt<1)throw new Error('Stored feed snapshot integrity check failed.');
    if(stored.snapshot===null) {
      if(Object.keys(stored).sort().join(',')!=='expiresAt,sha256,snapshot,sourceVersion' ||
         !Number.isSafeInteger(stored.sourceVersion) || stored.sourceVersion<1)throw new Error('Stored feed watermark integrity check failed.');
      return stored;
    }
    validatePublicTournamentSnapshot(stored.snapshot,{expectedEventCode:eventCode});
    if(publicSnapshotSha256(stored.snapshot)!==stored.sha256)throw new Error('Stored feed snapshot integrity check failed.');
    return {snapshot:stored.snapshot,sha256:stored.sha256,expiresAt:stored.expiresAt,sourceVersion:stored.snapshot.sourceVersion};
  }
  async function readSnapshot(eventCode) {
    const stored=await readRecord(eventCode);
    return stored?.snapshot && stored.expiresAt>clock()
      ? Object.freeze({snapshot:stored.snapshot,sha256:stored.sha256,expiresAt:stored.expiresAt}) : null;
  }
  async function writeRecord(destination,record) {
    const temporary=destination+'.'+process.pid+'.'+randomBytes(8).toString('hex')+'.tmp';
    try {
      await fs.writeFile(temporary,JSON.stringify(record),{encoding:'utf8',mode:0o600,flag:'wx',flush:true});
      await fs.rename(temporary,destination);
    } finally { await fs.rm(temporary,{force:true}).catch(()=>{}); }
  }
  async function publishSnapshot({eventCode,snapshot,expiresAt}) {
    validatePublicTournamentSnapshot(snapshot,{expectedEventCode:eventCode});
    // Freeze the caller's value at entry, before asynchronous queueing.
    const captured=JSON.parse(JSON.stringify(snapshot));
    validatePublicTournamentSnapshot(captured,{expectedEventCode:eventCode});
    if(!Number.isSafeInteger(expiresAt)||expiresAt<=clock()||expiresAt>clock()+31*86400000)throw new Error('Snapshot expiry is invalid.');
    const sha256=publicSnapshotSha256(captured);
    return serialize(eventCode,async destination=>{
      const previous=await readRecord(eventCode);
      if(previous && (captured.sourceVersion<previous.sourceVersion ||
         (captured.sourceVersion===previous.sourceVersion && (!previous.snapshot||previous.expiresAt<=clock())))) {
        return Object.freeze({status:'stale',sourceVersion:previous.sourceVersion,sha256:previous.sha256});
      }
      if(previous && captured.sourceVersion===previous.sourceVersion) {
        if(sha256!==previous.sha256)throw new Error('A source version cannot be republished with different content.');
        return Object.freeze({status:'reused',sourceVersion:captured.sourceVersion,sha256});
      }
      if(expiresAt<=clock())throw new Error('Snapshot expiry is invalid.');
      await writeRecord(destination,{snapshot:captured,sha256,expiresAt});
      return Object.freeze({status:'published',sourceVersion:captured.sourceVersion,sha256});
    });
  }
  async function issueViewerCode({ eventCode, code, participantId, expiresAt }) {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{20,64}$/.test(code)) throw new Error('Viewer code is invalid.');
    if (typeof participantId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(participantId)) throw new Error('Participant identity is invalid.');
    if (!(await readSnapshot(eventCode))) throw new Error('No current snapshot is available for this event.');
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= clock() || expiresAt > clock() + 20 * 60000) throw new Error('Viewer code expiry is invalid.');
    issuedCodes.set(tokenHash(code), { eventCode, participantId, expiresAt });
    return Object.freeze({ eventCode, expiresAt });
  }
  async function exchangeViewerCode({ eventCode, code }) {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{20,64}$/.test(code)) return null;
    const key = tokenHash(code);
    const record = issuedCodes.get(key);
    issuedCodes.delete(key);
    if (!record || record.eventCode !== eventCode || record.expiresAt <= clock() || !(await readSnapshot(eventCode))) return null;
    const token = randomBytes(32).toString('base64url');
    const expiresAt = clock() + viewerSessionTtlMs;
    viewerSessions.set(tokenHash(token), { eventCode, participantId: record.participantId, expiresAt, replaySubmit: true });
    return Object.freeze({ token, eventCode, expiresAt, capabilities: Object.freeze(['read_public_snapshot', 'submit_own_replay']) });
  }
  async function readForViewer({ eventCode, token }) {
    if (typeof token !== 'string' || token.length < 32) return null;
    const key = tokenHash(token);
    const record = viewerSessions.get(key);
    if (!record || record.expiresAt <= clock()) { if (record) viewerSessions.delete(key); return null; }
    if (record.eventCode !== eventCode) return null;
    const stored = await readSnapshot(eventCode);
    return stored ? Object.freeze({ ...stored, sessionExpiresAt: record.expiresAt }) : null;
  }
  async function authorizeReplaySubmission({ eventCode, token, gameId = null }) {
    if (typeof token !== 'string' || token.length < 32) return null;
    const key = tokenHash(token);
    const record = viewerSessions.get(key);
    if (!record || record.eventCode !== eventCode || !record.replaySubmit || record.expiresAt <= clock()) {
      if (record?.expiresAt <= clock()) viewerSessions.delete(key);
      return null;
    }
    const stored = await readSnapshot(eventCode);
    if (!stored || stored.snapshot.event.status !== 'active') return null;
    const requirements=stored.snapshot.schemaVersion>=4?stored.snapshot.view?.evidenceRequirements:null;
    if(!requirements||!Array.isArray(requirements.items))return null;
    let items=requirements.items;
    if(requirements.scope==='per_occurrence_override'){
      if(stored.snapshot.schemaVersion!==5||!Array.isArray(requirements.occurrences)||typeof gameId!=='string')return null;
      const occurrence=requirements.occurrences.find(item=>item.gameId===gameId);if(!occurrence||!Array.isArray(occurrence.items))return null;items=occurrence.items;
    }else if(requirements.scope!=='tournament_wide'||gameId!==null)return null;
    if(!['replay','python_log'].some(id=>['required','optional'].includes(items.find(item=>item.id===id)?.status)))return null;
    return Object.freeze({ eventCode, participantId: record.participantId, sessionExpiresAt: record.expiresAt, gameId });
  }
  async function authorizeScreenshotSubmission({ eventCode, token, screenshotKind, gameId = null }) {
    if (typeof token !== 'string' || token.length < 32 || !['personal_score', 'team_score', 'detailed_report', 'credits_xp'].includes(screenshotKind)) return null;
    const key = tokenHash(token);
    const record = viewerSessions.get(key);
    if (!record || record.eventCode !== eventCode || record.expiresAt <= clock()) {
      if (record?.expiresAt <= clock()) viewerSessions.delete(key);
      return null;
    }
    const stored = await readSnapshot(eventCode);
    if (!stored || stored.snapshot.event.status !== 'active') return null;
    const requirements = stored?.snapshot?.schemaVersion >= 4 ? stored.snapshot.view?.evidenceRequirements : null;
    if (!requirements || !Array.isArray(requirements.items)) return null;
    let items=requirements.items;
    if(requirements.scope==='per_occurrence_override'){
      if(stored.snapshot.schemaVersion!==5||!Array.isArray(requirements.occurrences)||typeof gameId!=='string')return null;
      const occurrence=requirements.occurrences.find(item=>item.gameId===gameId);if(!occurrence||!Array.isArray(occurrence.items))return null;items=occurrence.items;
    }else if(requirements.scope!=='tournament_wide'||gameId!==null)return null;
    const selected = items.find((item) => item.id === screenshotKind);
    if (!selected || !['required', 'optional'].includes(selected.status)) return null;
    return Object.freeze({ eventCode, participantId: record.participantId, sessionExpiresAt: record.expiresAt, screenshotKind, evidenceStatus: selected.status, gameId });
  }
  async function authorizeParticipantSession({ eventCode, token }) {
    if (typeof token !== 'string' || token.length < 32) return null;
    const key = tokenHash(token);
    const record = viewerSessions.get(key);
    if (!record || record.expiresAt <= clock()) { if (record) viewerSessions.delete(key); return null; }
    if (record.eventCode !== eventCode) return null;
    const stored = await readSnapshot(eventCode);
    return stored ? Object.freeze({ eventCode, participantId: record.participantId, sessionExpiresAt: record.expiresAt, eventStatus: stored.snapshot.event.status }) : null;
  }
  async function authorizeParticipantOperation({ eventCode, token, operationId }) {
    const access = await authorizeParticipantSession({ eventCode, token });
    if (!access || access.eventStatus !== 'active' ||
        !['send-tournament-chat', 'submit-support-request', 'correct-own-submission-field', 'submit-manual-reward-values', 'get-my-submission-status'].includes(operationId)) return null;
    return Object.freeze({ eventCode: access.eventCode, participantId: access.participantId, sessionExpiresAt: access.sessionExpiresAt });
  }
  function revokeViewerToken(token) { return typeof token === 'string' && viewerSessions.delete(tokenHash(token)); }
  function cleanupExpired() {
    const now = clock();
    for (const [key, value] of issuedCodes) if (value.expiresAt <= now) issuedCodes.delete(key);
    for (const [key, value] of viewerSessions) if (value.expiresAt <= now) viewerSessions.delete(key);
  }
  async function purgeExpiredSnapshots() {
    await fs.mkdir(root,{recursive:true,mode:0o700});
    const files=await fs.readdir(root,{withFileTypes:true});
    let retired=0;
    for(const file of files) {
      if(!file.isFile()||!/^([A-Z0-9][A-Z0-9_-]{0,39})\.json$/.test(file.name))continue;
      const eventCode=file.name.slice(0,-5);
      try {
        retired+=await serialize(eventCode,async destination=>{
          const stored=await readRecord(eventCode);
          if(!stored?.snapshot||stored.expiresAt>clock())return 0;
          await writeRecord(destination,{snapshot:null,sourceVersion:stored.sourceVersion,sha256:stored.sha256,expiresAt:stored.expiresAt});
          return 1;
        });
      } catch { /* Retain locked, corrupt or unrecognized records for operator review. */ }
    }
    return retired;
  }
  return Object.freeze({ publishSnapshot, issueViewerCode, exchangeViewerCode, readForViewer, authorizeReplaySubmission, authorizeScreenshotSubmission, authorizeParticipantSession, authorizeParticipantOperation, revokeViewerToken, cleanupExpired, purgeExpiredSnapshots, readSnapshot });
}
