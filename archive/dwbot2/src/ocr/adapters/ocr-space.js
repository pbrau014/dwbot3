import { createReaderResult } from '../../domain/reader-contract.js';
import { fetchPdfArtifact, isAllowedArtifactHost } from '../provider-artifact-download.js';
import { readBoundedResponseText } from '../provider-response-body.js';

const ENDPOINT = 'https://api.ocr.space/parse/image';
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const ALLOWED_ENGINES = new Set(['1', '2', '3']);
const ENGINE_3_CAPABILITIES = new Set(['UNCONFIRMED_BY_ACCOUNT', 'CONFIRMED_AVAILABLE', 'CONFIRMED_UNAVAILABLE']);

function safeSettings(settings = {}) {
  return {
    engine: String(settings.engine || ''),
    inputMode: String(settings.inputMode || ''),
    language: typeof settings.language === 'string' ? settings.language : null,
    overlay: Boolean(settings.overlay),
    detectOrientation: Boolean(settings.detectOrientation),
    scale: Boolean(settings.scale),
    table: Boolean(settings.table),
    searchablePdf: Boolean(settings.searchablePdf),
    searchablePdfHideTextLayer: Boolean(settings.searchablePdfHideTextLayer),
  };
}

function getFileExtension(mediaType) {
  return ({ 'image/png': 'PNG', 'image/jpeg': 'JPG', 'image/gif': 'GIF', 'image/tiff': 'TIF', 'image/bmp': 'BMP', 'application/pdf': 'PDF' })[mediaType];
}

function responseUsage(raw) {
  const providerProcessingTime = raw?.ProcessingTimeInMilliseconds;
  const processingTime = typeof providerProcessingTime === 'number' ? providerProcessingTime :
    typeof providerProcessingTime === 'string' && /^\d+$/.test(providerProcessingTime) ? Number(providerProcessingTime) : NaN;
  return {
    provider: 'ocr-space',
    usageSource: 'provider_response_metadata',
    responsePageCount: Array.isArray(raw?.ParsedResults) ? raw.ParsedResults.length : null,
    providerReportedProcessingTimeMs: Number.isSafeInteger(processingTime) && processingTime >= 0 ? processingTime : null,
  };
}

