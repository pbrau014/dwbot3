import { createHash } from 'node:crypto';
import { validateParticipantOperationEnvelope } from '../feed/participant-operation-relay.js';
import { deriveRequiredManualRewardMetrics } from '../domain/manual-reward-requirements.js';
import { METRIC_CATALOG, METRIC_CATALOG_VERSION, createMetricCollectionPolicy } from '../scoring/metric-catalog.js';
import { getParticipantScoringSummary } from './participant-scoring-summary.js';
import { applyGatewayOutageDeadlineGrace, calculateAppealDeadline } from '../domain/appeal-window.js';
import { discordSnowflakeTimestamp } from '../discord/snowflake-time.js';

const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const ACTION_ID = /^act_[A-Fa-f0-9]{32}$/;
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const SNOWFLAKE = /^\d{17,24}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CORE_FIELDS = new Set(['result','player','map','mode','battleStart','credits','freeXp','damage','xp','kills']);
const REWARD_METRICS = Object.freeze(['credits','ship_xp','freeXp','base_xp']);
const SCREENSHOT_MANUAL_METRICS = Object.freeze(METRIC_CATALOG.filter((metric) => metric.sourceType === 'participant_manual' && metric.id !== 'base_xp'));
const CORE_FALLBACK_METRICS = Object.freeze(['damage','kills']);
const CLAIM_METRICS = Object.freeze([...REWARD_METRICS, ...CORE_FALLBACK_METRICS, ...SCREENSHOT_MANUAL_METRICS.map((metric) => metric.id)]);
const CLAIM_SCREENSHOT_KIND = Object.freeze({ damage:'detailed_report',kills:'team_score', ...Object.fromEntries(SCREENSHOT_MANUAL_METRICS.map((metric) => [metric.id,'detailed_report'])) });

function requiredCoreFieldsForEvent(opened, eventId) {
  const policy = opened.repositories.eventConfigurations?.getLatest({ eventId })?.configuration?.rulePackage?.scoreFieldPolicy;
  if (!policy || policy.schemaVersion !== 2 || !Array.isArray(policy.requiredCoreFields) || policy.requiredCoreFields.length === 0 ||
      policy.requiredCoreFields.some((field) => !CORE_FIELDS.has(field)) || new Set(policy.requiredCoreFields).size !== policy.requiredCoreFields.length) {
    throw Object.assign(new Error('The active host score-field policy is unavailable or invalid.'), { code: 'workspace_unavailable' });
  }
  return policy.requiredCoreFields;
}

function manualMetricPolicyForEvent(opened, eventId, submissionId) {
  const rulePackage = opened.repositories.eventConfigurations?.getLatest({ eventId })?.configuration?.rulePackage;
  const policy = rulePackage?.manualMetricPolicy;
  if (!policy || policy.schemaVersion !== 1 || !Array.isArray(policy.items) || policy.items.length !== 1 ||
      policy.items[0]?.id !== 'ship_xp' || !['required','optional','not_collected'].includes(policy.items[0]?.status)) {
    throw Object.assign(new Error('The active host manual-metric policy is unavailable or invalid.'), { code: 'workspace_unavailable' });
  }
  const collection = rulePackage?.metricCollectionPolicy;
  if (!collection) {
    // Historical configurations predate the full host metric catalog. Keep
    // their established reward-only behavior; new questionnaire configurations
    // are rejected at activation if this policy is absent.
    const allowedMetrics = policy.items[0].status === 'not_collected'
      ? Object.freeze(['credits','freeXp','base_xp'])
      : Object.freeze(['credits','ship_xp','freeXp','base_xp']);
    return Object.freeze({ requiredMetrics: Object.freeze(policy.items[0].status === 'required' ? ['ship_xp'] : []), allowedMetrics });
  }
  if (collection.catalogVersion !== METRIC_CATALOG_VERSION || !collection.defaults || typeof collection.defaults !== 'object') {
    throw Object.assign(new Error('The active metric collection policy is unavailable or invalid.'), { code: 'workspace_unavailable' });
  }
  let validatedCollection;
  try { validatedCollection = createMetricCollectionPolicy(collection); }
  catch { throw Object.assign(new Error('The active metric collection policy is unavailable or invalid.'), { code: 'workspace_unavailable' }); }
  let effectiveStatuses = validatedCollection.defaults;
  if (validatedCollection.scope === 'per_occurrence_override') {
    const link = opened.repositories.eventGames?.getEvidenceOccurrenceLink?.({ submissionId });
    if (link?.eventId === eventId) {
      const occurrence = opened.repositories.eventGames?.getOccurrenceEvidencePolicy?.({ gameId: link.gameId });
      const override = occurrence?.scoringNightKey
        ? validatedCollection.occurrences.find((item) => item.occurrenceId === occurrence.scoringNightKey)
        : null;
      if (override) effectiveStatuses = override.effective;
    }
  }
  const allowed = new Set(); const required = new Set();
  for (const metric of SCREENSHOT_MANUAL_METRICS) {
    const status = effectiveStatuses[metric.id];
    if (!['required','optional','not_collected'].includes(status)) throw Object.assign(new Error('The active metric collection policy is incomplete.'), { code: 'workspace_unavailable' });
    if (status !== 'not_collected') allowed.add(metric.id);
    if (status === 'required') required.add(metric.id);
  }
  for (const metric of CORE_FALLBACK_METRICS) {
    const status = effectiveStatuses[metric];
    if (!['required','optional','not_collected'].includes(status)) throw Object.assign(new Error('The active metric collection policy is incomplete.'), { code: 'workspace_unavailable' });
    if (status !== 'not_collected') allowed.add(metric);
    if (status === 'required') required.add(metric);
  }
  for (const metric of ['credits','freeXp','base_xp']) {
    const catalogId = metric === 'freeXp' ? 'free_xp' : metric;
    const status = effectiveStatuses[catalogId];
    if (!['required','optional','not_collected'].includes(status)) throw Object.assign(new Error('The active metric collection policy is incomplete.'), { code: 'workspace_unavailable' });
    if (status !== 'not_collected') allowed.add(metric);
    if (status === 'required') required.add(metric);
  }
  if (policy.items[0].status !== 'not_collected') allowed.add('ship_xp');
  if (policy.items[0].status === 'required') required.add('ship_xp');
  return Object.freeze({ requiredMetrics: Object.freeze([...required]), allowedMetrics: Object.freeze([...allowed]) });
}

