import fs from 'node:fs/promises';
import path from 'node:path';
import { createReaderResult } from '../../domain/reader-contract.js';

function unavailable(input, errorCode, settings = {}) {
  return createReaderResult({
    input,
    readerName: 'tesseract-js',
    status: 'unavailable',
    rawText: '',
    settings,
    error: { code: errorCode },
  });
}

function normalizeLanguages(value) {
  const languages = Array.isArray(value) ? value : [value || 'eng'];
  if (!languages.length || languages.some((item) => !/^[a-zA-Z0-9_]{3,20}$/.test(String(item)))) {
    throw new Error('Tesseract.js languages must be explicit local language identifiers.');
  }
  return languages.map(String);
}

function assertLocalPath(value, label, required = false) {
  if (!value) {
    if (required) throw Object.assign(new Error(label + ' must be configured as a local path.'), { code: 'LOCAL_READER_ASSET_MISSING' });
    return null;
  }
  const resolved = String(value);
  if (/^(https?:|\\\\|\/\/)/i.test(resolved) || !path.isAbsolute(resolved)) {
    throw new Error(label + ' must be an absolute local path, not a network path or URL.');
  }
  return resolved;
}

async function assertLocalAssetExists(value, label) {
  try {
    await fs.access(value);
    const details = await fs.stat(value);
    if (!details.isFile() && !details.isDirectory()) throw new Error('not a file or directory');
  } catch {
    throw Object.assign(new Error(label + ' is not present locally.'), { code: 'LOCAL_READER_ASSET_MISSING' });
  }
}

async function assertLocalFileExists(value, label) {
  try {
    const details = await fs.stat(value);
    if (!details.isFile()) throw new Error('not a file');
  } catch {
    throw Object.assign(new Error(label + ' is not present locally.'), { code: 'LOCAL_READER_ASSET_MISSING' });
  }
}

async function assertLocalCoreFiles(corePath) {
  const filenames = [
    'tesseract-core.wasm.js',
    'tesseract-core-simd.wasm.js',
    'tesseract-core-lstm.wasm.js',
    'tesseract-core-simd-lstm.wasm.js',
  ];
  for (const filename of filenames) {
    await assertLocalFileExists(path.join(corePath, filename), 'Tesseract.js core file');
  }
}

async function assertLanguageData(langPath, languages) {
  for (const language of languages) {
    const candidates = [
      path.join(langPath, language + '.traineddata.gz'),
      path.join(langPath, language + '.traineddata'),
    ];
    let found = false;
    for (const candidate of candidates) {
      try {
        const details = await fs.stat(candidate);
        if (details.isFile()) {
          found = true;
          break;
        }
      } catch {
        // Try the uncompressed form before reporting missing local language data.
      }
    }
    if (!found) {
      throw Object.assign(new Error('Tesseract.js language data is not installed locally.'), { code: 'LOCAL_READER_ASSET_MISSING' });
    }
  }
}

export function createTesseractJsReader(options = {}) {
  const engineLoader = options.engineLoader || (() => import('tesseract.js'));
  const validateLocalAssets = options.validateLocalAssets !== false;
  const version = options.version || null;

  return Object.freeze({
    id: 'tesseract-js',
    async recognize(input, context = {}) {
      const settings = {
        languages: normalizeLanguages(context.settings?.languages || options.languages || ['eng']),
        pageSegmentationMode: context.settings?.pageSegmentationMode ?? null,
        localLanguagePath: context.settings?.langPath || context.settings?.workerOptions?.langPath || options.langPath || options.workerOptions?.langPath || null,
      };
      let worker;
      const startedAt = new Date().toISOString();
      try {
        const workerOptions = {
          ...(options.workerOptions || {}),
          ...(context.settings?.workerOptions || {}),
        };
        workerOptions.langPath = assertLocalPath(settings.localLanguagePath, 'Tesseract.js language path', true);
        workerOptions.corePath = assertLocalPath(workerOptions.corePath, 'Tesseract.js core path', true);
        workerOptions.workerPath = assertLocalPath(workerOptions.workerPath, 'Tesseract.js worker path', true);
        if (validateLocalAssets) {
          await assertLocalAssetExists(workerOptions.langPath, 'Tesseract.js language directory');
          await assertLocalAssetExists(workerOptions.corePath, 'Tesseract.js core directory');
          await assertLocalFileExists(workerOptions.workerPath, 'Tesseract.js worker file');
          if (!(await fs.stat(workerOptions.langPath)).isDirectory() || !(await fs.stat(workerOptions.corePath)).isDirectory()) {
            throw Object.assign(new Error('Tesseract.js language and core paths must be directories.'), { code: 'LOCAL_READER_ASSET_MISSING' });
          }
          await assertLocalCoreFiles(workerOptions.corePath);
          await assertLanguageData(workerOptions.langPath, settings.languages);
        }
        const engine = await engineLoader();
        if (typeof engine.createWorker !== 'function') return unavailable(input, 'reader_dependency_missing', settings);
        worker = await engine.createWorker(settings.languages, 1, workerOptions);
        if (settings.pageSegmentationMode !== null) {
          if (!Number.isInteger(settings.pageSegmentationMode) || settings.pageSegmentationMode < 0 || settings.pageSegmentationMode > 13) {
            throw new Error('Tesseract.js page segmentation mode is invalid.');
          }
          await worker.setParameters({ tessedit_pageseg_mode: String(settings.pageSegmentationMode) });
        }
        const recognition = worker.recognize(input.bytes, {}, { blocks: true, tsv: true });
        const operation = context.signal
          ? Promise.race([
              recognition,
              new Promise((_, reject) => context.signal.addEventListener('abort', () => reject(new Error('reader_cancelled')), { once: true })),
            ])
          : recognition;
        const response = await operation;
        const data = response?.data || {};
        const rawText = typeof data.text === 'string' ? data.text : '';
        const status = rawText.length ? 'succeeded' : 'no_text';
        return createReaderResult({
          input,
          readerName: 'tesseract-js',
          engine: 'Tesseract.js worker',
          version,
          status,
          startedAt,
          finishedAt: new Date().toISOString(),
          durationMs: Date.now() - Date.parse(startedAt),
          rawText,
          rawResponse: data,
          structuredOutput: data.blocks ? { blocks: data.blocks } : {},
          geometry: data.blocks || null,
          confidence: Number.isFinite(data.confidence) ? { mean: data.confidence / 100 } : null,
          settings,
          error: status === 'no_text' ? undefined : null,
        });
      } catch (error) {
        const missingModule = error?.code === 'ERR_MODULE_NOT_FOUND' || error?.code === 'MODULE_NOT_FOUND';
        const assetsMissing = error?.code === 'LOCAL_READER_ASSET_MISSING';
        return createReaderResult({
          input,
          readerName: 'tesseract-js',
          engine: 'Tesseract.js worker',
          version,
          status: missingModule || assetsMissing ? 'unavailable' : (context.signal?.aborted ? 'interrupted' : 'failed'),
          startedAt,
          finishedAt: new Date().toISOString(),
          rawText: '',
          settings,
          error: { code: missingModule ? 'reader_dependency_missing' : assetsMissing ? 'reader_local_assets_missing' : context.signal?.aborted ? 'reader_cancelled' : 'reader_runtime_error' },
        });
      } finally {
        if (worker) await worker.terminate().catch(() => {});
      }
    },
  });
}
