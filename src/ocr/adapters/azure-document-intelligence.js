import { createReaderResult } from '../../domain/reader-contract.js';
import { fetchPdfArtifact } from '../provider-artifact-download.js';
import { readBoundedResponseText } from '../provider-response-body.js';

const DEFAULT_API_VERSION = '2024-11-30';
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

function timeoutSignal(timeoutMs, signal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

function retryAfterDelayMs(response, now = Date.now()) {
  const value = response.headers.get('retry-after');
  if (value !== null && value.trim()) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.max(2000, Math.ceil(seconds * 1000));
    const retryAt = Date.parse(value);
    if (Number.isFinite(retryAt)) return Math.max(2000, retryAt - now);
  }
  return 2000;
}

function waitForPollDelay(delayMs, signal) {
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(Object.assign(new Error('Azure polling was cancelled.'), { name: 'AbortError' }));
    const timer = setTimeout(() => finish(), delayMs);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

function assertEndpoint(endpoint) {
  const parsed = new URL(endpoint);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Azure Document Intelligence endpoint must be an HTTPS origin without credentials, query, or fragment.');
  }
  return parsed.origin;
}

function providerOperationId(operationLocation, origin) {
  if (!operationLocation || !origin) return null;
  try {
    const operationUrl = new URL(operationLocation);
    const match = operationUrl.pathname.match(/\/analyzeResults\/([^/]+)$/i);
    if (operationUrl.origin === origin && operationUrl.protocol === 'https:' && match) {
      return decodeURIComponent(match[1]);
    }
  } catch {}
  return null;
}

async function readJsonResponse(response) {
  const text = await readBoundedResponseText(response, MAX_RESPONSE_BYTES, 'Azure');
  try { return { value: text ? JSON.parse(text) : {}, rawText: text }; }
  catch { throw Object.assign(new Error('Azure returned invalid JSON.'), { code: 'provider_invalid_json', rawResponse: text }); }
}

function collectConfidence(analyzeResult) {
  return (analyzeResult?.pages || []).map((page) => ({
    pageNumber: page.pageNumber,
    words: (page.words || []).map((word) => ({
      text: String(word.content || ''),
      confidence: Number.isFinite(word.confidence) ? word.confidence : null,
    })),
  }));
}

async function makeResult(input, {
  raw, settings, startedAt, status = 'succeeded', error = null,
  rawResponse = null,
  operationLocation = null, origin, credential, fetchImpl, signal, timeoutMs,
}) {
  const hasAnalyzeResult = Boolean(raw?.analyzeResult && typeof raw.analyzeResult === 'object' && !Array.isArray(raw.analyzeResult));
  const analyzeResult = hasAnalyzeResult ? raw.analyzeResult : {};
  const rawText = String(analyzeResult.content || '');
  const state = status === 'succeeded'
    ? hasAnalyzeResult ? rawText.length === 0 ? 'no_text' : 'succeeded' : 'unusable_response'
    : status;
  const resultError = state === 'unusable_response' ? error || { code: 'provider_invalid_response' } : error;
  const providerRequestId = providerOperationId(operationLocation, origin);
  const returnedArtifacts = [];
  const artifactPayloads = [];
  if (status === 'succeeded' && settings.outputs.includes('pdf')) {
    let downloadStatus = 'result_id_unavailable';
    if (operationLocation) {
      const resultUrl = new URL(operationLocation);
      const resultMatch = resultUrl.pathname.match(/\/documentModels\/([^/]+)\/analyzeResults\/([0-9a-f-]{36})$/i);
      if (resultUrl.origin === origin && resultMatch && decodeURIComponent(resultMatch[1]) === settings.model) {
        const pdfUrl = new URL(
          '/documentintelligence/documentModels/' + encodeURIComponent(settings.model) +
          '/analyzeResults/' + encodeURIComponent(resultMatch[2]) + '/pdf', origin,
        );
        pdfUrl.searchParams.set('api-version', settings.apiVersion);
        try {
          const bytes = await fetchPdfArtifact({
            fetchImpl,
            url: pdfUrl,
            allowedOrigins: [origin],
            headers: { 'Ocp-Apim-Subscription-Key': credential },
            signal,
            timeoutMs,
          });
          artifactPayloads.push({ type: 'searchable_pdf', mediaType: 'application/pdf', bytes });
          downloadStatus = 'downloaded';
        } catch (downloadError) {
          downloadStatus = downloadError?.code || 'download_failed';
        }
      }
    }
    returnedArtifacts.push({ type: 'searchable_pdf', mediaType: 'application/pdf', downloadStatus });
  }
  return createReaderResult({
    input,
    readerName: 'azure-document-intelligence',
    providerEndpoint: origin || null,
    providerRequestId,
    engine: settings.model,
    version: '2024-11-30',
    status: state,
    startedAt,
    finishedAt: new Date().toISOString(),
    rawText,
    rawResponse,
    rawResponseMediaType: 'application/json',
    structuredOutput: analyzeResult,
    geometry: analyzeResult.pages || [],
    confidence: collectConfidence(analyzeResult),
    settings: { ...settings },
    usage: {
      provider: 'azure-document-intelligence',
      usageSource: 'analyze_result_response',
      responsePageCount: Array.isArray(analyzeResult.pages) ? analyzeResult.pages.length : null,
    },
    returnedArtifacts,
    artifactPayloads,
    error: state === 'succeeded' || state === 'no_text' ? undefined : resultError,
  });
}