function requiredManualMetricsForSubmission(opened, eventId, participantId, submissionId, fields) {
  const required = deriveRequiredManualRewardMetrics({ requiredCoreFields: requiredCoreFieldsForEvent(opened, eventId), fields });
  const policy = manualMetricPolicyForEvent(opened, eventId, submissionId);
  const claims = [
    ...(opened.repositories.participantManualRewardClaims?.listForSubmission({ eventId, participantId, submissionId }) || []),
    ...(opened.repositories.participantManualMetricClaims?.listForSubmission({ eventId, participantId, submissionId }) || []),
  ];
  // Once a participant has supplied a value, only a rejection calls for a replacement.
  const submittedClaims = new Set(claims.filter((claim) => claim.reviewState === null ||
    claim.reviewState === 'pending_review' || claim.reviewState === 'accepted_for_score').map((claim) => claim.metricCode));
  // The browser and installed Reader may have already supplied the required
  // fields. Never borrow a report from another participant, game or event.
  const confirmed = opened.db?.prepare?.(`SELECT r.measurements_json FROM reader_match_reports r
    JOIN submissions s USING(submission_id,event_id,participant_id)
    JOIN submission_game_assignments a USING(submission_id,game_id)
    WHERE r.event_id=? AND r.participant_id=? AND r.submission_id=? AND s.status='completed'`)
    .get(eventId, participantId, submissionId);
  if (confirmed) {
    for (const item of JSON.parse(confirmed.measurements_json)) {
      if (Number.isSafeInteger(item?.value) && item.value >= 0) submittedClaims.add(item.id);
    }
  }
  const acceptedSupplementalClaims = new Set(claims.filter((claim) => claim.reviewState === 'accepted_supplemental').map((claim) => claim.metricCode));
  const requiredSet = new Set(required.filter((metric) => !submittedClaims.has(metric)));
  const currentFields = new Map(fields.map((field) => [field?.fieldName, field]));
  for (const metric of policy.requiredMetrics) {
    if (submittedClaims.has(metric) || acceptedSupplementalClaims.has(metric)) continue;
    if (CORE_FALLBACK_METRICS.includes(metric)) {
      const field = currentFields.get(metric);
      if (field && ['populated','human_reviewed'].includes(field.reviewState) && field.value !== null && field.value !== undefined) continue;
    }
    requiredSet.add(metric);
  }
  return Object.freeze({ required: Object.freeze(CLAIM_METRICS.filter((metric) => requiredSet.has(metric))),
    allowed: Object.freeze(CLAIM_METRICS.filter((metric) => policy.allowedMetrics.includes(metric) || requiredSet.has(metric))) });
}

function screenshotRequiredForSubmission(opened, eventId, submissionId, screenshotKind) {
  const configuration = opened.repositories.eventConfigurations?.getLatest({ eventId })?.configuration?.rulePackage;
  const policy = configuration?.evidenceCollectionPolicy;
  if (!policy || !['tournament_wide','per_occurrence_override'].includes(policy.scope) || !Array.isArray(policy.items)) return false;
  let items = policy.items;
  if (policy.scope === 'per_occurrence_override') {
    const link = opened.repositories.eventGames?.getEvidenceOccurrenceLink?.({ submissionId });
    const occurrence = link?.eventId === eventId
      ? opened.repositories.eventGames?.getOccurrenceEvidencePolicy?.({ gameId: link.gameId }) : null;
    if (occurrence?.items) items = occurrence.items;
  }
  return items.find((item) => item?.id === screenshotKind)?.status === 'required';
}

