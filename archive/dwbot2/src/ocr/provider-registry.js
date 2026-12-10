import { createReaderInput } from '../domain/reader-contract.js';

const ENGINE_OPTIONS = Object.freeze(['1', '2', '3']);
const SAFE_PROVIDER_ERROR_CODES = new Set([
  'provider_timeout', 'provider_network_error', 'provider_http_error', 'provider_invalid_json',
  'provider_response_too_large', 'provider_invalid_response', 'provider_reported_error',
  'provider_artifact_http_error', 'provider_artifact_invalid_pdf', 'provider_artifact_invalid_type',
  'provider_artifact_origin_blocked', 'provider_artifact_redirect_blocked', 'provider_artifact_too_large',
  'provider_outcome_record_failed',
]);
const SAFE_LOG_STATUSES = new Set([
  'started', 'succeeded', 'no_text', 'failed', 'timed_out', 'interrupted', 'unavailable',
  'unusable_response', 'blocked', 'uncertain',
]);

export const DEFAULT_PROVIDER_DEFINITIONS = Object.freeze([
  Object.freeze({
    id: 'ocr-space',
    displayName: 'OCR.Space',
    primary: true,
    independent: false,
    enabledByDefault: true,
    engines: ENGINE_OPTIONS,
    inputModes: Object.freeze(['multipart', 'base64', 'url']),
  }),
  Object.freeze({
    id: 'azure-document-intelligence',
    displayName: 'Azure AI Document Intelligence Read',
    primary: false,
    independent: true,
    enabledByDefault: true,
    engines: Object.freeze(['prebuilt-read']),
    inputModes: Object.freeze(['base64', 'url']),
  }),
]);

function hasRecordedConsent(authorization, expectedNoticeVersion) {
  if (!authorization || authorization.authorizedBy !== 'event-submission-service') return false;
  if (authorization.liveRequestAuthorized !== true) return false;
  if (!['eventId', 'submissionId', 'requestKey'].every((key) =>
    typeof authorization[key] === 'string' && authorization[key].trim())) return false;
  if (typeof expectedNoticeVersion !== 'string' || !expectedNoticeVersion.trim()) return false;
  if (authorization.consentNoticeVersion !== expectedNoticeVersion) return false;
  return typeof authorization.consentRecordedAt === 'string' &&
    Number.isFinite(Date.parse(authorization.consentRecordedAt));
}

function hasBudgetController(budgetLedger) {
  return typeof budgetLedger?.reserve === 'function' &&
    typeof budgetLedger?.recordOutcome === 'function' &&
    typeof budgetLedger?.markUncertain === 'function';
}

function safeErrorCode(error) {
  return SAFE_PROVIDER_ERROR_CODES.has(error?.code) ? error.code : 'provider_request_failed';
}