function timeoutSignal(timeoutMs, signal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

async function readJsonResponse(response) {
  const text = await readBoundedResponseText(response, MAX_RESPONSE_BYTES, 'OCR.Space');
  try { return { value: JSON.parse(text), rawText: text }; }
  catch { throw Object.assign(new Error('Provider returned invalid JSON.'), { code: 'provider_invalid_json', rawResponse: text }); }
}

function failedResult(input, settings, engine, raw, rawResponse, startedAt, providerEndpoint) {
  return createReaderResult({
    input,
    readerName: 'ocr-space',
    providerEndpoint,
    providerRequestId: null,
    engine,
    version: 'OCR.Space API (account-reported)',
    status: 'failed',
    startedAt,
    finishedAt: new Date().toISOString(),
    rawText: '',
    rawResponse,
    rawResponseMediaType: 'application/json',
    structuredOutput: raw,
    settings,
    error: { code: 'provider_reported_error' },
  });
}

function unusableResult(input, settings, engine, rawResponse, startedAt, code, providerEndpoint) {
  return createReaderResult({
    input,
    readerName: 'ocr-space',
    providerEndpoint,
    providerRequestId: null,
    engine,
    version: 'OCR.Space API (account-reported)',
    status: 'unusable_response',
    startedAt,
    finishedAt: new Date().toISOString(),
    rawText: '',
    rawResponse,
    rawResponseMediaType: 'application/json',
    structuredOutput: {},
    settings,
    error: { code },
  });
}

export function createOcrSpaceAdapter(options = {}) {
  const configuredApiKey = options.apiKey;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const endpoint = options.endpoint || ENDPOINT;
  const timeoutMs = options.timeoutMs === undefined ? 30_000 : options.timeoutMs;
  const engine3Capability = options.engine3Capability || 'UNCONFIRMED_BY_ACCOUNT';
  if (!ENGINE_3_CAPABILITIES.has(engine3Capability)) {
    throw new Error('OCR.Space Engine 3 capability must be explicitly unconfirmed, confirmed available, or confirmed unavailable.');
  }
  if (typeof fetchImpl !== 'function') throw new Error('A fetch implementation is required.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120_000) {
    throw new Error('OCR.Space timeout must be between 1 and 120 seconds.');
  }
  let endpointUrl;
  try { endpointUrl = new URL(endpoint); }
  catch { throw new Error('OCR.Space endpoint must use HTTPS without credentials, query, or fragment.'); }
  if (endpointUrl.protocol !== 'https:' || endpointUrl.username || endpointUrl.password || endpointUrl.search || endpointUrl.hash) {
    throw new Error('OCR.Space endpoint must use HTTPS without credentials, query, or fragment.');
  }
  const requestEndpoint = endpointUrl.origin + endpointUrl.pathname;

  return Object.freeze({
    id: 'ocr-space',
    requestEndpoint,
    async recognize(input, context = {}) {
      const settings = safeSettings(context.settings);
      const engine = settings.engine;
      const mode = settings.inputMode;
      if (!ALLOWED_ENGINES.has(engine)) throw new Error('Select an OCR.Space engine explicitly.');
      if (engine === '3' && engine3Capability !== 'CONFIRMED_AVAILABLE') {
        throw new Error('OCR.Space Engine 3 requires explicit account/API capability confirmation.');
      }
      if (!['multipart', 'base64', 'url'].includes(mode)) throw new Error('Select an OCR.Space input mode explicitly.');
      const apiKey = context.credential || configuredApiKey; if (typeof apiKey !== 'string' || !apiKey) throw new Error('OCR.Space credential is unavailable.');
      if (!input || typeof input.artifactId !== 'string' || !Buffer.isBuffer(input.bytes)) throw new Error('OCR.Space requires canonical original image bytes.');
      if (mode === 'url' && (!context.settings?.sourceUrl ||
          context.settings?.sourceArtifactSha256 !== input.sha256 ||
          !/^https:\/\//i.test(context.settings.sourceUrl))) {
        throw new Error('OCR.Space URL mode requires an HTTPS URL and a declared matching source artifact hash for the same original artifact.');
      }

      const startedAt = new Date().toISOString();
      const form = new FormData();
      form.set('OCREngine', engine);
      if (settings.language) form.set('language', settings.language);
      form.set('isOverlayRequired', String(settings.overlay));
      form.set('detectOrientation', String(settings.detectOrientation));
      form.set('scale', String(settings.scale));
      form.set('isTable', String(settings.table));
      if (settings.searchablePdf) {
        form.set('isCreateSearchablePdf', 'true');
        form.set('isSearchablePdfHideTextLayer', String(settings.searchablePdfHideTextLayer));
      }
      if (mode === 'multipart') {
        form.set('file', new Blob([input.bytes], { type: input.mediaType }), input.filename || ('original.' + (getFileExtension(input.mediaType) || 'bin').toLowerCase()));
      } else if (mode === 'base64') {
        if (!getFileExtension(input.mediaType)) throw new Error('OCR.Space does not support this input media type.');
        form.set('base64Image', 'data:' + input.mediaType + ';base64,' + input.bytes.toString('base64'));
      } else {
        form.set('url', context.settings.sourceUrl);
      }
      if (mode !== 'url' && !getFileExtension(input.mediaType)) throw new Error('OCR.Space does not support this input media type.');

      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { apikey: apiKey },
          body: form,
          signal: timeoutSignal(timeoutMs, context.signal),
        });
      } catch (error) {
        throw Object.assign(new Error('OCR.Space request did not complete.'), {
          code: error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'provider_timeout' : 'provider_network_error',
        });
      }
      if (!response.ok) throw Object.assign(new Error('OCR.Space returned HTTP ' + response.status + '.'), { code: 'provider_http_error' });
      let raw;
      let rawResponseText;
      try {
        const responseBody = await readJsonResponse(response);
        raw = responseBody.value;
        rawResponseText = responseBody.rawText;
      } catch (error) {
        if (['provider_invalid_json', 'provider_response_too_large'].includes(error?.code)) {
          return unusableResult(input, settings, engine, error.rawResponse ?? null, startedAt, error.code, requestEndpoint);
        }
        throw error;
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.ParsedResults)) {
        return unusableResult(input, settings, engine, rawResponseText, startedAt, 'provider_invalid_response', requestEndpoint);
      }
      const parsed = raw.ParsedResults;
      const rawText = parsed.map((item) => String(item?.ParsedText || '')).filter(Boolean).join('\n');
      const errored = Boolean(raw.IsErroredOnProcessing) || parsed.some((item) => item?.FileParseExitCode !== undefined && Number(item.FileParseExitCode) !== 1);
      if (errored) return failedResult(input, settings, engine, raw, rawResponseText, startedAt, requestEndpoint);
      const geometry = parsed.map((item) => item?.TextOverlay || null).filter(Boolean);
      const confidence = geometry.flatMap((overlay) => (overlay?.Lines || []).flatMap((line) =>
        (line?.Words || []).flatMap((word) => {
          const rawConfidence = word?.Confidence;
          const numericConfidence = typeof rawConfidence === 'number' ? rawConfidence :
            typeof rawConfidence === 'string' && rawConfidence.trim() ? Number(rawConfidence) : NaN;
          return Number.isFinite(numericConfidence) ? [{
            text: String(word.WordText || ''),
            confidence: numericConfidence,
          }] : [];
        }),
      ));
      const pdfUrl = typeof raw.SearchablePDFURL === 'string' ? raw.SearchablePDFURL : null;
      const status = rawText.length ? 'succeeded' : 'no_text';
      const returnedArtifacts = [];
      const artifactPayloads = [];
      if (pdfUrl) {
        const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        let downloadStatus = 'host_not_allowlisted';
        if (settings.searchablePdf && isAllowedArtifactHost(pdfUrl, context.settings?.artifactDownloadHosts || [])) {
          try {
            const bytes = await fetchPdfArtifact({
              fetchImpl,
              url: pdfUrl,
              allowedOrigins: [new URL(pdfUrl).origin],
              signal: context.signal,
              timeoutMs,
            });
            artifactPayloads.push({ type: 'searchable_pdf', mediaType: 'application/pdf', bytes });
            downloadStatus = 'downloaded';
          } catch (error) {
            downloadStatus = error?.code || 'download_failed';
          }
        } else if (!settings.searchablePdf) {
          downloadStatus = 'not_requested';
        }
        returnedArtifacts.push({
          type: 'searchable_pdf',
          mediaType: 'application/pdf',
          providerRetention: 'temporary_link',
          linkExpiresAt: expiresAt,
          downloadStatus,
        });
      }
      return createReaderResult({
        input,
        readerName: 'ocr-space',
        providerEndpoint: requestEndpoint,
        providerRequestId: null,
        engine,
        version: 'OCR.Space API (account-reported)',
        status,
        startedAt,
        finishedAt: new Date().toISOString(),
        rawText,
        rawResponse: rawResponseText,
        rawResponseMediaType: 'application/json',
        structuredOutput: { parsedResults: parsed },
        geometry,
        confidence,
        settings,
        usage: responseUsage(raw),
        returnedArtifacts,
        artifactPayloads,
        error: status === 'no_text' ? undefined : null,
      });
    },
  });
}

