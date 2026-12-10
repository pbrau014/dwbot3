import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createReaderInput } from '../domain/reader-contract.js';
import { createWriteQueue } from '../persistence/write-queue.js';
import { writeProviderArtifact, writeReaderResponseArtifact } from '../persistence/reader-artifacts.js';

const APP_REVISION = '0.1.0';
const RESULT_STATUSES = new Set(['succeeded', 'no_text', 'failed', 'timed_out', 'interrupted', 'unavailable', 'unusable_response']);

function safeSettings(settings = {}) {
  const copy = {};
  for (const [key, value] of Object.entries(settings || {})) {
    if (/(?:api.?key|token|secret|password|authorization|credential)/i.test(key)) continue;
    if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        copy[key] = url.origin + url.pathname;
      } catch {
        copy[key] = '[redacted-url]';
      }
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      copy[key] = safeSettings(value);
    } else if (Array.isArray(value)) {
      copy[key] = value.map((item) => item && typeof item === 'object' ? safeSettings(item) : item);
    } else {
      copy[key] = value;
    }
  }
  return copy;
}

const IMAGE_OPTION_KEYS = Object.freeze([
  'detectOrientation', 'overlay', 'pageSegmentationMode', 'scale', 'searchablePdf',
  'searchablePdfHideTextLayer', 'table',
]);

function versionedSettings(settings = {}) {
  const values = safeSettings(settings);
  const imageOptions = values.imageOptions && typeof values.imageOptions === 'object' && !Array.isArray(values.imageOptions)
    ? { ...values.imageOptions }
    : {};
  const readerOptions = { ...values };
  for (const key of ['language', 'languages', 'locale', 'engine', 'model', 'imageOptions', 'readerOptions', ...IMAGE_OPTION_KEYS]) {
    delete readerOptions[key];
  }
  if (values.readerOptions && typeof values.readerOptions === 'object' && !Array.isArray(values.readerOptions)) {
    Object.assign(readerOptions, values.readerOptions);
  }
  for (const key of IMAGE_OPTION_KEYS) {
    if (Object.hasOwn(values, key)) imageOptions[key] = values[key];
  }
  return {
    schemaVersion: 1,
    language: values.language ?? values.languages ?? values.locale ?? null,
    engine: values.engine ?? null,
    model: values.model ?? null,
    imageOptions,
    readerOptions,
  };
}

function mapRunStatus(status) {
  return status === 'unusable_response' ? 'failed' : status;
}

function validateStorageKey(value) {
  return typeof value === 'string' && /^[a-z0-9/_-]+\.[a-z0-9]+$/i.test(value) &&
    !value.split('/').some((part) => part === '..' || part === '');
}

function sanitizeProviderEndpoint(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Provider endpoint is invalid.');
  let url;
  try { url = new URL(value); }
  catch { throw new Error('Provider endpoint is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Provider endpoint must use HTTPS without credentials.');
  return url.pathname === '/' ? url.origin : url.origin + url.pathname;
}

function sanitizeProviderRequestId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > 200 || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Provider request ID is invalid.');
  }
  return value;
}

function sameReaderResult(row, resultHash) {
  return row && row.output_sha256 === resultHash;
}

function computeOutputHash(result) {
  return createHash('sha256').update(JSON.stringify({
    status: result.status,
    rawText: result.rawText,
    structuredOutput: result.structuredOutput,
    geometry: result.geometry,
    confidence: result.confidence,
  }), 'utf8').digest('hex');
}