function manualMetricDefinitionsFor(ids) {
  const rewardDefinitions = {
    credits: { id:'credits',label:'Credits',unit:'credits',valueShape:'integer' },
    ship_xp: { id:'ship_xp',label:'Ship XP',unit:'ship_xp',valueShape:'integer' },
    freeXp: { id:'freeXp',label:'Free XP',unit:'free_xp',valueShape:'integer' },
  };
  const fallbackDefinitions = {
    damage: { id:'damage',label:'Damage caused to ships (manual fallback)',unit:'damage',valueShape:'integer' },
    kills: { id:'kills',label:'Warships destroyed / kills (manual fallback)',unit:'kills',valueShape:'integer' },
  };
  const catalog = new Map(METRIC_CATALOG.filter((metric) => metric.sourceType === 'participant_manual')
    .map((metric) => [metric.id,{ id:metric.id,label:metric.label,unit:metric.unit,valueShape:metric.valueShape }]));
  const all = new Map([...Object.entries(rewardDefinitions), ...Object.entries(fallbackDefinitions), ...catalog.entries()]);
  return Object.freeze(ids.map((id) => all.get(id)).filter(Boolean).map((item) => Object.freeze(item)));
}

function escapeDiscordDisplay(value) {
  return value.replace(/[\\_*~|>]/g, (character) => '\\' + character).replace(/@/g, '@\u200b');
}
function formatGraceDuration(milliseconds) {
  let minutes=Math.ceil(milliseconds/60000);
  const days=Math.floor(minutes/1440); minutes%=1440;
  const hours=Math.floor(minutes/60); minutes%=60;
  return [days&&`${days} day${days===1?'':'s'}`,hours&&`${hours} hour${hours===1?'':'s'}`,minutes&&`${minutes} minute${minutes===1?'':'s'}`]
    .filter(Boolean).join(' ');
}
function requestHash(envelope) {
  return createHash('sha256').update(JSON.stringify({ operationId: envelope.operationId, schemaVersion: envelope.schemaVersion, payload: envelope.payload }), 'utf8').digest('hex');
}
function discordIdempotencyKey(request) {
  return createHash('sha256').update(JSON.stringify({ eventCode: request.eventCode, participantId: request.participantId,
    operationId: request.operationId, idempotencyKey: request.idempotencyKey }), 'utf8').digest('hex');
}
function normalizedRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== ['attempt','createdAt','eventCode','expiresAt','idempotencyKey','operationId','participantId','payload','requestId','schemaVersion'].sort().join(',')) {
    throw new Error('Participant operation envelope is invalid.');
  }
  if (typeof value.requestId !== 'string' || !ACTION_ID.test(value.requestId) || typeof value.eventCode !== 'string' || !EVENT_CODE.test(value.eventCode) ||
      typeof value.participantId !== 'string' || !ID.test(value.participantId) || typeof value.createdAt !== 'number' || !Number.isSafeInteger(value.createdAt) ||
      typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt) || !Number.isSafeInteger(value.attempt) || value.attempt < 1 || value.attempt > 100) {
    throw new Error('Participant operation envelope is invalid.');
  }
  const envelope = validateParticipantOperationEnvelope({ operationId: value.operationId, schemaVersion: value.schemaVersion,
    idempotencyKey: value.idempotencyKey, payload: value.payload });
  return Object.freeze({ ...value, ...envelope });
}

export function createParticipantDiscordOperationsService(options) {
  return createOperations(options, false);
}

// The Reader can look up requirements, submit typed claims and correct its own numeric fields.
// Derive every identifier except the submission and retry key on the host.
export function createReaderAppeal(opened){
  const service=createOperations({opened},true);
  return async ({eventCode,participantId,reference,message,retryKey})=>{
    const digest=createHash('sha256').update(JSON.stringify([eventCode,participantId,retryKey])).digest('hex');
    const createdAt=Date.now();
    const response=await service.dispatch({operationId:'submit-support-request',eventCode,participantId,
      requestId:'act_'+digest.slice(0,32),schemaVersion:1,idempotencyKey:'reader_appeal_'+digest,
      attempt:1,createdAt,expiresAt:createdAt+120000,payload:{category:'appeal',reference,message}});
    return response.status==='completed'?{id:response.result.appealCaseId}:{declined:response.result.reasonCode};
  };
}

export function createReaderMetricOperations({opened,correctionService,clock = () => new Date()}) {
  const service = createOperations({opened,correctionService,clock}, true);
  return async ({eventCode,participantId,submissionId,retryKey,values,correction}) => {
    const writing = values !== undefined;
    const operationId = correction ? 'correct-own-submission-field' : writing ? 'submit-manual-reward-values' : 'get-my-submission-status';
    const digest = createHash('sha256').update(JSON.stringify([eventCode,participantId,operationId,retryKey])).digest('hex');
    const createdAt = Date.now();
    const response = await service.dispatch({
      operationId, eventCode, participantId, requestId:'act_'+digest.slice(0,32), schemaVersion:1,
      idempotencyKey:(correction ? 'reader_correction_' : 'reader_manual_')+digest, attempt:1, createdAt, expiresAt:createdAt+120000,
      payload:correction ? {submissionId,fieldName:correction.fieldName,correctedValue:correction.correctedValue,
        reason:'Participant checked the corrected value against the battle results.'} : writing ? {submissionId,values,sourceReviewAcknowledged:true,reason:'Participant confirmed the displayed battle measurements.'} : {submissionId}
    });
    if (response.status !== 'completed') return null;
    const result = response.result;
    if (correction) return {correctionRecorded:result.correctionRecorded === true};
    return writing ? {recorded:result.claimsRecorded,metrics:result.metricCodes} :
      {required:result.requiredManualMetrics,definitions:result.manualMetricDefinitions};
  };
}

