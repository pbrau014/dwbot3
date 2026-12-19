import { createHash, randomBytes as cryptoRandomBytes } from 'node:crypto';
import { encodeReplaySubmissionPackage } from '../domain/replay-submission-package.js';
import { publicSnapshotSha256, validatePublicTournamentSnapshot, publicSnapshotLimits } from '../feed/public-feed-contract.js';

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const RECIPIENT_ROLES = new Set(['participant', 'captain']);
const INVITE_TTL_MS = 10 * 60 * 1000;
const MAX_MAP_ITEMS = 10_000;

function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function bearerToken(value) {
  const match = /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(String(value || ''));
  return match?.[1] || null;
}
function result(status, body, extra = {}) { return Object.freeze({ status, body: Object.freeze(body), ...extra }); }

export function createParticipantReadOnlyGateway({ eventsRepository, participantAccounts, enrollReader, projection, auditRepository, signer = null, readDiscordHistory = null, acceptReplaySubmission = null, acceptScreenshot = null, canFallback = () => false, readerMessages = null, readerMetrics = null, readerReports = null, submissionHistory = null, readReaderReceipt = null, replayEnabled = () => true, getRouteStatus = () => ({ state: 'pending', routeState: 'pending' }), routeReadiness = null, sessionStore = null, clock = () => Date.now(), randomBytes = cryptoRandomBytes, sessionTtlMs = 4 * 60 * 60 * 1000 } = {}) {
  const replayAvailable = () => typeof acceptReplaySubmission === 'function' && replayEnabled() === true;
  if (typeof eventsRepository?.getEventDetails !== 'function') throw new Error('The local event repository is required.');
  if (typeof projection?.buildPreview !== 'function') throw new Error('The public tournament projection service is required.');
  if (typeof auditRepository?.append !== 'function') throw new Error('The administrator audit repository is required.');
  if (signer !== null && typeof signer.sign !== 'function') throw new Error('The participant snapshot signer is invalid.');
  if (typeof getRouteStatus !== 'function' || typeof clock !== 'function' || typeof randomBytes !== 'function' || !Number.isSafeInteger(sessionTtlMs) || sessionTtlMs < 60_000 || sessionTtlMs > 24 * 60 * 60 * 1000) {
    throw new Error('Gateway clock, randomness, or session lifetime is invalid.');
  }

  const invitations = new Map();
  const invitationByParticipant = new Map();
  const recentIssues = new Map();
  const sessions = sessionStore ?? new Map();
  const failedExchanges = new Map();
  const gatewayInstanceId = randomBytes(24).toString('base64url');

  function eligibleParticipant(eventId, eventCode, participantId, access='active') {
    const details = eventsRepository.getEventDetails({ eventId });
    if (!details || details.event?.eventCode !== eventCode || (details.event.status !== 'active' && !(access==='history' && details.event.status==='closed'))) return null;
    const participant = details.participants.find((item) => item.participantId === participantId && RECIPIENT_ROLES.has(item.eventRole) && (item.withdrawnFromRound == null || access==='replay'));
    return participant ? { details, participant } : null;
  }

  function cleanExpired() {
    const now = clock();
    for (const [key, item] of invitations) if (item.expiresAt <= now) invitations.delete(key);
    for (const [key, item] of invitationByParticipant) if (!invitations.has(item.digest)) invitationByParticipant.delete(key);
    if (sessionStore) sessions.prune(now);
    else for (const [key, item] of sessions) if (item.expiresAt <= now) sessions.delete(key);
    for (const [key, item] of failedExchanges) if (item.resetAt <= now) failedExchanges.delete(key);
    for (const [key, times] of recentIssues) {
      const recent = times.filter((time) => time > now - 15 * 60 * 1000);
      if (recent.length) recentIssues.set(key, recent); else recentIssues.delete(key);
    }
  }

  async function issueInvite({ actor, eventId, participantId } = {}) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim()) throw new Error('Gateway invitations require an administrator.');
    let routeStatus;
    try { routeStatus = await getRouteStatus(); } catch { routeStatus = null; }
    if (routeStatus?.state !== 'ready' || routeStatus?.routeState !== 'ready') throw Object.assign(new Error('The participant gateway route is not ready.'), { code: 'participant_gateway_route_not_ready' });
    if (!ID.test(eventId || '') || !ID.test(participantId || '')) throw new Error('Event or participant identity is invalid.');
    const details = eventsRepository.getEventDetails({ eventId });
    if (!details || !['active','closed'].includes(details.event?.status) || !EVENT_CODE.test(details.event.eventCode || '')) throw new Error('Gateway invitations require an active or closed event.');
    const participant = details.participants.find((item) => item.participantId === participantId && RECIPIENT_ROLES.has(item.eventRole) && item.withdrawnFromRound == null);
    if (!participant) throw new Error('An active event participant was not found.');
    cleanExpired();
    if (invitations.size >= MAX_MAP_ITEMS) throw new Error('Gateway invitations are temporarily full.');
    const participantKey = eventId + ':' + participantId;
    const priorIssues = recentIssues.get(participantKey) || [];
    if (priorIssues.length >= 3) throw new Error('A gateway invitation was issued too many times for this participant.');
    const code = randomBytes(32).toString('base64url');
    const expiresAt = clock() + INVITE_TTL_MS;
    const createdAt = new Date(clock()).toISOString();
    await auditRepository.append({ actor, action: 'participant.gateway_invite.issue', targetType: 'event_roster', targetId: participantId,
      occurredAt: createdAt, after: { eventId, eventCode: details.event.eventCode, expiresAt, delivery: 'owner_admin_interface' } });
    const digest = hash(code);
    const old = invitationByParticipant.get(participantKey);
    if (old) invitations.delete(old.digest);
    invitations.set(digest, { eventId, eventCode: details.event.eventCode, participantId, expiresAt });
    invitationByParticipant.set(participantKey, { digest });
    recentIssues.set(participantKey, [...priorIssues, clock()]);
    return Object.freeze({ eventCode: details.event.eventCode, participantName: participant.displayName, code, expiresAt });
  }

  function exchangeViewerCode({ eventCode, code, browser=false, clientKey = 'unknown' } = {}) {
    cleanExpired();
    const key = String(clientKey).slice(0, 120);
    const now = clock();
    const throttle = failedExchanges.get(key);
    if (throttle && throttle.resetAt > now && throttle.count >= 12) throw Object.assign(new Error('Viewer code exchange is rate limited.'), { status: 429 });
    const normalizedCode = typeof code === 'string' && /^[A-Za-z0-9_-]{40,64}$/.test(code) ? code : '';
    const digest = hash(normalizedCode);
    const invitation = invitations.get(digest);
    if (!invitation || invitation.eventCode !== eventCode || invitation.expiresAt <= now) {
      const prior = throttle && throttle.resetAt > now ? throttle : { count: 0, resetAt: now + 15 * 60 * 1000 };
      if (failedExchanges.size < MAX_MAP_ITEMS || failedExchanges.has(key)) failedExchanges.set(key, { count: prior.count + 1, resetAt: prior.resetAt });
      throw Object.assign(new Error('Viewer code is invalid or expired.'), { status: 403 });
    }
    invitations.delete(digest);
    const recipient=eligibleParticipant(invitation.eventId, invitation.eventCode, invitation.participantId,'history');
    if (!recipient) throw Object.assign(new Error('Viewer code is invalid or expired.'), { status: 403 });
    cleanExpired();
    if (sessions.size >= MAX_MAP_ITEMS) throw Object.assign(new Error('Viewer sessions are temporarily full.'), { status: 503 });
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now + sessionTtlMs;
    sessions.set(hash(token), { eventId: invitation.eventId, eventCode: invitation.eventCode, participantId: invitation.participantId, expiresAt });
    failedExchanges.delete(key);
    const uploads=recipient.details.event.status==='active' && replayAvailable();
    return Object.freeze({ eventCode: invitation.eventCode, token, expiresAt,
      ...(browser && readerMessages ? {messagesAvailable:true} : {}),
      ...(browser && uploads && canFallback(invitation.eventId,invitation.participantId) ? {discordReplayFallback:true} : {}),
      ...(uploads ? { replayUploadAvailable: true } : {}),
    });
  }

  function requireActiveSession(eventCode, authorization, access='active') {
    cleanExpired();
    const token = bearerToken(authorization);
    const session = token ? sessions.get(hash(token)) : null;
    if (!session) throw Object.assign(new Error('Viewer session is not authorized.'), { status: 401 });
    if (session.expiresAt <= clock()) { sessions.delete(hash(token)); throw Object.assign(new Error('Viewer session expired.'), { status: 401 }); }
    if (session.eventCode !== eventCode || !eligibleParticipant(session.eventId, session.eventCode, session.participantId,access)) throw Object.assign(new Error('Viewer session is not authorized.'), { status: 403 });
    return session;
  }

  function readSnapshot({ eventCode, authorization, transferRequested = false, baseSequence = null } = {}) {
    const session = requireActiveSession(eventCode, authorization,'history');
    const snapshot = projection.buildPreview({ eventId: session.eventId });
    validatePublicTournamentSnapshot(snapshot, { expectedEventCode: session.eventCode });
    const bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
    if (bytes > publicSnapshotLimits().maxBytes) throw Object.assign(new Error('Public snapshot exceeds its size limit.'), { status: 503 });
    const publicResult = { eventCode: session.eventCode, snapshot, sha256: publicSnapshotSha256(snapshot), dataAsOf: snapshot.dataAsOf,
      ...(typeof acceptReplaySubmission === 'function' ? { replayUploadAvailable: replayAvailable() && Boolean(eligibleParticipant(session.eventId,eventCode,session.participantId)) } : {}),
    };
    if (!signer) return Object.freeze(publicResult);
    return Promise.resolve(signer.sign(snapshot, { baseSequence })).then((signedSnapshot) => {
      requireActiveSession(eventCode,authorization,'history');
      readerMessages?.published(session.eventId,snapshot,true);
      if (!transferRequested) return Object.freeze({ ...publicResult, signedSnapshot });
      const { snapshot: ignored, ...metadata } = publicResult;
      if (signedSnapshot.schemaVersion === 2 && signedSnapshot.updateSequence === baseSequence) {
        return Object.freeze({ ...metadata, unchangedSignature: signedSnapshot.signature });
      }
      return Object.freeze({ ...metadata, signedTransfer: signedSnapshot });
    })
      .catch(() => { throw Object.assign(new Error('The signed tournament update is temporarily unavailable.'), { status: 503 }); });
  }

  function readSnapshotForEnrolledParticipant({ eventId, participantId } = {}) {
    if (!ID.test(eventId || '') || !ID.test(participantId || '')) {
      throw Object.assign(new Error('The enrolled participant is not authorized.'), { status: 403 });
    }
    const details = eventsRepository.getEventDetails({ eventId });
    const eventCode = details?.event?.eventCode;
    const participant = Array.isArray(details?.participants)
      ? details.participants.find((item) => item.participantId === participantId && RECIPIENT_ROLES.has(item.eventRole) && item.withdrawnFromRound == null)
      : null;
    if (!['active','closed'].includes(details?.event?.status) || !EVENT_CODE.test(eventCode || '') || !participant) {
      throw Object.assign(new Error('The enrolled participant is not authorized.'), { status: 403 });
    }
    if (!signer) throw Object.assign(new Error('Signed snapshots are unavailable.'), { status: 503 });

    const snapshot = projection.buildPreview({ eventId });
    validatePublicTournamentSnapshot(snapshot, { expectedEventCode: eventCode });
    if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > publicSnapshotLimits().maxBytes) {
      throw Object.assign(new Error('Public snapshot exceeds its size limit.'), { status: 503 });
    }
    const publicResult = Object.freeze({
      eventCode,
      snapshot,
      sha256: publicSnapshotSha256(snapshot),
      dataAsOf: snapshot.dataAsOf,
    });
    return Promise.resolve(signer.sign(snapshot))
      .then((signedSnapshot) => {
        if (!signedSnapshot || typeof signedSnapshot !== 'object' || Array.isArray(signedSnapshot)) {
          throw new Error('Signed snapshot is invalid.');
        }
        return Object.freeze({ ...publicResult, signedSnapshot });
      })
      .catch(() => { throw Object.assign(new Error('The signed tournament update is temporarily unavailable.'), { status: 503 }); });
  }

  function revokeViewerSession({ authorization } = {}) {
    const token = bearerToken(authorization);
    if (!token) throw Object.assign(new Error('Viewer session is not authorized.'), { status: 401 });
    sessions.delete(hash(token));
    return Object.freeze({ revoked: true });
  }

  async function dispatch({ method, pathname, headers = {}, body = null, readScreenshot, readReplayPackage, clientKey } = {}) {
    if (method === 'GET' && pathname === '/healthz') return result(200, { service: 'dwbot-participant-read-only-gateway', state: 'ready', gatewayInstanceId });
    const externalCheckMatch = method === 'GET' ? /^\/external-check\/([A-Za-z0-9_-]{40,64})$/.exec(pathname || '') : null;
    if (externalCheckMatch) {
      const recorded = routeReadiness?.recordExternalCheck?.(externalCheckMatch[1]) === true;
      return recorded
        ? result(200, { service: 'dwbot-participant-read-only-gateway', result: 'external_check_reached', next: 'Return to the organizer to confirm this was opened from a separate network.' })
        : result(404, { error: 'external_check_link_invalid_expired_or_used' });
    }
    try {
      const shot = method === 'POST' && /^\/v1\/events\/([A-Z0-9_-]{1,40})\/screenshot-evidence$/.exec(pathname);
      if (shot && acceptScreenshot) {
        const current = requireActiveSession(shot[1],headers.authorization);
        const gameId = headers['x-dwbot-occurrence-id'] || null;
        const screenshotKind = headers['x-dwbot-screenshot-kind'];
        const media = headers['content-type'];
        const uploadId = headers['x-dwbot-idempotency-key'];
        const policy = projection.buildPreview({eventId:current.eventId}).view?.evidenceRequirements;
        const items = policy?.scope === 'per_occurrence_override' ? policy.occurrences?.find(g => g.gameId === gameId)?.items : !gameId && policy?.items;
        if (!['image/png','image/jpeg'].includes(media) || headers['x-dwbot-private-evidence-ack'] !== 'true' ||
            !['personal_score','team_score','detailed_report','credits_xp'].includes(screenshotKind) ||
            !Array.isArray(items) || !items.some(item => item.id === screenshotKind && item.status === 'required'))
          return result(403,{error:'required_screenshot_only'});
        const bytes = await readScreenshot();
        requireActiveSession(shot[1],headers.authorization);
        const receipt = await acceptScreenshot({participantId:current.participantId,eventCode:current.eventCode,gameId,
          uploadId,screenshotKind,bytes,filename:media==='image/png'?'result.png':'result.jpg',declaredMediaType:media,
          relatedSubmissionId:headers['x-dwbot-related-submission-id'] || null,privacyAcknowledged:true,requiredOnly:true});
        return result(202,{status:receipt.status,uploadId,sha256:receipt.sha256 || receipt.requestSha256});
      }
      if (method === 'POST' && pathname === '/v1/registration-requests') return register(body);
      if (method === 'POST' && pathname === '/v1/my-submissions' && submissionHistory) {
        if (!body || !['eventCode','before,eventCode'].includes(Object.keys(body).sort().join(',')) ||
            ('before' in Object(body) && (typeof body.before!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(body.before))) ||
            typeof body.eventCode !== 'string' || !EVENT_CODE.test(body.eventCode)) return result(400,{error:'invalid_request'});
        const {eventId,eventCode,participantId} = requireActiveSession(body.eventCode,headers.authorization,'history');
        const scope = {eventId,eventCode,participantId};
        const items = [];
        const ids=submissionHistory.listParticipantSubmissionIds({...scope,limit:10,...(body.before?{before:body.before}:{})});
        for (const submissionId of ids) {
          const own = submissionHistory.getParticipantStatus({...scope,submissionId});
          if (!own) continue;
          items.push({submissionId,receivedAt:own.receivedAt,submissionStatus:own.submissionStatus,
            scoreStatus:own.score.status,totalMicrounits:own.score.status === 'current' ? own.score.totalMicrounits : null});
        }
        const before=ids.length===10 && submissionHistory.listParticipantSubmissionIds({...scope,limit:1,before:ids[9]}).length ? ids[9] : null;
        return result(200,{items,...(before?{before}:{})});
      }
      if (method === 'POST' && pathname === '/v1/receipt-status' && readReaderReceipt && replayAvailable()) {
        const exact = Object.hasOwn(body || {},'requestSha256');
        if (!body || Object.keys(body).sort().join(',') !== (exact ? 'eventCode,requestSha256,submissionId' : 'eventCode,submissionId') ||
            (exact && (typeof body.requestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(body.requestSha256))) ||
            typeof body.eventCode !== 'string' || !EVENT_CODE.test(body.eventCode) ||
            typeof body.submissionId !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(body.submissionId))
          return result(400,{error:'invalid_request'});
        const {eventId,eventCode,participantId} = requireActiveSession(body.eventCode,headers.authorization,'history');
        const receipt = readReaderReceipt({eventId,eventCode,participantId,submissionId:body.submissionId,
          ...(exact ? {requestSha256:body.requestSha256} : {})});
        return receipt ? result(200,{submissionId:body.submissionId,...receipt}) : result(404,{error:'receipt_unavailable'});
      }
      if (method==='POST' && pathname==='/v1/match-reports' && readerReports && replayAvailable()) {
        if (typeof body?.eventCode!=='string' || !EVENT_CODE.test(body.eventCode)) return result(400,{error:'invalid_request'});
        const access=body.confirmed===true?'active':'history';
        const active=()=>requireActiveSession(body.eventCode,headers.authorization,access);
        const current=active();
        const output=await readerReports(current,body,()=>{
          const check=active();
          return replayAvailable() && check.eventId===current.eventId && check.participantId===current.participantId;
        });
        active();
        return result(200,output);
      }
      if(method==='POST' && pathname==='/v1/messages' && readerMessages){
        if(!body||typeof body.eventCode!=='string')return result(400,{error:'invalid_request'});
        const allowClosed=body.kind==='appeal'||['eventCode','before,eventCode'].includes(Object.keys(body).sort().join(','));
        const current=requireActiveSession(body.eventCode,headers.authorization,allowClosed?'history':'active');
        const output=await readerMessages.participant(current,body);
        requireActiveSession(body.eventCode,headers.authorization,allowClosed?'history':'active');
        return result(200,output);
      }
      if (method === 'POST' && ['/v1/manual-metrics','/v1/corrections'].includes(pathname) && readerMetrics && replayAvailable()) {
        const correcting = pathname === '/v1/corrections';
        const writing = correcting || Object.hasOwn(body || {},'values');
        const expected = correcting ? 'confirmed,correctedValue,eventCode,fieldName,retryKey,submissionId' :
          writing ? 'confirmed,eventCode,retryKey,submissionId,values' : 'eventCode,retryKey,submissionId';
        if (!body || Object.keys(body).sort().join(',') !== expected ||
            (correcting && (!['credits','freeXp','xp','damage','kills'].includes(body.fieldName) ||
              !Number.isSafeInteger(body.correctedValue) || body.correctedValue < 0)) ||
            (writing && body.confirmed !== true) || typeof body.eventCode !== 'string' || !EVENT_CODE.test(body.eventCode) ||
            typeof body.retryKey !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(body.retryKey) ||
            typeof body.submissionId !== 'string' || !ID.test(body.submissionId)) return result(400,{error:'invalid_request'});
        const current = requireActiveSession(body.eventCode,headers.authorization);
        const receipt = await readerMetrics({eventCode:current.eventCode,participantId:current.participantId,
          submissionId:body.submissionId,retryKey:body.retryKey,values:body.values,
          correction:correcting ? {fieldName:body.fieldName,correctedValue:body.correctedValue} : undefined});
        requireActiveSession(body.eventCode,headers.authorization);
        return receipt ? result(writing ? 202 : 200,receipt) : result(403,{error:'not_authorized'});
      }
      if (method === 'POST' && pathname === '/v1/measurements') {
        if (!body || Object.keys(body).sort().join(',') !== 'arenaId,eventCode,gameId,metric,submissionId,value' ||
            typeof body.eventCode !== 'string' || !EVENT_CODE.test(body.eventCode) ||
            typeof body.gameId !== 'string' || !ID.test(body.gameId) ||
            typeof body.submissionId !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(body.submissionId) ||
            !['damage','kills'].includes(body.metric) || typeof body.arenaId !== 'string' ||
            !/^[0-9]{1,40}$/.test(body.arenaId) || !Number.isSafeInteger(body.value) || body.value < 0)
          return result(400,{error:'invalid_measurement'});
        const {eventCode,gameId,submissionId,metric,value,arenaId} = body;
        let bytes;
        try { bytes = encodeReplaySubmissionPackage({gameId,arenaId,scoreMetrics:{[metric]:value}}); }
        catch { return result(400,{error:'invalid_measurement'}); }
        return dispatch({method,pathname:'/v1/events/'+eventCode+'/replay-submissions',
          headers:{authorization:headers.authorization,'x-dwbot-idempotency-key':submissionId,'x-dwbot-occurrence-id':gameId},
          readReplayPackage:async () => bytes});
      }
      const replayMatch = method === 'POST' && /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/replay-submissions$/.exec(pathname || '');
      // Existing active-event sessions need the admission service's durable
      // denial or earlier receipt even after a participant withdraws.
      if (replayMatch) {
        if (!replayAvailable()) return result(404, { error: 'not_found' });
        const session = requireActiveSession(replayMatch[1], headers.authorization,'replay');
        const submissionId = headers['x-dwbot-idempotency-key'];
        if (typeof submissionId !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(submissionId)) return result(400, { error: 'invalid_submission_id' });
        return await acceptReplaySubmission({
          eventId: session.eventId, eventCode: session.eventCode, participantId: session.participantId,
          submissionId, gameId: headers['x-dwbot-occurrence-id'] || null,
          readReplayPackage: async (maxBytes) => {
            const bytes = await readReplayPackage(maxBytes);
            requireActiveSession(replayMatch[1], headers.authorization,'replay');
            return bytes;
          },
        });
      }
      if (method === 'POST' && pathname === '/v1/viewer-sessions') {
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join(',') !== 'code,eventCode' || !EVENT_CODE.test(body.eventCode || '')) return result(400, { error: 'invalid_viewer_code' });
        const session = exchangeViewerCode({ ...body, browser:headers['x-dwbot-reader']==='1',clientKey });
        return result(201, session);
      }
      if (method === 'GET') {
        const history = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/reader-history$/.exec(pathname || '');
        if (history) {
          const session = requireActiveSession(history[1], headers.authorization,'history');
          if (!readDiscordHistory) return result(503, { error: 'reader_history_unavailable' });
          let archive;
          try { archive = await readDiscordHistory(session.eventId, session.eventCode); }
          catch { return result(503, { error: 'reader_history_unavailable' }); }
          requireActiveSession(history[1], headers.authorization,'history');
          return result(200, archive);
        }
        const match = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/snapshot$/.exec(pathname || '');
        if (match) {
          const transferRequested = headers['x-dwbot-snapshot-transfer'] === '1';
          const rawBase = headers['x-dwbot-base-sequence'];
          const baseSequence = transferRequested && rawBase !== undefined ? Number(rawBase) : null;
          if (baseSequence !== null && (!Number.isSafeInteger(baseSequence) || baseSequence < 1)) return result(400, { error: 'invalid_request' });
          return result(200, await readSnapshot({ eventCode: match[1], authorization: headers.authorization, transferRequested, baseSequence }));
        }
      }
      if (method === 'DELETE' && pathname === '/v1/viewer-sessions') return result(200, revokeViewerSession({ authorization: headers.authorization }));
      return result(404, { error: 'not_found' }, { allow: 'GET, POST, DELETE' });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 400;
      const errorCode = status === 429 ? 'rate_limited' : status === 401 ? 'viewer_session_required' : status === 403 ? 'viewer_code_invalid_or_expired' : status === 503 ? 'snapshot_signing_unavailable' : 'invalid_request';
      return result(status, { error: errorCode });
    }
  }

  // Pending requests confer no rights. The organizer sends the invite privately.
  const requests = sessionStore?.requests;
  const registrations = requests?.load(clock()) ?? new Map();
  function removeRequest(id) {
    requests?.delete(id);
    registrations.delete(id);
  }
  function pruneRequests() {
    for (const [id, entry] of registrations) if (!entry.busy && entry.expiresAt <= clock()) removeRequest(id);
  }
  function register(body) {
    if (!body || Object.keys(body).sort().join(',') !== 'eventCode,name,realm' ||
        typeof body.eventCode !== 'string' || !EVENT_CODE.test(body.eventCode) ||
        typeof body.name !== 'string' || !/^[a-zA-Z0-9_]{1,40}$/.test(body.name) ||
        !['NA','EU','ASIA'].includes(body.realm)) return result(400, { error: 'invalid_registration' });
    pruneRequests();
    if (registrations.size >= 100) return result(429, {error:'registration_queue_full'});
    const event = eventsRepository.findActiveEventByCode({eventCode: body.eventCode});
    if (event && ![...registrations.values()].some(item => item.eventId === event.eventId &&
        item.name.toLowerCase() === body.name.toLowerCase() && item.realm === body.realm)) {
      const id = randomBytes(18).toString('hex');
      const entry = {id, eventId:event.eventId, eventCode:event.eventCode, name:body.name,
        realm:body.realm, expiresAt:clock() + 30 * 60_000};
      requests?.add(entry);
      registrations.set(id, entry);
    }
    return result(202, {status:'received'});
  }
  function listRegistrations(actor) {
    if (actor?.role !== 'administrator') throw new Error('Administrator required');
    pruneRequests();
    return [...registrations.values()].map(entry => {
      const details = eventsRepository.getEventDetails({eventId:entry.eventId});
      const candidates = details?.event?.status === 'active' && details.event.eventCode === entry.eventCode
        ? details.participants.filter(p => RECIPIENT_ROLES.has(p.eventRole) && p.withdrawnFromRound == null)
          .map(({participantId,displayName}) => ({participantId,displayName,match:
            displayName.toLowerCase() === entry.name.toLowerCase() &&
            Boolean(participantAccounts?.getActive({participantId,realm:entry.realm}))})) : [];
      return {...entry,candidates};
    });
  }
  async function decideRegistration(actor, {id,participantId}) {
    const request = listRegistrations(actor).find(item => item.id === id);
    const entry = registrations.get(id);
    if (!request || entry.busy) throw new Error('Request unavailable');
    if (participantId === null) { removeRequest(id); return {status:'declined'}; }
    const current = eventsRepository.findActiveEventByCode({eventCode:entry.eventCode});
    if (current?.eventId !== entry.eventId) throw new Error('Request unavailable');
    const create = participantId === '@new' && typeof enrollReader === 'function';
    if (!create && !request.candidates.some(item => item.participantId === participantId)) throw new Error('Invalid participant');
    entry.busy = true;
    try {
      if (create) {
        const status = await getRouteStatus();
        if (status?.state !== 'ready' || status.routeState !== 'ready' || entry.expiresAt <= clock()) throw Error('Route unavailable');
        participantId = await enrollReader({actor,eventId:entry.eventId,name:entry.name,
          participantId:randomBytes(16).toString('hex'),joinedAt:new Date(clock()).toISOString()});
      }
      const invite = await issueInvite({actor,eventId:entry.eventId,participantId});
      removeRequest(id);
      return invite;
    } finally { entry.busy = false; }
  }

  function getStatus() { return Object.freeze({ state: 'ready', routeState: 'pending', gatewayInstanceId, binding: '127.0.0.1', invitationCount: invitations.size, activeSessionCount: sessions.size }); }
  function close() { registrations.clear(); invitations.clear(); invitationByParticipant.clear(); recentIssues.clear(); if (!sessionStore) sessions.clear(); failedExchanges.clear(); }
  return Object.freeze({
    listRegistrations, decideRegistration, issue: issueInvite, issueInvite, exchangeViewerCode, readSnapshot, readSnapshotForEnrolledParticipant,
    revokeViewerSession, dispatch, getStatus, close,
  });
}