export function createReaderRunService({ opened, writeQueue = opened?.writeQueue ?? createWriteQueue() } = {}) {
  const repository = opened?.repositories?.readerRuns;
  if (!repository || !opened?.artifactsPath) throw new Error('An open DWBOT persistence context is required.');
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Persistence services must share the database write queue.');

  async function createInput(submissionId, inputArtifactId) {
    const row = repository.findInputArtifact({ submissionId, inputArtifactId });
    if (!row || row.deletionState !== 'present') throw new Error('Reader input artifact was not found or is unavailable.');
    if (!validateStorageKey(row.storageKey)) throw new Error('Reader input storage key is invalid.');
    const targetPath = path.resolve(opened.artifactsPath, ...row.storageKey.split('/'));
    const relative = path.relative(path.resolve(opened.artifactsPath), targetPath);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('Reader input path escaped local artifact storage.');
    }
    const bytes = await fs.readFile(targetPath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== row.sha256 || bytes.length !== row.byteLength) throw new Error('Reader input file does not match its registered hash and size.');
    return {
      row,
      input: createReaderInput({
        artifactId: row.artifactId,
        sha256: row.sha256,
        bytes,
        mediaType: row.mediaType,
        width: row.width,
        height: row.height,
        filename: row.sourceFilename,
      }),
    };
  }

  async function runReader({
    submissionId,
    inputArtifactId,
    readerName,
    engine = null,
    version = null,
    providerId = null,
    providerEndpoint = null,
    settings = {},
    execute,
    allowDerivativeInput = false,
  } = {}) {
    if (!submissionId || !inputArtifactId || !readerName || typeof execute !== 'function') {
      throw new Error('Reader run requires a submission, input artifact, reader identity, and executor.');
    }
    const cleanSettings = safeSettings(settings);
    const endpointUrl = providerId ? sanitizeProviderEndpoint(providerEndpoint) : null;
    if (providerId && !endpointUrl) throw new Error('Online provider runs require an attributable HTTPS endpoint.');
    const legacySettingsJson = JSON.stringify(cleanSettings);
    const settingsJson = JSON.stringify(versionedSettings(settings));
    const { row: inputRow, input } = await createInput(submissionId, inputArtifactId);
    if (!allowDerivativeInput && inputRow.artifactKind !== 'original_image') {
      throw new Error('Each selected reader must initially receive the canonical original image.');
    }
    if (allowDerivativeInput && !['original_image', 'derived_image', 'raster', 'pdf'].includes(inputRow.artifactKind)) {
      throw new Error('The selected input artifact cannot be sent to this reader.');
    }
    const originalSha256 = providerId ? repository.findOriginalImageHash({ submissionId, inputArtifactId }) : null;
    if (providerId && !originalSha256) throw new Error('Provider input must retain a link to its canonical original image.');
    const inputMode = settings.inputMode || (providerId === 'azure-document-intelligence' ? 'base64' : null);
    const uploadSha256 = providerId && ['multipart', 'base64'].includes(inputMode) ? input.sha256 : null;
    const runId = randomUUID();
    const requestId = providerId ? randomUUID() : null;
    const startedAt = new Date().toISOString();

    const startRecord = await writeQueue.run(() => repository.startRun({
      run: { runId, submissionId, inputArtifactId, readerName, engine, version, settingsJson, startedAt },
      legacySettingsJson,
      providerRequest: providerId ? {
        requestId, providerId, engine, settingsJson, endpointUrl,
        inputSha256: input.sha256, originalSha256, uploadSha256,
      } : null,
    }));

    if (startRecord.reused) {
      return {
        reused: true,
        runId: startRecord.runId,
        requestId: startRecord.requestId,
        providerRequestId: startRecord.providerRequestId,
        result: decodeReaderResult(startRecord.result),
      };
    }

    let result;
    let externalProviderRequestId = null;
    try {
      result = await execute(input);
      if (!RESULT_STATUSES.has(result?.status) || result.inputArtifactId !== input.artifactId || result.inputSha256 !== input.sha256) {
        throw Object.assign(new Error('Reader result did not preserve its exact source artifact identity.'), { code: 'reader_result_contract_violation' });
      }
      if (providerId) externalProviderRequestId = sanitizeProviderRequestId(result.providerRequestId);
    } catch (error) {
      const status = error?.code === 'provider_timeout' || error?.code === 'reader_timeout'
        ? 'timed_out' : error?.code === 'reader_cancelled' ? 'interrupted' : 'failed';
      try { externalProviderRequestId = providerId ? sanitizeProviderRequestId(error?.providerRequestId) : null; }
      catch { externalProviderRequestId = null; }
      await writeQueue.run(() => {
        const finishedAt = new Date().toISOString();
        repository.markOutcomeFailure({
          runId, requestId, status, finishedAt,
          errorSummary: String(error?.code || 'reader_error').slice(0, 80),
          providerRequestId: externalProviderRequestId,
        });
      });
      return { reused: false, runId, requestId, providerRequestId: externalProviderRequestId, status, errorCode: String(error?.code || 'reader_error') };
    }

    const outputSha256 = computeOutputHash(result);
    const rawArtifactValue = result.rawResponse === null ? result.rawText : result.rawResponse;
    const rawArtifactMediaType = result.rawResponseMediaType ||
      (Buffer.isBuffer(rawArtifactValue) ? 'application/octet-stream' :
        typeof rawArtifactValue === 'string' ? 'text/plain' : 'application/json');
    const rawArtifact = await writeReaderResponseArtifact(opened, runId, rawArtifactValue, rawArtifactMediaType);
    const providerArtifacts = [];
    try {
      if (result.artifactPayloads?.length && !providerId) {
        throw new Error('Only an identified provider request may return provider artifacts.');
      }
      for (const payload of result.artifactPayloads || []) {
        providerArtifacts.push(await writeProviderArtifact(opened, runId, payload));
      }
      await writeQueue.run(() => {
        const finishedAt = result.finishedAt || new Date().toISOString();
        const runStatus = mapRunStatus(result.status);
        repository.completeRun({
          runId, submissionId, inputArtifactId, requestId, providerId,
          rawArtifact, providerArtifacts, result, outputSha256, runStatus,
          finishedAt, providerRequestId: externalProviderRequestId, sourceRevision: APP_REVISION,
        });
      });
    } catch (error) {
      await rawArtifact.cleanup();
      await Promise.all(providerArtifacts.map((artifact) => artifact.cleanup()));
      throw error;
    }

    return {
      reused: false,
      runId,
      requestId,
      providerRequestId: providerId ? externalProviderRequestId : null,
      status: result.status,
      result,
      outputSha256,
      responseArtifactId: rawArtifact.artifactId,
      returnedArtifactIds: providerArtifacts.map((artifact) => artifact.artifactId),
    };
  }

  return Object.freeze({ runReader, get pendingWrites() { return writeQueue.pending; } });
}

function decodeReaderResult(row) {
  return {
    resultId: row.result_id,
    runId: row.run_id,
    rawText: row.raw_text,
    structuredOutput: JSON.parse(row.structured_output_json),
    confidence: row.confidence_metadata_json ? JSON.parse(row.confidence_metadata_json) : null,
    geometry: row.geometry_json ? JSON.parse(row.geometry_json) : null,
    status: row.result_status,
    outputSha256: row.output_sha256,
  };
}

