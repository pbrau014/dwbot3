import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReaderResult } from '../../domain/reader-contract.js';

const bridgePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bridges', 'local_ocr_bridge.py');
const extensions = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/tiff': '.tif', 'image/bmp': '.bmp' };
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
const RAW_RESPONSE_TEXT = Symbol('dwbotRawResponseText');

function spawnJson(executable, script, payload, { timeoutMs = 120_000, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['-B', script], { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    let bytes = 0;
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      error ? reject(error) : resolve(result);
    };
    const abort = () => {
      child.kill();
      finish(Object.assign(new Error('Local OCR was cancelled.'), { code: 'reader_cancelled' }));
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(Object.assign(new Error('Local OCR exceeded its time limit.'), { code: 'reader_timeout' }));
    }, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) {
        child.kill();
        finish(Object.assign(new Error('Local OCR response exceeded its limit.'), { code: 'reader_output_too_large' }));
      } else stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.reduce((total, part) => total + part.length, 0) < 64 * 1024) stderr.push(chunk);
    });
    child.on('error', (error) => finish(Object.assign(new Error('Local OCR runtime could not start.'), {
      code: error?.code === 'ENOENT' ? 'reader_not_installed' : 'reader_process_error',
    })));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(Object.assign(new Error('Local OCR runtime returned a failure status.'), {
          code: 'reader_process_failed',
          diagnosticType: Buffer.concat(stderr).toString('utf8').trim().slice(0, 200),
        }));
        return;
      }
      const rawResponseText = Buffer.concat(stdout).toString('utf8');
      try {
        finish(null, { [RAW_RESPONSE_TEXT]: rawResponseText, value: JSON.parse(rawResponseText) });
      } catch {
        finish(Object.assign(new Error('Local OCR runtime returned invalid JSON.'), {
          code: 'reader_invalid_response', rawResponse: rawResponseText,
        }));
      }
    });
    child.stdin.end(JSON.stringify(payload), 'utf8');
  });
}

function gather(value, { texts, confidences, geometry }) {
  if (Array.isArray(value)) {
    for (const item of value) gather(item, { texts, confidences, geometry });
    return;
  }
  if (!value || typeof value !== 'object') return;

  const textList = value.rec_texts || value.texts;
  if (Array.isArray(textList)) {
    texts.push(...textList.filter((item) => typeof item === 'string'));
    if (Array.isArray(value.rec_scores)) confidences.push(...value.rec_scores.filter(Number.isFinite));
    if (Array.isArray(value.rec_polys)) geometry.push(...value.rec_polys);
    else if (Array.isArray(value.rec_boxes)) geometry.push(...value.rec_boxes);
  }
  if (typeof value.text === 'string') {
    texts.push(value.text);
    if (Number.isFinite(value.score)) confidences.push(value.score);
    if (value.box || value.points || value.polygon) geometry.push(value.box || value.points || value.polygon);
  }
  if (typeof value.prunedResult === 'string') texts.push(value.prunedResult);
  else if (value.prunedResult && typeof value.prunedResult === 'object') gather(value.prunedResult, { texts, confidences, geometry });

  for (const [key, item] of Object.entries(value)) {
    if (['rec_texts', 'texts', 'rec_scores', 'rec_polys', 'rec_boxes', 'text', 'score', 'box', 'points', 'polygon', 'prunedResult'].includes(key)) continue;
    gather(item, { texts, confidences, geometry });
  }
}

function makeOutput(input, name, options, response, startedAt, version, rawResponseText = null) {
  const collected = { texts: [], confidences: [], geometry: [] };
  gather(response, collected);
  const rawText = collected.texts.map(String).filter((text) => text.length > 0).join('\n');
  const status = rawText ? 'succeeded' : 'no_text';
  return createReaderResult({
    input,
    readerName: name,
    engine: options.engine,
    version,
    status,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Number.isSafeInteger(response.elapsedMs) ? response.elapsedMs : Date.now() - Date.parse(startedAt),
    rawText,
    rawResponse: rawResponseText === null ? response : rawResponseText,
    rawResponseMediaType: rawResponseText === null ? undefined : 'application/json',
    structuredOutput: response,
    geometry: collected.geometry.length ? collected.geometry : null,
    confidence: collected.confidences.length ? collected.confidences : null,
    settings: options.settings,
    error: status === 'no_text' ? undefined : null,
  });
}

function unavailable(input, readerName, version, settings, errorCode) {
  return createReaderResult({
    input, readerName, version, status: 'unavailable', rawText: '', settings,
    error: { code: errorCode },
  });
}

function validatePath(value) {
  return typeof value === 'string' && value.length > 0 && !/^https?:\/\//i.test(value);
}