export function createProviderRegistry(options = {}) {
  const definitions = options.definitions || DEFAULT_PROVIDER_DEFINITIONS;
  const adapters = new Map((options.adapters || []).map((adapter) => [adapter.id, adapter]));
  const credentialStore = options.credentialStore || { hasCredential: () => false };
  const budgetLedger = options.budgetLedger || null;
  const writeLog = typeof options.logEvent === 'function'
    ? options.logEvent
    : (record) => console.info(JSON.stringify(record));
  function logProviderEvent(event, providerId, { status = null, errorCode = null, durationMs = null } = {}) {
    const provider = typeof providerId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(providerId) ? providerId : 'unknown';
    const safeStatus = SAFE_LOG_STATUSES.has(status) ? status : null;
    const record = {
      timestamp: new Date().toISOString(),
      event,
      provider,
      ...(safeStatus ? { status: safeStatus } : {}),
      ...(errorCode ? { errorCode: safeErrorCode({ code: errorCode }) } : {}),
      ...(Number.isSafeInteger(durationMs) && durationMs >= 0 ? { durationMs: Math.min(durationMs, 86_400_000) } : {}),
    };
    try { writeLog(Object.freeze(record)); } catch {}
  }
  const settings = {
    onlineProvidersEnabled: options.settings?.onlineProvidersEnabled ?? true,
    consentNoticeVersion: options.settings?.consentNoticeVersion || null,
    primaryProvider: options.settings?.primaryProvider || 'ocr-space',
    independentProvider: options.settings?.independentProvider || 'azure-document-intelligence',
    providerSettings: options.settings?.providerSettings || {},
  };

  function getDefinition(providerId) {
    const definition = definitions.find((item) => item.id === providerId);
    if (!definition) throw new Error('Unknown OCR provider.');
    return definition;
  }

  return Object.freeze({
    onlineEnabledByDefault: true,
    get onlineEnabled() { return settings.onlineProvidersEnabled; },
    readiness() {
      return definitions.map((definition) => ({
        id: definition.id,
        primary: definition.primary,
        independent: definition.independent,
        enabledByDefault: definition.enabledByDefault,
        enabled: settings.onlineProvidersEnabled && definition.enabledByDefault,
        adapterRegistered: typeof adapters.get(definition.id)?.recognize === 'function',
        credentialConfigured: Boolean(credentialStore.hasCredential?.(definition.id)),
        budgetControlConfigured: hasBudgetController(budgetLedger),
      }));
    },
    getRequestEndpoint(providerId) {
      getDefinition(providerId);
      return adapters.get(providerId)?.requestEndpoint || null;
    },
    async recognize(providerId, input, { authorization, signal } = {}) {
      const definition = getDefinition(providerId);
      if (!settings.onlineProvidersEnabled || !definition.enabledByDefault) {
        throw new Error('Online provider is not enabled in the current runtime configuration.');
      }
      if (!hasRecordedConsent(authorization, settings.consentNoticeVersion)) {
        throw new Error('Event-service authorization and matching participant consent are required before an online request.');
      }
      const adapter = adapters.get(providerId);
      if (typeof adapter?.recognize !== 'function') throw new Error('Provider adapter is not installed.');
      if (!credentialStore.hasCredential?.(providerId)) throw new Error('Provider credential is not configured in protected storage.');
      if (!hasBudgetController(budgetLedger)) {
        throw new Error('A configured provider budget ledger is required before any online request.');
      }

      const credential = await credentialStore.getCredential?.(providerId);
      if (typeof credential !== 'string' || !credential) throw new Error('Provider credential is not configured in protected storage.');
      const canonicalInput = createReaderInput(input);
      const providerSettings = settings.providerSettings[providerId] || {};
      const engine = typeof providerSettings.engine === 'string' ? providerSettings.engine :
        typeof providerSettings.model === 'string' ? providerSettings.model : null;
      if (providerId === 'ocr-space' && engine === '3' && providerSettings.engine3Capability !== 'CONFIRMED_AVAILABLE') {
        throw new Error('OCR.Space Engine 3 requires explicit account/API capability confirmation.');
      }
      let reservation;
      try {
        reservation = await budgetLedger.reserve({
          providerId,
          eventId: authorization.eventId,
          submissionId: authorization.submissionId,
          requestKey: authorization.requestKey,
          inputSha256: canonicalInput.sha256,
          engine,
        });
      } catch {
        logProviderEvent('provider_budget_reservation_failed', providerId, { status: 'blocked', errorCode: 'provider_budget_reservation_failed' });
        throw new Error('Provider budget reservation failed; no request was sent.');
      }
      if (reservation?.reserved !== true || typeof reservation.reservationId !== 'string' || !reservation.reservationId) {
        logProviderEvent('provider_budget_unavailable', providerId, { status: 'blocked' });
        throw new Error('Provider budget is unavailable or this request key was already used; no request was sent.');
      }

      let result;
      const requestStartedAt = Date.now();
      logProviderEvent('provider_request_started', providerId, { status: 'started' });
      try {
        result = await adapter.recognize(canonicalInput, {
          credential,
          settings: providerSettings,
          signal,
        });
      } catch (error) {
        const errorCode = safeErrorCode(error);
        try {
          await budgetLedger.markUncertain({
            reservationId: reservation.reservationId,
            providerId,
            submissionId: authorization.submissionId,
            outcomeCode: errorCode,
          });
        } catch {
          // Keep the reservation consumed if even the uncertainty record cannot be saved.
        }
        logProviderEvent('provider_request_failed', providerId, {
          status: errorCode === 'provider_timeout' ? 'timed_out' : 'uncertain',
          errorCode,
          durationMs: Math.max(0, Date.now() - requestStartedAt),
        });
        throw Object.assign(new Error('OCR provider request failed; sensitive error details were withheld and its charge outcome is unresolved.'), {
          code: errorCode,
        });
      }

      try {
        await budgetLedger.recordOutcome({
          reservationId: reservation.reservationId,
          providerId,
          submissionId: authorization.submissionId,
          status: result?.status || 'unusable_response',
          usage: result?.usage || null,
        });
      } catch {
        try {
          await budgetLedger.markUncertain({
            reservationId: reservation.reservationId,
            providerId,
            submissionId: authorization.submissionId,
            outcomeCode: 'provider_outcome_record_failed',
          });
        } catch {
          // Keep the reservation consumed if the final status cannot be persisted.
        }
        logProviderEvent('provider_outcome_uncertain', providerId, {
          status: 'uncertain',
          errorCode: 'provider_outcome_record_failed',
          durationMs: Math.max(0, Date.now() - requestStartedAt),
        });
        throw Object.assign(new Error('OCR provider responded, but its budget outcome could not be recorded; do not retry automatically.'), {
          code: 'provider_outcome_record_failed',
        });
      }
      const resultStatus = ['succeeded', 'no_text', 'failed', 'timed_out', 'interrupted', 'unavailable', 'unusable_response'].includes(result?.status)
        ? result.status : 'unusable_response';
      logProviderEvent('provider_request_finished', providerId, {
        status: resultStatus,
        errorCode: result?.error?.code || null,
        durationMs: Math.max(0, Date.now() - requestStartedAt),
      });
      return result;
    },
  });
}