// Compare normalized rows inside the writer transaction. Never collapse a
// changed report, a reviewed claim or a report with different evidence rules.
function repeatsPendingReport(db, request, eventId, participantId, direct) {
  const key = request.idempotencyKey;
  if (!direct && !/^discord-\d{17,20}$/.test(key)) return false;
  const scope = [eventId, participantId, request.payload.submissionId];
  let previousKey;
  for (const metric of Object.keys(request.payload.values)) {
    const reward = REWARD_METRICS.includes(metric);
    const table = reward ? 'participant_manual_reward_claim' : 'participant_manual_metric_claim';
    const column = reward ? 'numeric_value' : 'value_json';
    const [current, prior] = db.prepare(`SELECT c.idempotency_key AS token, c.${column} AS measurement,
      c.evidence_state AS evidence, c.source_review_acknowledged AS acknowledged, r.review_state AS review
      FROM ${table}s c LEFT JOIN ${table}_reviews r ON r.claim_id=c.claim_id
      WHERE c.event_id=? AND c.participant_id=? AND c.submission_id=? AND c.metric_code=?
      ORDER BY c.rowid DESC LIMIT 2`).all(...scope, metric);
    if (!prior || current.token !== key || prior.review || !prior.acknowledged ||
        current.measurement !== prior.measurement || current.evidence !== prior.evidence ||
        (previousKey && previousKey !== prior.token)) return false;
    if (direct ? !/^discord-\d{17,20}$/.test(prior.token) : !/^reader_manual_[a-f0-9]{64}$/.test(prior.token)) return false;
    previousKey = prior.token;
  }
  if (!previousKey) return false;
  const size = db.prepare(`SELECT
    (SELECT COUNT(*) FROM participant_manual_reward_claims WHERE event_id=? AND participant_id=? AND submission_id=? AND idempotency_key=?) +
    (SELECT COUNT(*) FROM participant_manual_metric_claims WHERE event_id=? AND participant_id=? AND submission_id=? AND idempotency_key=?) AS n`)
    .get(...scope, previousKey, ...scope, previousKey).n;
  return size === Object.keys(request.payload.values).length;
}

