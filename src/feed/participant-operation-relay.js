import {containsLog} from '../participant-viewer/match-request.js';
import { createHash, randomUUID } from 'node:crypto';
import { FIELD_NAMES } from '../domain/field-candidate-parser.js';
import { METRIC_CATALOG, scoreMeasurementLabel, isGrandMeasurementLabel } from '../scoring/metric-catalog.js';
import { normalizeManualMetricValues } from '../domain/manual-metric-claims.js';

const PARTICIPANT_OPERATION_IDS = new Set(['send-tournament-chat', 'submit-support-request', 'correct-own-submission-field', 'submit-manual-reward-values', 'get-my-submission-status']);
const DECLINE_CODES = new Set(['event_inactive', 'participant_inactive', 'workspace_unavailable', 'not_authorized', 'invalid_request', 'results_not_published', 'appeal_deadline_expired']);
const SNOWFLAKE = /^\d{17,24}$/;
const ID = /^[A-Za-z0-9_-]{16,100}$/;
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const MAX_REQUESTS = 1000;
const PYTHON_LOG_CANDIDATES = Object.freeze({
  credits: 'credits', ship_xp: 'ship_xp', freeXp: 'free_xp',
});

function invalid(message, statusCode = 400) { return Object.assign(new Error(message), { statusCode }); }
function exactKeys(value, keys) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(','));
}
function normalizedPayload(operationId, value) {
  if (operationId === 'send-tournament-chat') {
    if (!exactKeys(value, ['message']) || typeof value.message !== 'string') throw invalid('invalid_participant_operation');
    const message = value.message.trim();
    if (!message || message.length > 500 || /[\u0000-\u001f\u007f]/.test(message) || /<@|@(?:everyone|here)\b/i.test(message)) {
      throw invalid('invalid_participant_operation');
    }
    return Object.freeze({ message });
  }
  if (operationId === 'submit-support-request') {
    if (!exactKeys(value, ['category', 'reference', 'message']) ||
        !['submission', 'score', 'schedule', 'rules', 'appeal', 'technical', 'other'].includes(value.category) ||
        typeof value.reference !== 'string' || typeof value.message !== 'string') throw invalid('invalid_participant_operation');
    const reference = value.reference.trim();
    const message = value.message.trim();
    if (reference.length > 100 || /[\u0000-\u001f\u007f]/.test(reference) || /<@|@(?:everyone|here)\b/i.test(reference) ||
        (value.category === 'appeal' && !reference) ||
        !message || message.length > 800 || /[\u0000-\u001f\u007f]/.test(message) || /<@|@(?:everyone|here)\b/i.test(message)) {
      throw invalid('invalid_participant_operation');
    }
    return Object.freeze({ category: value.category, reference, message });
  }
  if (operationId === 'correct-own-submission-field') {
    const numericFields = new Set(['credits', 'freeXp', 'damage', 'xp', 'kills']);
    if (!exactKeys(value, ['submissionId', 'fieldName', 'correctedValue', 'reason']) ||
        typeof value.submissionId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value.submissionId) ||
        !FIELD_NAMES.includes(value.fieldName) || typeof value.reason !== 'string') {
      throw invalid('invalid_participant_operation');
    }
    const reason = value.reason.trim();
    if (!reason || reason.length > 500 || /[\u0000-\u001f\u007f]/.test(reason) || /<@|@(?:everyone|here)\b/i.test(reason)) {
      throw invalid('invalid_participant_operation');
    }
    let correctedValue = value.correctedValue;
    if (numericFields.has(value.fieldName)) {
      if (!Number.isSafeInteger(correctedValue) || correctedValue < 0) throw invalid('invalid_participant_operation');
    } else {
      if (typeof correctedValue !== 'string') throw invalid('invalid_participant_operation');
      correctedValue = correctedValue.trim();
      if (!correctedValue || correctedValue.length > 500 || /[\u0000-\u001f\u007f]/.test(correctedValue) ||
          /<@|@(?:everyone|here)\b/i.test(correctedValue)) throw invalid('invalid_participant_operation');
    }
    return Object.freeze({ submissionId: value.submissionId, fieldName: value.fieldName, correctedValue, reason });
  }
  if (operationId === 'submit-manual-reward-values') {
      const allowedMetrics = new Set(['credits', 'ship_xp', 'freeXp', 'base_xp', 'damage', 'kills', ...METRIC_CATALOG.filter((metric) => metric.sourceType === 'participant_manual').map((metric) => metric.id)]);
    if (!exactKeys(value, ['submissionId', 'values', 'reason', 'sourceReviewAcknowledged']) || value.sourceReviewAcknowledged !== true || typeof value.submissionId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,100}$/.test(value.submissionId) || !value.values || typeof value.values !== 'object' || Array.isArray(value.values) ||
        typeof value.reason !== 'string') throw invalid('invalid_participant_operation');
    const entries = Object.entries(value.values);
    if (!entries.length || entries.length > allowedMetrics.size || entries.some(([metric]) => !allowedMetrics.has(metric))) throw invalid('invalid_participant_operation');
    const rewardValues = Object.fromEntries(entries.filter(([metric]) => ['credits', 'ship_xp', 'freeXp', 'base_xp'].includes(metric)));
    if (Object.values(rewardValues).some((amount) => !Number.isSafeInteger(amount) || amount < 0)) throw invalid('invalid_participant_operation');
    const manualValues = Object.fromEntries(entries.filter(([metric]) => !['credits', 'ship_xp', 'freeXp', 'base_xp'].includes(metric)));
    if (Object.keys(manualValues).length) {
      try { normalizeManualMetricValues({ values: manualValues,
          allowedMetrics: ['damage','kills', ...METRIC_CATALOG.filter((metric) => metric.sourceType === 'participant_manual' && metric.id !== 'base_xp').map((metric) => metric.id)],
        requiredMetrics: [] });
      } catch { throw invalid('invalid_participant_operation'); }
    }
    const reason = value.reason.trim();
    if (!reason || reason.length > 500 || /[\u0000-\u001f\u007f]/.test(reason) || /<@|@(?:everyone|here)\b/i.test(reason)) throw invalid('invalid_participant_operation');
    return Object.freeze({ submissionId: value.submissionId, values: Object.freeze(Object.fromEntries(entries)), reason, sourceReviewAcknowledged: true });
  }
  if (operationId === 'get-my-submission-status') {
    if (!exactKeys(value, ['submissionId']) || typeof value.submissionId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value.submissionId)) {
      throw invalid('invalid_participant_operation');
    }
    return Object.freeze({ submissionId: value.submissionId });
  }
  throw invalid('invalid_participant_operation');
}