export function createAzureDocumentIntelligenceAdapter(options = {}) {
  const endpoint = options.endpoint;
  const configuredApiKey = options.apiKey;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const apiVersion = options.apiVersion || DEFAULT_API_VERSION;
  const waitImpl = options.waitImpl || waitForPollDelay;
  if (typeof endpoint !== 'string' || !endpoint) throw new Error('Azure Document Intelligence endpoint is required.');
  const origin = assertEndpoint(endpoint);
  if (typeof fetchImpl !== 'function') throw new Error('A fetch implementation is required.');

  return Object.freeze({
    id: 'azure-document-intelligence',
    requestEndpoint: origin,
    async recognize(input, context = {}) {
      if (!input || typeof input.artifactId !== 'string' || !Buffer.isBuffer(input.bytes)) {
        throw new Error('Azure Document Intelligence requires canonical original bytes.');
      }
      const apiKey = context.credential || configuredApiKey; if (typeof apiKey !== 'string' || !apiKey) throw new Error('Azure Document Intelligence credential is unavailable.');
      if (!['image/png', 'image/jpeg', 'image/tiff', 'image/bmp', 'application/pdf'].includes(input.mediaType)) {
        throw new Error('Azure Document Intelligence does not support this input media type.');
      }
      const settings = {
        model: String(context.settings?.model || 'prebuilt-read'),
        inputMode: String(context.settings?.inputMode || 'base64'),
        locale: typeof context.settings?.locale === 'string' ? context.settings.locale : 'en-US',
        apiVersion: String(context.settings?.apiVersion || apiVersion),
        pages: typeof context.settings?.pages === 'string' ? context.settings.pages : null,
        stringIndexType: typeof context.settings?.stringIndexType === 'string' ? context.settings.stringIndexType : null,
        outputContentFormat: typeof context.settings?.outputContentFormat === 'string' ? context.settings.outputContentFormat : null,
        features: Array.isArray(context.settings?.features) ? context.settings.features.map(String) : [],
        queryFields: Array.isArray(context.settings?.queryFields) ? context.settings.queryFields.map(String) : [],
        outputs: Array.isArray(context.settings?.outputs) ? context.settings.outputs.map(String) : [],
      };
      if (!/^[A-Za-z0-9][A-Za-z0-9._~-]{1,63}$/.test(settings.model)) throw new Error('Azure model identifier is invalid.');
      if (!['base64', 'url'].includes(settings.inputMode)) throw new Error('Select an Azure input mode explicitly.');
      if (settings.pages && !/^\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*$/.test(settings.pages)) throw new Error('Azure page selection is invalid.');
      if (settings.features.some((item) => !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(item)) ||
          settings.outputs.some((item) => !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(item)) ||
          settings.queryFields.some((item) => !/^[A-Za-z][A-Za-z0-9 _.-]{0,63}$/.test(item))) {
        throw new Error('Azure feature, output, or query-field option is invalid.');
      }
      if (settings.inputMode === 'url' && (!/^https:\/\//i.test(String(context.settings?.sourceUrl || '')) ||
          context.settings?.sourceArtifactSha256 !== input.sha256)) {
        throw new Error('Azure URL mode requires an HTTPS URL and a declared matching source artifact hash.');
      }
      const timeoutMs = Number.isSafeInteger(context.settings?.timeoutMs) ? context.settings.timeoutMs : 30_000;
      if (timeoutMs < 1000 || timeoutMs > 120_000) throw new Error('Azure timeout must be between 1 and 120 seconds.');
      const startedAt = new Date().toISOString();
      const url = new URL('/documentintelligence/documentModels/' + encodeURIComponent(settings.model) + ':analyze', origin);
      url.searchParams.set('_overload', 'analyzeDocument');
      url.searchParams.set('api-version', settings.apiVersion);
      if (settings.locale) url.searchParams.set('locale', settings.locale);
      if (settings.pages) url.searchParams.set('pages', settings.pages);
      if (settings.stringIndexType) url.searchParams.set('stringIndexType', settings.stringIndexType);
      if (settings.outputContentFormat) url.searchParams.set('outputContentFormat', settings.outputContentFormat);
      if (settings.features.length) url.searchParams.set('features', settings.features.join(','));
      if (settings.queryFields.length) url.searchParams.set('queryFields', settings.queryFields.join(','));
      if (settings.outputs.length) url.searchParams.set('output', settings.outputs.join(','));

      let first;
      try {
        first = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'Ocp-Apim-Subscription-Key': apiKey,
          },
          body: JSON.stringify(settings.inputMode === 'base64'
            ? { base64Source: input.bytes.toString('base64') }
            : { urlSource: context.settings.sourceUrl }),
          signal: timeoutSignal(timeoutMs, context.signal),
        });
      } catch (error) {
        throw Object.assign(new Error('Azure analysis request did not complete.'), {
          code: error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'provider_timeout' : 'provider_network_error',
        });
      }
      if (![200, 201, 202].includes(first.status)) {
        throw Object.assign(new Error('Azure returned HTTP ' + first.status + '.'), { code: 'provider_http_error' });
      }

      let raw;
      let rawResponse;
      if (first.status === 202) {
        const operationLocation = first.headers.get('operation-location');
        if (!operationLocation) return await makeResult(input, {
          raw: null, settings, startedAt, origin, status: 'unusable_response', error: { code: 'provider_invalid_response' },
        });
        let operationUrl;
        try { operationUrl = new URL(operationLocation); }
        catch { return await makeResult(input, { raw: null, settings, startedAt, origin, status: 'unusable_response', error: { code: 'provider_invalid_response' } }); }
        if (operationUrl.origin !== origin || operationUrl.protocol !== 'https:') {
          return await makeResult(input, {
            raw: null, settings, startedAt, origin, status: 'unusable_response', error: { code: 'provider_invalid_response' },
          });
        }
        const providerId = providerOperationId(operationUrl.href, origin);
        try {
          const deadline = Date.now() + timeoutMs;
          let attempts = 0;
          let nextPollDelayMs = retryAfterDelayMs(first);
          while (Date.now() < deadline && attempts < 120) {
            if (Date.now() + nextPollDelayMs >= deadline) break;
            attempts += 1;
            await waitImpl(nextPollDelayMs, context.signal);
            let poll;
            try {
              poll = await fetchImpl(operationUrl, {
                method: 'GET',
                headers: { 'Ocp-Apim-Subscription-Key': apiKey },
                signal: timeoutSignal(Math.max(1000, deadline - Date.now()), context.signal),
              });
            } catch (error) {
              throw Object.assign(new Error('Azure result polling did not complete.'), {
                code: error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'provider_timeout' : 'provider_network_error',
              });
            }
            if (poll.status === 429) {
              nextPollDelayMs = retryAfterDelayMs(poll);
              continue;
            }
            if (!poll.ok) throw Object.assign(new Error('Azure returned HTTP ' + poll.status + ' while polling.'), { code: 'provider_http_error' });
            try {
              const responseBody = await readJsonResponse(poll);
              raw = responseBody.value;
              rawResponse = responseBody.rawText;
            } catch (error) {
              if (['provider_invalid_json', 'provider_response_too_large'].includes(error?.code)) {
                return await makeResult(input, {
                  raw: null, rawResponse: error.rawResponse ?? null, settings, startedAt, operationLocation: operationUrl.href,
                  origin, status: 'unusable_response', error: { code: error.code },
                });
              }
              throw error;
            }
            const state = String(raw?.status || '').toLowerCase();
            if (state === 'succeeded') return await makeResult(input, {
              raw, rawResponse, settings, startedAt, operationLocation: operationUrl.href, origin,
              credential: apiKey, fetchImpl, signal: context.signal, timeoutMs,
            });
            if (state === 'failed') return await makeResult(input, {
              raw, rawResponse, settings, startedAt, operationLocation: operationUrl.href, origin,
              status: 'failed', error: { code: 'provider_reported_error' },
            });
            if (!['notstarted', 'running'].includes(state)) {
              return await makeResult(input, {
                raw, rawResponse, settings, startedAt, operationLocation: operationUrl.href, origin,
                status: 'unusable_response', error: { code: 'provider_invalid_response' },
              });
            }
            nextPollDelayMs = retryAfterDelayMs(poll);
          }
          throw Object.assign(new Error('Azure analysis exceeded the configured timeout.'), { code: 'provider_timeout' });
        } catch (error) {
          if (providerId) {
            const safeError = error instanceof Error ? error : new Error('Azure provider operation failed.');
            safeError.providerRequestId = providerId;
            throw safeError;
          }
          throw error;
        }
      }

      try {
        const responseBody = await readJsonResponse(first);
        raw = responseBody.value;
        rawResponse = responseBody.rawText;
      } catch (error) {
        if (['provider_invalid_json', 'provider_response_too_large'].includes(error?.code)) {
          return await makeResult(input, {
            raw: null, rawResponse: error.rawResponse ?? null, settings, startedAt, origin,
            status: 'unusable_response', error: { code: error.code },
          });
        }
        throw error;
      }
      if (String(raw?.status || '').toLowerCase() === 'failed') {
        return await makeResult(input, { raw, rawResponse, settings, startedAt, origin, status: 'failed', error: { code: 'provider_reported_error' } });
      }
      return await makeResult(input, { raw, rawResponse, settings, startedAt, origin });
    },
  });
}