function createPythonReader({ id, readerName, version, options, validate, engine }) {
  return Object.freeze({
    id,
    async recognize(input, context = {}) {
      const settings = { ...options.settings, ...(context.settings || {}) };
      const executable = context.pythonExecutable || options.pythonExecutable;
      const dataDirectory = context.dataDirectory || options.dataDirectory;
      if (!executable) return unavailable(input, readerName, version, settings, 'reader_not_configured');
      if (!dataDirectory) throw new Error('A private DWBOT data directory is required for local OCR temporary files.');
      if (!extensions[input.mediaType]) return unavailable(input, readerName, version, settings, 'reader_media_type_unsupported');
      const validationError = validate(settings);
      if (validationError) return unavailable(input, readerName, version, settings, validationError);
      const startedAt = new Date().toISOString();
      const tempRoot = path.join(dataDirectory, 'tmp');
      await fs.mkdir(tempRoot, { recursive: true, mode: 0o700 });
      const tempDirectory = await fs.mkdtemp(path.join(tempRoot, id + '-'));
      const inputPath = path.join(tempDirectory, randomUUID() + extensions[input.mediaType]);
      try {
        await fs.writeFile(inputPath, input.bytes, { flag: 'wx', mode: 0o600 });
        const runner = context.runner || options.runner || spawnJson;
        let response;
        try {
          response = await runner(executable, bridgePath, {
            reader: engine,
            imagePath: inputPath,
            settings,
            inputSha256: createHash('sha256').update(input.bytes).digest('hex'),
          }, {
            timeoutMs: Number.isSafeInteger(settings.timeoutMs) ? settings.timeoutMs : 120_000,
            signal: context.signal,
          });
        } catch (error) {
          const unavailableRuntime = ['ENOENT', 'reader_not_installed'].includes(error?.code);
          const unusableResponse = error?.code === 'reader_invalid_response';
          return createReaderResult({
            input, readerName, version,
            status: unusableResponse ? 'unusable_response' : unavailableRuntime ? 'unavailable' : context.signal?.aborted ? 'interrupted' : 'failed',
            startedAt, finishedAt: new Date().toISOString(), rawText: '',
            rawResponse: typeof error?.rawResponse === 'string' ? error.rawResponse : null,
            rawResponseMediaType: typeof error?.rawResponse === 'string' ? 'application/json' : undefined,
            settings,
            error: { code: unusableResponse ? 'reader_invalid_response' : unavailableRuntime ? 'reader_not_installed' : context.signal?.aborted ? 'reader_cancelled' : error?.code || 'reader_process_error' },
          });
        }
        let rawResponseText = null;
        let structuredResponse = response;
        if (typeof response === 'string') {
          rawResponseText = response;
          try { structuredResponse = JSON.parse(rawResponseText); }
          catch {
            return createReaderResult({
              input, readerName, version, status: 'unusable_response', startedAt,
              finishedAt: new Date().toISOString(), rawText: '', rawResponse: rawResponseText,
              rawResponseMediaType: 'application/json', settings, error: { code: 'reader_invalid_response' },
            });
          }
        } else if (response && typeof response === 'object' && typeof response[RAW_RESPONSE_TEXT] === 'string') {
          rawResponseText = response[RAW_RESPONSE_TEXT];
          structuredResponse = response.value;
        }
        if (!structuredResponse || !Array.isArray(structuredResponse.results)) {
          return createReaderResult({
            input, readerName, version, status: 'unusable_response', startedAt,
            finishedAt: new Date().toISOString(), rawText: '',
            rawResponse: rawResponseText === null ? response || null : rawResponseText,
            rawResponseMediaType: rawResponseText === null ? undefined : 'application/json',
            settings, error: { code: 'reader_invalid_response' },
          });
        }
        return makeOutput(input, readerName, { engine, settings }, structuredResponse, startedAt, version, rawResponseText);
      } finally {
        await fs.rm(tempDirectory, { recursive: true, force: true });
      }
    },
  });
}

export function createPaddleOcrReader(options = {}) {
  return createPythonReader({
    id: 'paddleocr',
    readerName: 'paddleocr',
    version: options.version || null,
    engine: 'paddleocr',
    options,
    validate(settings) {
      return !validatePath(settings.textDetectionModelDir) || !validatePath(settings.textRecognitionModelDir)
        ? 'reader_model_not_configured'
        : null;
    },
  });
}

export function createOpenOcrReader(options = {}) {
  return createPythonReader({
    id: 'openocr',
    readerName: 'openocr',
    version: options.version || null,
    engine: 'openocr',
    options,
    validate(settings) {
      const backend = settings.backend || 'onnx';
      if (!['onnx', 'torch'].includes(backend) || !['mobile', 'server'].includes(settings.mode || 'mobile')) return 'reader_settings_invalid';
      if (backend === 'onnx' && (!validatePath(settings.onnxDetModelPath) || !validatePath(settings.onnxRecModelPath))) {
        return 'reader_model_not_configured';
      }
      return null;
    },
  });
}