export function validateParticipantOperationEnvelope(value) {
  if (!exactKeys(value, ['operationId', 'schemaVersion', 'idempotencyKey', 'payload']) ||
      !PARTICIPANT_OPERATION_IDS.has(value.operationId) || value.schemaVersion !== 1 || !ID.test(value.idempotencyKey || '')) {
    throw invalid('invalid_participant_operation');
  }
  if (Object.values(value.payload ?? {}).some(containsLog)) throw invalid('invalid_participant_operation');
  return Object.freeze({ operationId: value.operationId, schemaVersion: 1, idempotencyKey: value.idempotencyKey,
    payload: normalizedPayload(value.operationId, value.payload) });
}

export function participantOperationIds() { return Object.freeze([...PARTICIPANT_OPERATION_IDS]); }

function validUtc(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

function safeActiveScoring(value) {
  if (value === null) return null;
  if (!exactKeys(value, ['scoringNightKey','formulaFamily','metricCode','metricLabel','formulaVersion']) ||
      typeof value.scoringNightKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.scoringNightKey) ||
      !Number.isFinite(Date.parse(value.scoringNightKey + 'T00:00:00.000Z')) ||
      new Date(value.scoringNightKey + 'T00:00:00.000Z').toISOString().slice(0, 10) !== value.scoringNightKey ||
      !['single_metric','race_inverse_time','grand_multi_metric_final'].includes(value.formulaFamily) ||
      typeof value.metricLabel !== 'string' || !value.metricLabel.trim() || value.metricLabel.length > 120 ||
      typeof value.formulaVersion !== 'string' || !value.formulaVersion.trim() || value.formulaVersion.length > 80) {
    throw invalid('invalid_participant_operation_result');
  }
  if (value.formulaFamily === 'single_metric') {
    const metric = METRIC_CATALOG.find((item) => item.id === value.metricCode && item.scoreEligible === true);
    if (!metric || ![metric.label,scoreMeasurementLabel(metric.id)].includes(value.metricLabel)) throw invalid('invalid_participant_operation_result');
  } else if (value.formulaFamily === 'race_inverse_time') {
    if (value.metricCode !== 'race_elapsed_seconds' || value.metricLabel !== 'Race time (shorter is better)') throw invalid('invalid_participant_operation_result');
  } else if (value.metricCode !== null || (value.metricLabel !== 'Damage, Kills, and race time' && !isGrandMeasurementLabel(value.metricLabel))) {
    throw invalid('invalid_participant_operation_result');
  }
  return Object.freeze({ scoringNightKey: value.scoringNightKey, formulaFamily: value.formulaFamily,
    metricCode: value.metricCode, metricLabel: value.metricLabel, formulaVersion: value.formulaVersion });
}

