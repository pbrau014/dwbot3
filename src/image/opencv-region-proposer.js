import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_MODULE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'opencv_field_isolation.py');
const SOURCE_SHA256 = '1fbe597e25d7348488b1c37969b36517bb8843261aa6c81938d52b62f72a0fb1';
const MAX_OUTPUT_BYTES = 5 * 1024 * 1024;

function runOpenCv(executable, inputBytes, { timeoutMs = 60_000, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['-B', SOURCE_MODULE], {
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    let stdoutBytes = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () => {
      child.kill();
      finish(Object.assign(new Error('OpenCV geometry analysis was cancelled.'), { code: 'geometry_cancelled' }));
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(Object.assign(new Error('OpenCV geometry analysis exceeded its time limit.'), { code: 'geometry_timeout' }));
    }, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_OUTPUT_BYTES) {
        child.kill();
        finish(Object.assign(new Error('OpenCV geometry output exceeded its limit.'), { code: 'geometry_response_too_large' }));
      } else stdout.push(chunk);
    });
    child.stderr.on('data', () => {});
    child.on('error', (error) => finish(Object.assign(new Error('OpenCV runtime could not start.'), {
      code: error?.code === 'ENOENT' ? 'geometry_runtime_not_installed' : 'geometry_process_error',
    })));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(Object.assign(new Error('OpenCV geometry runtime returned a failure status.'), {
          code: code === 3 ? 'geometry_dependency_missing' : 'geometry_process_failed',
        }));
        return;
      }
      try { finish(null, JSON.parse(Buffer.concat(stdout).toString('utf8'))); }
      catch { finish(Object.assign(new Error('OpenCV returned invalid geometry JSON.'), { code: 'geometry_invalid_response' })); }
    });
    child.stdin.end(inputBytes);
  });
}

function validateRegions(regions, width, height) {
  if (!regions || typeof regions !== 'object' || Array.isArray(regions)) {
    throw new Error('OpenCV response did not include a region map.');
  }
  const output = {};
  for (const [name, candidate] of Object.entries(regions)) {
    const rect = candidate?.rect;
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name) ||
        !Number.isSafeInteger(rect?.left) || !Number.isSafeInteger(rect?.top) ||
        !Number.isSafeInteger(rect?.width) || !Number.isSafeInteger(rect?.height) ||
        rect.left < 0 || rect.top < 0 || rect.width < 1 || rect.height < 1 ||
        rect.left + rect.width > width || rect.top + rect.height > height) {
      throw new Error('OpenCV returned a region outside the exact source image.');
    }
    output[name] = {
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      score: Number.isFinite(candidate.score) ? candidate.score : null,
      componentCount: Number.isSafeInteger(candidate.componentCount) ? candidate.componentCount : null,
      method: typeof candidate.method === 'string' ? candidate.method : null,
      isolatedFromAdjacentUi: candidate.isolatedFromAdjacentUi === true,
    };
  }
  return output;
}

export function createOpenCvRegionProposer(options = {}) {
  const executable = options.pythonExecutable || null;
  const runner = options.runner || runOpenCv;
  return Object.freeze({
    id: 'opencv-field-isolation',
    sourceSha256: SOURCE_SHA256,
    async propose(input, context = {}) {
      const inputHash = createHash('sha256').update(input?.bytes || Buffer.alloc(0)).digest('hex');
      if (!input || !Buffer.isBuffer(input.bytes) || !['image/png', 'image/jpeg'].includes(input.mediaType) ||
          inputHash !== input.sha256 || !Number.isSafeInteger(input.width) || !Number.isSafeInteger(input.height)) {
        throw new Error('OpenCV geometry requires exact canonical PNG or JPEG bytes and dimensions.');
      }
      const python = context.pythonExecutable || executable;
      if (!python) {
        return {
          sourceArtifactId: input.artifactId, sourceSha256: input.sha256,
          sourceWidth: input.width, sourceHeight: input.height, sourceModuleSha256: SOURCE_SHA256,
          status: 'unavailable', opencvVersion: null, regions: {}, preprocessing: [],
          error: { code: 'geometry_runtime_not_configured' },
        };
      }
      const startedAt = new Date().toISOString();
      const started = Date.now();
      let response;
      try {
        response = await runner(python, input.bytes, {
          timeoutMs: Number.isSafeInteger(context.timeoutMs) ? context.timeoutMs : 60_000,
          signal: context.signal,
        });
      } catch (error) {
        return {
          sourceArtifactId: input.artifactId, sourceSha256: input.sha256,
          sourceWidth: input.width, sourceHeight: input.height, sourceModuleSha256: SOURCE_SHA256,
          status: error?.code === 'geometry_dependency_missing' || error?.code === 'geometry_runtime_not_installed'
            ? 'unavailable' : context.signal?.aborted ? 'interrupted' : 'failed',
          opencvVersion: null, regions: {}, preprocessing: [],
          startedAt, finishedAt: new Date().toISOString(), elapsedMs: Date.now() - started,
          error: { code: error?.code || 'geometry_process_error' },
        };
      }
      if (response?.schemaVersion !== 1 || response.width !== input.width || response.height !== input.height) {
        return {
          sourceArtifactId: input.artifactId, sourceSha256: input.sha256,
          sourceWidth: input.width, sourceHeight: input.height, sourceModuleSha256: SOURCE_SHA256,
          status: 'unusable_response', opencvVersion: response?.opencvVersion || null,
          regions: {}, preprocessing: [],
          startedAt, finishedAt: new Date().toISOString(), elapsedMs: Date.now() - started,
          error: { code: 'geometry_source_identity_mismatch' },
        };
      }
      let regions;
      try {
        regions = validateRegions(response.regions, input.width, input.height);
      } catch {
        return {
          sourceArtifactId: input.artifactId, sourceSha256: input.sha256,
          sourceWidth: input.width, sourceHeight: input.height, sourceModuleSha256: SOURCE_SHA256,
          status: 'unusable_response', opencvVersion: String(response?.opencvVersion || 'unknown'),
          regions: {}, preprocessing: [],
          startedAt, finishedAt: new Date().toISOString(), elapsedMs: Date.now() - started,
          error: { code: 'geometry_invalid_region_response' },
        };
      }
      const status = Object.keys(regions).length ? 'succeeded' : 'no_regions';
      return {
        sourceArtifactId: input.artifactId, sourceSha256: input.sha256,
        sourceWidth: input.width, sourceHeight: input.height, sourceModuleSha256: SOURCE_SHA256,
        status, opencvVersion: String(response.opencvVersion || 'unknown'),
        regions,
        componentCountsBySeed: response.componentCountsBySeed || {},
        preprocessing: Array.isArray(response.preprocessing) ? response.preprocessing.map(String) : [],
        acceptancePolicy: String(response.acceptancePolicy || 'geometry proposals only; OCR and application validation remain authoritative'),
        startedAt, finishedAt: new Date().toISOString(),
        elapsedMs: Date.now() - started,
      };
    },
  });
}