function createOperations({ opened, discordClient, correctionService = null, guildId, clock = () => new Date() } = {}, direct) {
  if (!opened?.repositories?.events || !opened?.repositories?.discordWorkspaces || !opened?.repositories?.participantActionReceipts ||
      typeof opened?.repositories?.submissions?.getParticipantStatus !== 'function' ||
      !opened?.writeQueue || (!direct && (!discordClient || typeof discordClient.publishMessage !== 'function' || !SNOWFLAKE.test(guildId || ''))) || typeof clock !== 'function') {
    throw new Error('Owner-local participant chat dependencies are incomplete.');
  }
  const { events, discordWorkspaces, participantActionReceipts } = opened.repositories;

  function currentUtc() {
    const value=clock(); const at=value instanceof Date?value.toISOString():value;
    if(typeof at!=='string'||!UTC.test(at)||Number.isNaN(Date.parse(at))||new Date(at).toISOString()!==at)throw new Error('Participant chat clock did not return normalized UTC.');
    return at;
  }

  async function submitAppeal(request,digest) {
    const cases=opened.repositories.participantAppealCases;
    if(!cases||typeof cases.create!=='function'||typeof cases.findByIdempotencyKey!=='function'||
       typeof events.findAppealEventByParticipant!=='function'||typeof opened.repositories.eventConfigurations?.getLatest!=='function'||
       typeof opened.repositories.publicationOutbox?.listEventPublicationTargets!=='function'||
       typeof opened.repositories.discordGatewayOutages?.listForAppealGrace!=='function') {
      return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'workspace_unavailable'})});
    }
    const event=events.findAppealEventByParticipant({eventCode:request.eventCode,participantId:request.participantId});
    if(!event)return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'event_inactive'})});
    const prior=cases.findByIdempotencyKey({eventId:event.eventId,participantId:event.participantId,idempotencyKey:request.idempotencyKey});
    if(prior){
      if(prior.requestHash!==digest)return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'invalid_request'})});
      return deliverAppealNotice({event,appeal:prior});
    }
    const targets=opened.repositories.publicationOutbox.listEventPublicationTargets({eventId:event.eventId}).targets;
    // Appeals refer to a result participants have already seen. A pending correction/status refresh must not erase
    // the prior public post as an appeal anchor while its replacement is queued.
    const directPost=direct && opened.db.prepare('SELECT posted_at AS lastPublishedAt FROM reader_result_posts WHERE event_id=?').get(event.eventId);
    const resultPost=targets.filter(item=>item.enabled && item.lastPublishedAt &&
      ((item.destination==='discord' && item.visibility==='public' && (item.purpose==='participant_hub'||(direct&&item.purpose==='standings')))||
        (direct&&item.destination==='feed'))).concat(directPost?[directPost]:[])
      .sort((a,b)=>String(b.lastPublishedAt).localeCompare(String(a.lastPublishedAt)))[0];
    if(!resultPost)return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'results_not_published'})});
    const config=opened.repositories.eventConfigurations.getLatest({eventId:event.eventId})?.configuration;
    const rulePackage=config?.rulePackage;
    const choiceId=rulePackage?.evidenceCollectionPolicy?.appealWindow?.choiceId??rulePackage?.evidenceRetentionPolicy?.appealWindow?.choiceId;
    if(typeof choiceId!=='string')return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'workspace_unavailable'})});
    const interactionSnowflake=/^discord-(\d{17,20})$/.exec(request.idempotencyKey)?.[1];
    const interactionAt=(interactionSnowflake&&discordSnowflakeTimestamp(interactionSnowflake))||null;
    let deadlineAt=null;
    if(event.status==='closed'||event.status==='archived'){
      deadlineAt=event.appealDeadlineAt;
      if(direct && (!deadlineAt || !Number.isFinite(Date.parse(deadlineAt))))
        return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'workspace_unavailable'})});
    }
    else if(choiceId!=='one_hour_after_last_game'){
      try{deadlineAt=calculateAppealDeadline({choiceId,resultPostedAt:resultPost.lastPublishedAt});}
      catch{return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'workspace_unavailable'})});}
    }
    let deadlineGrace={deadlineAt,originalDeadlineAt:deadlineAt,graceAppliedMs:0,outagesApplied:0,outageIdsApplied:[]};
    if(deadlineAt&&!direct){
      try{
        if(opened.repositories.discordGatewayOutages.getTrackingState?.()&&opened.repositories.discordGatewayOutages.getTrackingState()!=='ready')
          throw new Error('Discord Gateway outage tracking is degraded.');
        const asOf=interactionAt||currentUtc();
        const outages=await opened.writeQueue.run(()=>opened.repositories.discordGatewayOutages.listForAppealGrace({guildId,asOf}));
        deadlineGrace=applyGatewayOutageDeadlineGrace({deadlineAt,outages,asOf});
        deadlineAt=deadlineGrace.deadlineAt;
      }catch{return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'workspace_unavailable'})});}
    }
    if(event.status==='archived'&&deadlineGrace.graceAppliedMs===0)return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'event_inactive'})});
    let submissionId=null;
    if(/^[A-Za-z0-9_-]{1,80}$/.test(request.payload.reference)){
      const related=opened.repositories.submissions.getParticipantStatus({eventCode:event.eventCode,eventId:event.eventId,participantId:event.participantId,submissionId:request.payload.reference});
      if(related)submissionId=request.payload.reference;
    }
    let appeal;
    const receivedAt=interactionAt||currentUtc();
    try{
      appeal=cases.create({eventId:event.eventId,participantId:event.participantId,submissionId,reference:request.payload.reference,
        details:request.payload.message,requestHash:digest,idempotencyKey:request.idempotencyKey,resultPostedAt:resultPost.lastPublishedAt,
        deadlineAt,originalDeadlineAt:deadlineGrace.originalDeadlineAt,deadlineGraceMs:deadlineGrace.graceAppliedMs,
        deadlineGraceOutageIds:deadlineGrace.outageIdsApplied,receivedAt});
    }catch(error){
      if(/appeal window has expired/i.test(String(error?.message)))return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'appeal_deadline_expired'})});
      return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'invalid_request'})});
    }
    return deliverAppealNotice({event,appeal});
  }

  async function deliverAppealNotice({event,appeal}) {
    const result=()=>Object.freeze({appealCaseId:appeal.appealId,notificationStatus:appeal.notificationStatus||'pending',
      deadlineAt:appeal.deadlineAt||null,originalDeadlineAt:appeal.originalDeadlineAt||appeal.deadlineAt||null,deadlineGraceMs:appeal.deadlineGraceMs||0});
    if(direct||appeal.notificationStatus==='delivered')return Object.freeze({status:'completed',result:result()});
    const workspace=discordWorkspaces.getForGuild({guildId});
    const channel=workspace?.channels?.['admin-operations'];
    if(!channel||channel.visibility!=='private')return Object.freeze({status:'completed',result:result()});
    const configuredDeadline=appeal.deadlineAt||'the event appeal policy applies; the deadline is assigned when the event closes';
    const graceLines=appeal.deadlineGraceMs>0
      ? [`Original deadline: ${appeal.originalDeadlineAt}`,`Discord outage extension: ${formatGraceDuration(appeal.deadlineGraceMs)}`] : [];
    const content=['**Formal participant appeal received**',`Case: ${appeal.appealId}`,`Event: ${event.eventCode}`,
      `Participant: ${escapeDiscordDisplay(event.displayName)}`,`Reference: ${escapeDiscordDisplay(appeal.reference)}`,
      `Deadline: ${configuredDeadline}`,...graceLines,'Details:',escapeDiscordDisplay(appeal.details)].join('\n');
    try{
      const sent=await discordClient.publishMessage({channelId:channel.channelId,content,idempotencyKey:createHash('sha256').update('dwbot-appeal-notice:'+appeal.appealId,'utf8').digest('hex')});
      if(!SNOWFLAKE.test(sent?.messageId||''))throw new Error('Invalid Discord appeal notification receipt.');
      const updated=opened.repositories.participantAppealCases.markNotificationDelivered({appealId:appeal.appealId,discordMessageId:sent.messageId});
      appeal=updated;
      return Object.freeze({status:'completed',result:result()});
    }catch{return Object.freeze({status:'completed',result:result()});}
  }

  function storedResponse(receipt, operationId, request = null) {
    if (receipt.status !== 'completed') return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: receipt.outcomeCode }) });
    if (operationId === 'correct-own-submission-field') return Object.freeze({ status: 'completed', result: Object.freeze({ correctionRecorded: true }) });
    if (operationId === 'submit-manual-reward-values') {
      const query = {
        eventId: receipt.eventId, participantId: receipt.participantId,
        submissionId: request?.payload?.submissionId, idempotencyKey: request?.idempotencyKey,
      };
      const claims = [
        ...(opened.repositories.participantManualRewardClaims?.listForOperation(query) || []),
        ...(opened.repositories.participantManualMetricClaims?.listForOperation(query) || []),
      ];
      // A cross-channel repeat has a completed, hash-checked receipt but
      // deliberately shares the original review rows under another key.
      if (!claims.length && receipt.outcomeCode === 'values_recorded' && request?.payload?.values) {
        const codes = Object.keys(request.payload.values);
        return Object.freeze({status:'completed',result:Object.freeze({claimsRecorded:true,
          valuesRemainUnverified:true,metricCodes:Object.freeze(codes)})});
      }
      return Object.freeze({ status: 'completed', result: Object.freeze({ claimsRecorded: claims.length > 0,
        valuesRemainUnverified: claims.length > 0, metricCodes: Object.freeze(claims.map((claim) => claim.metricCode)) }) });
    }
    return Object.freeze({ status: 'completed', result: Object.freeze({ messageId: receipt.discordMessageId }) });
  }

  async function dispatch(input) {
    const request = normalizedRequest(input);
    const digest = requestHash(request);
    if (request.operationId === 'get-my-submission-status') {
      const event = events.findActiveEventByCode({ eventCode: request.eventCode });
      if (!event) return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'event_inactive' }) });
      const member = events.findActiveRosterMemberByParticipantId({ eventId: event.eventId, participantId: request.participantId });
      if (!member) return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'participant_inactive' }) });
      const result = opened.repositories.submissions.getParticipantStatus({ eventCode: event.eventCode, eventId: event.eventId,
        participantId: member.participantId, submissionId: request.payload.submissionId });
      if (!result) return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'not_authorized' }) });
      const activeScoring = getParticipantScoringSummary({ eventGamesRepository: opened.repositories.eventGames,
        eventId: event.eventId, participantId: member.participantId, submissionId: request.payload.submissionId });
      let manualRequirements;
      try { manualRequirements = requiredManualMetricsForSubmission(opened, event.eventId, member.participantId, request.payload.submissionId, result.fields || []); }
      catch (error) {
        if (error?.code === 'workspace_unavailable') return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'workspace_unavailable' }) });
        throw error;
      }
      return Object.freeze({ status: 'completed', result: Object.freeze({ ...result, requiredManualMetrics: manualRequirements.required,
        allowedManualMetrics: manualRequirements.allowed, manualMetricDefinitions: manualMetricDefinitionsFor(manualRequirements.allowed),
        pythonLogCandidates: Object.freeze([]), activeScoring }) });
    }
    const byAction = participantActionReceipts.findByActionId({ actionId: request.requestId });
    if (byAction) {
      if (byAction.requestHash !== digest) return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'invalid_request' }) });
      return storedResponse(byAction, request.operationId, request);
    }

    if(request.operationId==='submit-support-request'&&request.payload.category==='appeal')return submitAppeal(request,digest);

    const event = events.findActiveEventByCode({ eventCode: request.eventCode });
    if (!event) return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'event_inactive' }) });
    const member = events.findActiveRosterMemberByParticipantId({ eventId: event.eventId, participantId: request.participantId });
    if (!member) return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'participant_inactive' }) });
    const prior = participantActionReceipts.findByIdempotencyKey({ eventId: event.eventId, participantId: member.participantId,
      operationId: request.operationId, idempotencyKey: request.idempotencyKey });
    if (prior) {
      if (prior.requestHash !== digest) return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'invalid_request' }) });
      return storedResponse(prior, request.operationId, request);
    }

    if (request.operationId === 'correct-own-submission-field') {
      if (!correctionService || typeof correctionService.applyParticipantSubmissionCorrection !== 'function') {
        await record(request, event.eventId, member.participantId, digest, 'declined', 'not_authorized', null);
        return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'not_authorized' }) });
      }
      try {
        await correctionService.applyParticipantSubmissionCorrection({
          eventId: event.eventId, participantId: member.participantId,
          submissionId: request.payload.submissionId, fieldName: request.payload.fieldName,
          correctedValue: request.payload.correctedValue, reason: request.payload.reason,
          actor: { identity: member.discordUserId, role: 'participant', participantId: member.participantId },
          idempotencyKey: request.idempotencyKey, requestHash: digest,
        });
      } catch (error) {
        const reasonCode = error?.code === 'not_authorized' ? 'not_authorized' : 'invalid_request';
        await record(request, event.eventId, member.participantId, digest, 'declined', reasonCode, null);
        return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode }) });
      }
      await record(request, event.eventId, member.participantId, digest, 'completed', 'corrected', null);
      return Object.freeze({ status: 'completed', result: Object.freeze({ correctionRecorded: true }) });
    }

    if (request.operationId === 'submit-manual-reward-values') {
      const claimsRepository = opened.repositories.participantManualRewardClaims;
      if (!claimsRepository || typeof claimsRepository.recordClaims !== 'function') {
        await record(request, event.eventId, member.participantId, digest, 'declined', 'workspace_unavailable', null);
        return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'workspace_unavailable' }) });
      }
      if (request.payload.sourceReviewAcknowledged !== true) {
        await record(request, event.eventId, member.participantId, digest, 'declined', 'invalid_request', null);
        return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'invalid_request' }) });
      }
      try {
        const current = clock();
        const enteredAt = current instanceof Date ? current.toISOString() : current;
        const submissionStatus = opened.repositories.submissions.getParticipantStatus({ eventCode: event.eventCode, eventId: event.eventId,
          participantId: member.participantId, submissionId: request.payload.submissionId });
        if (!submissionStatus) throw Object.assign(new Error('Submission is not available to this participant.'), { code: 'not_authorized' });
        const manualRequirements = requiredManualMetricsForSubmission(opened, event.eventId, member.participantId, request.payload.submissionId, submissionStatus.fields || []);
        const allMetricCodes = Object.keys(request.payload.values);
        if (allMetricCodes.some((metric) => !manualRequirements.allowed.includes(metric)) ||
            manualRequirements.required.some((metric) => !Object.hasOwn(request.payload.values, metric))) {
          throw new Error('Submitted values must match every host-required metric and the host allowlist.');
        }
        const rewardValues = Object.fromEntries(Object.entries(request.payload.values).filter(([metric]) => REWARD_METRICS.includes(metric)));
        const screenshotValues = Object.fromEntries(Object.entries(request.payload.values).filter(([metric]) => !REWARD_METRICS.includes(metric)));
        const claimResults = await opened.writeQueue.run(() => {
          opened.db.exec('BEGIN IMMEDIATE');
          try {
          opened.db.exec('SAVEPOINT manual_report');
          const results = [];
          if (Object.keys(rewardValues).length) results.push(claimsRepository[direct ? 'recordReaderClaims' : 'recordClaims']({
            eventId: event.eventId, participantId: member.participantId, submissionId: request.payload.submissionId,
            values: rewardValues, reason: request.payload.reason, actorIdentity: member.discordUserId,
            requiredMetrics: manualRequirements.required.filter((metric) => REWARD_METRICS.includes(metric)),
            allowedMetrics: manualRequirements.allowed.filter((metric) => REWARD_METRICS.includes(metric)),
            sourceReviewAcknowledged: true,
            requestId: request.requestId, idempotencyKey: request.idempotencyKey, requestHash: digest, enteredAt, insideTransaction:true,
          }));
          if (Object.keys(screenshotValues).length) {
            const metricRepository = opened.repositories.participantManualMetricClaims;
            if (!metricRepository || typeof metricRepository.recordClaims !== 'function') throw Object.assign(new Error('Manual metric claim storage is unavailable.'), { code: 'workspace_unavailable' });
            results.push(metricRepository[direct ? 'recordReaderClaims' : 'recordClaims']({
              eventId: event.eventId, participantId: member.participantId, submissionId: request.payload.submissionId,
              values: screenshotValues, reason: request.payload.reason, actorIdentity: member.discordUserId,
              requiredMetrics: manualRequirements.required.filter((metric) => !REWARD_METRICS.includes(metric)),
              allowedMetrics: manualRequirements.allowed.filter((metric) => !REWARD_METRICS.includes(metric)),
              sourceReviewAcknowledged: true,
              requestId: request.requestId, idempotencyKey: request.idempotencyKey, requestHash: digest, enteredAt, insideTransaction:true,
              screenshotRequiredByMetric: Object.fromEntries(Object.keys(screenshotValues).map((metric) => [metric,
                screenshotRequiredForSubmission(opened,event.eventId,request.payload.submissionId,CLAIM_SCREENSHOT_KIND[metric])])),
            }));
          }
          if (results.every(result => !result.duplicate) &&
              repeatsPendingReport(opened.db, request, event.eventId, member.participantId, direct)) {
            opened.db.exec('ROLLBACK TO manual_report');
          }
          opened.db.exec('RELEASE manual_report');
          if (direct) participantActionReceipts.record({
            actionId:request.requestId,eventId:event.eventId,participantId:member.participantId,
            operationId:request.operationId,idempotencyKey:request.idempotencyKey,requestHash:digest,
            status:'completed',outcomeCode:'values_recorded',createdAt:enteredAt
          });
          opened.db.exec('COMMIT');
          return results;
          } catch (error) { opened.db.exec('ROLLBACK'); throw error; }
        });
        const metricCodes = [...new Set(claimResults.flatMap((result) => result.metricCodes))];
        if (!direct) await record(request, event.eventId, member.participantId, digest, 'completed', 'values_recorded', null);
        return Object.freeze({ status: 'completed', result: Object.freeze({ claimsRecorded: true,
          valuesRemainUnverified: true, metricCodes: Object.freeze(metricCodes) }) });
      } catch (error) {
        if (direct) {
          const saved = participantActionReceipts.findByActionId({actionId:request.requestId});
          if (saved?.requestHash === digest) return storedResponse(saved,request.operationId,request);
          throw error;
        }
        const reasonCode = error?.code === 'not_authorized' ? 'not_authorized' : error?.code === 'workspace_unavailable' ? 'workspace_unavailable' : 'invalid_request';
        await record(request, event.eventId, member.participantId, digest, 'declined', reasonCode, null);
        return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode }) });
      }
    }

    const workspace = discordWorkspaces.getForGuild({ guildId });
    const isChat = request.operationId === 'send-tournament-chat';
    const channelPurpose = isChat ? 'tournament-chat' : 'admin-operations';
    const channel = workspace?.channels?.[channelPurpose];
    if (!channel || channel.visibility !== (isChat ? 'public' : 'private')) {
      await record(request, event.eventId, member.participantId, digest, 'declined', 'workspace_unavailable', null);
      return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'workspace_unavailable' }) });
    }

    if (/\[SysMessagesFactory\]|\[BattleReplay\]|['"]arenaUniqueID['"]\s*:|['"]type['"]\s*:\s*['"]BattleResults['"]/i.test(request.payload.message+' '+(request.payload.reference||''))) {
      return Object.freeze({status:'declined',result:Object.freeze({reasonCode:'invalid_request'})});
    }
    const content = isChat
      ? '[' + event.eventCode + '] ' + escapeDiscordDisplay(member.displayName) + ': ' + request.payload.message
      : [
        '**Private participant support request**',
        `Event: ${event.eventCode}`,
        `Participant: ${escapeDiscordDisplay(member.displayName)}`,
        `Category: ${request.payload.category}`,
        `Reference: ${request.payload.reference ? escapeDiscordDisplay(request.payload.reference) : 'Not provided'}`,
        'Details:',
        escapeDiscordDisplay(request.payload.message),
      ].join('\n');
    if (content.length > 1950) throw new Error('Participant Discord operation message exceeds the safe size limit.');
    let published;
    try {
      published = await discordClient.publishMessage({ channelId: channel.channelId, content, idempotencyKey: discordIdempotencyKey(request) });
    } catch (error) {
      if (error?.retryable === false || (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500)) {
        await record(request, event.eventId, member.participantId, digest, 'declined', 'workspace_unavailable', null);
        return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'workspace_unavailable' }) });
      }
      throw error;
    }
    if (!published || !SNOWFLAKE.test(published.messageId || '')) throw new Error('Discord returned an invalid chat message receipt.');
    await record(request, event.eventId, member.participantId, digest, 'completed', 'posted', published.messageId);
    return Object.freeze({ status: 'completed', result: Object.freeze({ messageId: published.messageId }) });
  }

  function record(request, eventId, participantId, digest, status, outcomeCode, discordMessageId) {
    const current = clock();
    const createdAt = current instanceof Date ? current.toISOString() : current;
    if (typeof createdAt !== 'string' || !UTC.test(createdAt) || Number.isNaN(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt) {
      throw new Error('Participant chat clock did not return normalized UTC.');
    }
    return opened.writeQueue.run(() => {
      const mirror=status==='completed' && outcomeCode==='posted' && opened.db &&
        ['send-tournament-chat','submit-support-request'].includes(request.operationId);
      if(mirror)opened.db.exec('BEGIN IMMEDIATE');
      try {
        if(mirror)opened.db.prepare(`INSERT INTO reader_messages(event_id,participant_id,retry_key,kind,content,created_at)
          VALUES(?,?,?,?,?,?) ON CONFLICT(event_id,participant_id,retry_key) DO NOTHING`).run(
          eventId,participantId,'discord:'+discordMessageId,request.operationId==='send-tournament-chat'?'chat':'support',
          request.operationId==='send-tournament-chat' ? request.payload.message :
            [request.payload.category, request.payload.reference, request.payload.message].filter(Boolean).join(' · '),createdAt);
        const saved=participantActionReceipts.record({
      actionId: request.requestId, eventId, participantId, operationId: request.operationId, idempotencyKey: request.idempotencyKey,
      requestHash: digest, status, outcomeCode, discordMessageId, createdAt,
        });
        if(mirror)opened.db.exec('COMMIT');
        return saved;
      } catch(error) {
        if(mirror)opened.db.exec('ROLLBACK');
        throw error;
      }
    });
  }

  return Object.freeze({ dispatch });
}

export const createParticipantTournamentChatService = createParticipantDiscordOperationsService;