function safeParticipantStatus(value) {
  const submissionStatuses = new Set(['received', 'queued', 'processing', 'review_required', 'completed', 'failed', 'cancelled']);
  const resultStatuses = new Set(['not_ready', 'incomplete', 'conflicted', 'review_required', 'complete', 'corrected']);
  const reviewStates = new Set(['populated', 'conflicting', 'absent', 'invalid', 'human_reviewed']);
    const manualMetrics = new Set(['credits', 'ship_xp', 'freeXp', 'base_xp', 'damage', 'kills', ...METRIC_CATALOG.filter((metric) => metric.sourceType === 'participant_manual').map((metric) => metric.id)]);
  const hasDefinitions = Object.hasOwn(value || {}, 'manualMetricDefinitions');
  const hasLogCandidates = Object.hasOwn(value || {}, 'pythonLogCandidates');
  const hasActiveScoring = Object.hasOwn(value || {}, 'activeScoring');
  const baseKeys = ['submissionStatus', 'receivedAt', 'resultStatus', 'fields', 'score', 'requiredManualMetrics', 'allowedManualMetrics'];
  const optionalStatusKeys = ['manualMetricDefinitions', 'pythonLogCandidates', 'activeScoring'];
  const allowedStatusKeys = Array.from({ length: 1 << optionalStatusKeys.length }, (_, mask) => [
    ...baseKeys, ...optionalStatusKeys.filter((_, index) => mask & (1 << index)),
  ]);
  if (!allowedStatusKeys.some((keys) => exactKeys(value, keys)) ||
      !submissionStatuses.has(value.submissionStatus) || !validUtc(value.receivedAt) || !resultStatuses.has(value.resultStatus) ||
      !Array.isArray(value.fields) || !Array.isArray(value.requiredManualMetrics) || value.requiredManualMetrics.length > manualMetrics.size ||
      value.requiredManualMetrics.some((metric) => !manualMetrics.has(metric)) ||
      new Set(value.requiredManualMetrics).size !== value.requiredManualMetrics.length ||
      !Array.isArray(value.allowedManualMetrics) || value.allowedManualMetrics.length > manualMetrics.size ||
      value.allowedManualMetrics.some((metric) => !manualMetrics.has(metric)) ||
      new Set(value.allowedManualMetrics).size !== value.allowedManualMetrics.length ||
      value.requiredManualMetrics.some((metric) => !value.allowedManualMetrics.includes(metric)) ||
      (hasDefinitions && (!Array.isArray(value.manualMetricDefinitions) || value.manualMetricDefinitions.length > manualMetrics.size)) ||
      (hasLogCandidates && (!Array.isArray(value.pythonLogCandidates) || value.pythonLogCandidates.length > 3)) ||
      !exactKeys(value.score, ['status', 'totalMicrounits', 'calculatedAt'])) {
    throw invalid('invalid_participant_operation_result');
  }
  if (value.resultStatus === 'not_ready') {
    if (value.fields.length !== 0) throw invalid('invalid_participant_operation_result');
  } else {
    if (value.fields.length !== FIELD_NAMES.length) throw invalid('invalid_participant_operation_result');
    for (let index = 0; index < FIELD_NAMES.length; index += 1) {
      const field = value.fields[index];
      if (!exactKeys(field, ['fieldName', 'reviewState', 'value']) || field.fieldName !== FIELD_NAMES[index] || !reviewStates.has(field.reviewState)) {
        throw invalid('invalid_participant_operation_result');
      }
      if (field.value !== null && !(typeof field.value === 'string' && field.value.trim() && field.value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(field.value)) &&
          !(typeof field.value === 'number' && Number.isSafeInteger(field.value))) throw invalid('invalid_participant_operation_result');
      if (['conflicting', 'absent', 'invalid'].includes(field.reviewState) && field.value !== null) throw invalid('invalid_participant_operation_result');
      if (['populated', 'human_reviewed'].includes(field.reviewState) && field.value === null) throw invalid('invalid_participant_operation_result');
    }
  }
  const score = value.score;
  if (score.status === 'not_calculated') {
    if (score.totalMicrounits !== null || score.calculatedAt !== null) throw invalid('invalid_participant_operation_result');
  } else if (score.status === 'current') {
    if (!Number.isSafeInteger(score.totalMicrounits) || !validUtc(score.calculatedAt) || !['complete', 'corrected'].includes(value.resultStatus)) {
      throw invalid('invalid_participant_operation_result');
    }
  } else if (score.status === 'needs_review') {
    if (score.totalMicrounits !== null || !validUtc(score.calculatedAt)) throw invalid('invalid_participant_operation_result');
  } else throw invalid('invalid_participant_operation_result');
  const definitions = [];
  for (const item of hasDefinitions ? value.manualMetricDefinitions : []) {
    if (!exactKeys(item, ['id','label','unit','valueShape']) || !manualMetrics.has(item.id) || !value.allowedManualMetrics.includes(item.id) ||
        typeof item.label !== 'string' || !item.label.trim() || item.label.length > 120 ||
        typeof item.unit !== 'string' || !/^[a-z_]{1,30}$/.test(item.unit) || !['integer','signed_integer','decimal','pair'].includes(item.valueShape) ||
        definitions.some((current) => current.id === item.id)) throw invalid('invalid_participant_operation_result');
    definitions.push(Object.freeze({ id:item.id,label:item.label,unit:item.unit,valueShape:item.valueShape }));
  }
  if (hasDefinitions && definitions.length !== value.allowedManualMetrics.length) throw invalid('invalid_participant_operation_result');
  const logCandidates = [];
  for (const item of hasLogCandidates ? value.pythonLogCandidates : []) {
    if (!exactKeys(item, ['fieldCode', 'status', 'value', 'unit', 'parserVersion', 'mappingVersion']) ||
        !Object.hasOwn(PYTHON_LOG_CANDIDATES, item.fieldCode) || !['mapped', 'missing', 'invalid', 'conflicting'].includes(item.status) ||
        !value.allowedManualMetrics.includes(item.fieldCode) ||
        item.unit !== PYTHON_LOG_CANDIDATES[item.fieldCode] ||
        (item.status === 'mapped' ? (!Number.isSafeInteger(item.value) || item.value < 0) : item.value !== null) ||
        typeof item.parserVersion !== 'string' || !item.parserVersion.trim() || item.parserVersion.length > 80 ||
        typeof item.mappingVersion !== 'string' || !item.mappingVersion.trim() || item.mappingVersion.length > 80 ||
        logCandidates.some((candidate) => candidate.fieldCode === item.fieldCode)) throw invalid('invalid_participant_operation_result');
    logCandidates.push(Object.freeze({ fieldCode: item.fieldCode, status: item.status, value: item.value, unit: item.unit,
      parserVersion: item.parserVersion, mappingVersion: item.mappingVersion }));
  }
  const activeScoring = hasActiveScoring ? safeActiveScoring(value.activeScoring) : null;
  const result = {
    submissionStatus: value.submissionStatus, receivedAt: value.receivedAt, resultStatus: value.resultStatus,
    fields: Object.freeze(value.fields.map((field) => Object.freeze({ fieldName: field.fieldName, reviewState: field.reviewState, value: field.value }))),
    score: Object.freeze({ status: score.status, totalMicrounits: score.totalMicrounits, calculatedAt: score.calculatedAt }),
    requiredManualMetrics: Object.freeze([...value.requiredManualMetrics]),
    allowedManualMetrics: Object.freeze([...value.allowedManualMetrics]),
  };
  if (hasDefinitions) result.manualMetricDefinitions = Object.freeze(definitions);
  if (hasLogCandidates) result.pythonLogCandidates = Object.freeze(logCandidates);
  if (hasActiveScoring) result.activeScoring = activeScoring;
  Object.freeze(result);
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 7_000) throw invalid('invalid_participant_operation_result');
  return result;
}

function safeResult(operationId, status, value) {
  if (status === 'completed' && operationId === 'get-my-submission-status') return safeParticipantStatus(value);
  if (status === 'completed' && operationId === 'submit-support-request' &&
      exactKeys(value, ['appealCaseId', 'notificationStatus', 'deadlineAt', 'originalDeadlineAt', 'deadlineGraceMs']) &&
      typeof value.appealCaseId === 'string' && /^apl_[A-Fa-f0-9]{32}$/.test(value.appealCaseId) &&
      ['delivered', 'pending'].includes(value.notificationStatus) &&
      (value.deadlineAt === null || validUtc(value.deadlineAt)) &&
      (value.originalDeadlineAt === null || validUtc(value.originalDeadlineAt)) &&
      Number.isSafeInteger(value.deadlineGraceMs) && value.deadlineGraceMs >= 0 && value.deadlineGraceMs <= 180 * 24 * 60 * 60 * 1000 &&
      ((value.deadlineGraceMs === 0 && value.deadlineAt === value.originalDeadlineAt) ||
       (value.deadlineGraceMs > 0 && value.deadlineAt !== null && value.originalDeadlineAt !== null && Date.parse(value.deadlineAt) > Date.parse(value.originalDeadlineAt)))) {
    return Object.freeze({ appealCaseId: value.appealCaseId, notificationStatus: value.notificationStatus,
      deadlineAt: value.deadlineAt, originalDeadlineAt: value.originalDeadlineAt, deadlineGraceMs: value.deadlineGraceMs });
  }
  if (status === 'completed' && operationId === 'correct-own-submission-field' &&
      exactKeys(value, ['correctionRecorded']) && value.correctionRecorded === true) {
    return Object.freeze({ correctionRecorded: true });
  }
  if (status === 'completed' && operationId === 'submit-manual-reward-values' &&
      exactKeys(value, ['claimsRecorded', 'valuesRemainUnverified', 'metricCodes']) && value.claimsRecorded === true &&
      value.valuesRemainUnverified === true && Array.isArray(value.metricCodes) &&
       value.metricCodes.length <= METRIC_CATALOG.filter((metric) => metric.sourceType === 'participant_manual').length + 5 &&
       value.metricCodes.every((metric) => ['credits', 'ship_xp', 'freeXp', 'base_xp', 'damage', 'kills', ...METRIC_CATALOG.filter((item) => item.sourceType === 'participant_manual').map((item) => item.id)].includes(metric)) &&
      new Set(value.metricCodes).size === value.metricCodes.length) {
    return Object.freeze({ claimsRecorded: true, valuesRemainUnverified: true, metricCodes: Object.freeze([...value.metricCodes]) });
  }
  if (status === 'completed' && exactKeys(value, ['messageId']) && SNOWFLAKE.test(value.messageId || '')) {
    return Object.freeze({ messageId: value.messageId });
  }
  if (status === 'declined' && exactKeys(value, ['reasonCode']) && DECLINE_CODES.has(value.reasonCode)) {
    return Object.freeze({ reasonCode: value.reasonCode });
  }
  throw invalid('invalid_participant_operation_result');
}

export function validateParticipantOperationResult(operationId, status, value) {
  if (!PARTICIPANT_OPERATION_IDS.has(operationId) || !['completed', 'declined'].includes(status)) throw invalid('invalid_participant_operation_result');
  return safeResult(operationId, status, value);
}

function publicReceipt(request) {
  return Object.freeze({ requestId: request.requestId, status: request.status, result: request.result, expiresAt: request.expiresAt });
}
function relayRequest(request) {
  return Object.freeze({ requestId: request.requestId, eventCode: request.eventCode, participantId: request.participantId,
    operationId: request.operationId, schemaVersion: request.schemaVersion, idempotencyKey: request.idempotencyKey,
    payload: request.payload, createdAt: request.createdAt, expiresAt: request.expiresAt, attempt: request.attempt });
}

export function createParticipantOperationRelayStore({ clock = () => Date.now(), requestTtlMs = 120000, leaseMs = 30000,
  maxRequests = MAX_REQUESTS, maxRequestsPerHour = 20 } = {}) {
  if (typeof clock !== 'function' || !Number.isSafeInteger(requestTtlMs) || requestTtlMs < 30000 || requestTtlMs > 10 * 60000 ||
      !Number.isSafeInteger(leaseMs) || leaseMs < 5000 || leaseMs > 120000 || !Number.isSafeInteger(maxRequests) || maxRequests < 10 ||
      !Number.isSafeInteger(maxRequestsPerHour) || maxRequestsPerHour < 1 || maxRequestsPerHour > 100) {
    throw new Error('Participant operation relay limits are invalid.');
  }
  const requests = new Map();
  const idempotency = new Map();
  const rate = new Map();
  const eventMetrics = new Map();

  function metricsFor(eventCode) {
    let metrics = eventMetrics.get(eventCode);
    if (!metrics) {
      metrics = { expiredTotal: 0, rateLimitRejectsTotal: 0, queueFullRejectsTotal: 0, acceptedTotal: 0,
        lastRejectCode: null, lastRejectAt: null };
      eventMetrics.set(eventCode, metrics);
    }
    return metrics;
  }

  function cleanupExpired() {
    const now = clock();
    for (const [requestId, request] of requests) {
      if (request.expiresAt <= now) {
        requests.delete(requestId);
        idempotency.delete(request.idempotencyLookup);
        metricsFor(request.eventCode).expiredTotal += 1;
      }
    }
    for (const [key, values] of rate) {
      const keep = values.filter((time) => time > now - 3600000);
      if (keep.length) rate.set(key, keep); else rate.delete(key);
    }
  }

  function enqueue(input = {}) {
    cleanupExpired();
    const eventCode = input.eventCode;
    const participantId = input.participantId;
    if (typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode) || typeof participantId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(participantId)) {
      throw invalid('invalid_participant_operation');
    }
    const envelope = validateParticipantOperationEnvelope(input.envelope);
    const lookup = eventCode + '\n' + participantId + '\n' + envelope.idempotencyKey;
    const digest = createHash('sha256').update(JSON.stringify({ operationId: envelope.operationId, schemaVersion: envelope.schemaVersion, payload: envelope.payload })).digest('hex');
    const existingId = idempotency.get(lookup);
    if (existingId) {
      const existing = requests.get(existingId);
      if (!existing || existing.fingerprint !== digest) throw invalid('idempotency_key_conflict', 409);
      return Object.freeze({ ...publicReceipt(existing), reused: true });
    }
    const metrics = metricsFor(eventCode);
    if (requests.size >= maxRequests) {
      metrics.queueFullRejectsTotal += 1; metrics.lastRejectCode = 'queue_full'; metrics.lastRejectAt = clock();
      throw invalid('participant_operation_queue_full', 503);
    }
    const rateKey = eventCode + '\n' + participantId;
    const recent = (rate.get(rateKey) || []).filter((time) => time > clock() - 3600000);
    if (recent.length >= maxRequestsPerHour) {
      rate.set(rateKey, recent); metrics.rateLimitRejectsTotal += 1;
      metrics.lastRejectCode = 'rate_limited'; metrics.lastRejectAt = clock();
      throw invalid('participant_operation_rate_limited', 429);
    }
    recent.push(clock()); rate.set(rateKey, recent);
    const requestId = 'act_' + randomUUID().replaceAll('-', '');
    const now = clock();
    const request = { requestId, eventCode, participantId, operationId: envelope.operationId, schemaVersion: envelope.schemaVersion,
      idempotencyKey: envelope.idempotencyKey, idempotencyLookup: lookup, fingerprint: digest, payload: envelope.payload,
      status: 'waiting_for_owner', result: null, createdAt: now, expiresAt: now + requestTtlMs, leaseUntil: 0, attempt: 0 };
    requests.set(requestId, request); idempotency.set(lookup, requestId);
    metrics.acceptedTotal += 1;
    return Object.freeze({ ...publicReceipt(request), reused: false });
  }

  function claim({ limit = 10 } = {}) {
    cleanupExpired();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) throw invalid('invalid_participant_operation_claim');
    const now = clock(); const claimed = [];
    for (const request of requests.values()) {
      if (claimed.length >= limit) break;
      const ready = request.status === 'waiting_for_owner' || (request.status === 'processing' && request.leaseUntil <= now);
      if (!ready || request.expiresAt <= now) continue;
      request.status = 'processing'; request.leaseUntil = Math.min(request.expiresAt, now + leaseMs); request.attempt += 1;
      claimed.push(relayRequest(request));
    }
    return Object.freeze({ operations: Object.freeze(claimed) });
  }

  function complete({ requestId, status, result } = {}) {
    cleanupExpired();
    if (typeof requestId !== 'string' || !/^act_[A-Fa-f0-9]{32}$/.test(requestId)) throw invalid('invalid_participant_operation_result');
    const request = requests.get(requestId);
    if (!request) return Object.freeze({ status: 'expired' });
    const checked = safeResult(request.operationId, status, result);
    if (request.status === 'completed' || request.status === 'declined' || request.status === 'cancelled') {
      if (request.status !== status || JSON.stringify(request.result) !== JSON.stringify(checked)) throw invalid('participant_operation_already_completed', 409);
      return Object.freeze({ status: request.status, reused: true });
    }
    if (request.status !== 'processing') throw invalid('participant_operation_not_claimed', 409);
    request.status = status; request.result = checked; request.leaseUntil = 0;
    return Object.freeze({ status: request.status, reused: false });
  }

  function cancel({ eventCode, participantId, requestId } = {}) {
    cleanupExpired();
    if (typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode) || typeof participantId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(participantId) ||
        typeof requestId !== 'string' || !/^act_[A-Fa-f0-9]{32}$/.test(requestId)) throw invalid('invalid_participant_operation_cancel');
    const request = requests.get(requestId);
    if (!request || request.eventCode !== eventCode || request.participantId !== participantId) return Object.freeze({ status: 'not_found', cancelled: false });
    if (request.status !== 'waiting_for_owner') return Object.freeze({ status: request.status, cancelled: false });
    request.status = 'cancelled'; request.result = null; request.leaseUntil = 0;
    return Object.freeze({ status: 'cancelled', cancelled: true });
  }

  function read({ eventCode, participantId, requestId } = {}) {
    cleanupExpired();
    if (typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode) || typeof participantId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(participantId) ||
        typeof requestId !== 'string' || !/^act_[A-Fa-f0-9]{32}$/.test(requestId)) throw invalid('invalid_participant_operation_status');
    const request = requests.get(requestId);
    if (!request || request.eventCode !== eventCode || request.participantId !== participantId) return null;
    return publicReceipt(request);
  }

  function getHealthSnapshot({ eventCode } = {}) {
    cleanupExpired();
    if (typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode)) throw invalid('invalid_participant_operation_health');
    let waitingCount = 0; let processingCount = 0; let leaseExpiredCount = 0; let retainedRequestCount = 0;
    for (const request of requests.values()) {
      if (request.eventCode !== eventCode) continue;
      retainedRequestCount += 1;
      if (request.status === 'waiting_for_owner') waitingCount += 1;
      if (request.status === 'processing') {
        processingCount += 1;
        if (request.leaseUntil <= clock()) leaseExpiredCount += 1;
      }
    }
    const metrics = metricsFor(eventCode);
    return Object.freeze({
      eventCode, retainedRequestCount, waitingCount, processingCount, leaseExpiredCount,
      expiredTotal: metrics.expiredTotal, rateLimitRejectsTotal: metrics.rateLimitRejectsTotal,
      queueFullRejectsTotal: metrics.queueFullRejectsTotal, acceptedTotal: metrics.acceptedTotal,
      lastRejectCode: metrics.lastRejectCode, lastRejectAt: metrics.lastRejectAt,
    });
  }

  return Object.freeze({ enqueue, claim, complete, cancel, read, getHealthSnapshot, cleanupExpired, get size() { return requests.size; } });
}
