import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReaderInput } from '../src/domain/reader-contract.js';
import { createTesseractJsReader } from '../src/ocr/adapters/tesseract-js.js';
import { createNativeTesseractReader } from '../src/ocr/adapters/native-tesseract.js';

function makeInput() {
  const bytes = Buffer.from('synthetic exact original image');
  return createReaderInput({
    artifactId: 'original-a', sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes, mediaType: 'image/png', width: 1280, height: 720, filename: 'pilot.png',
  });
}

test('Tesseract.js reader receives exact original bytes and retains text, blocks, and geometry using local assets', async () => {
  const input = makeInput();
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-tesseract-'));
  const langPath = path.join(root, 'tessdata');
  const corePath = path.join(root, 'core');
  const workerPath = path.join(root, 'worker.js');
  await Promise.all([
    mkdir(langPath),
    mkdir(corePath),
    writeFile(workerPath, 'synthetic worker asset'),
  ]);
  await writeFile(path.join(langPath, 'eng.traineddata.gz'), 'synthetic language asset');
  await Promise.all([
    writeFile(path.join(corePath, 'tesseract-core.wasm.js'), 'synthetic core'),
    writeFile(path.join(corePath, 'tesseract-core-simd.wasm.js'), 'synthetic core'),
    writeFile(path.join(corePath, 'tesseract-core-lstm.wasm.js'), 'synthetic core'),
    writeFile(path.join(corePath, 'tesseract-core-simd-lstm.wasm.js'), 'synthetic core'),
  ]);
  let workerInput;
  let terminated = false;
  try {
    const reader = createTesseractJsReader({
      version: 'synthetic-7',
      engineLoader: async () => ({
        createWorker: async (languages, _oem, workerOptions) => ({
          recognize: async (bytes, _recognitionOptions, outputOptions) => {
            workerInput = { bytes: Buffer.from(bytes), languages, workerOptions, outputOptions };
            return { data: { text: 'Synthetic result', blocks: [{ text: 'Synthetic result', bbox: { x0: 1, y0: 2, x1: 100, y1: 20 } }], confidence: 94 } };
          },
          terminate: async () => { terminated = true; },
        }),
      }),
    });
    const result = await reader.recognize(input, {
      settings: { languages: ['eng'], workerOptions: { langPath, corePath, workerPath } },
    });
    assert.deepEqual(workerInput.bytes, input.bytes);
    assert.equal(workerInput.languages[0], 'eng');
    assert.equal(workerInput.workerOptions.workerPath, workerPath);
    assert.deepEqual(workerInput.outputOptions, { blocks: true, tsv: true });
    assert.equal(result.rawText, 'Synthetic result');
    assert.equal(result.geometry[0].bbox.x0, 1);
    assert.deepEqual(result.confidence, { mean: 0.94 });
    assert.equal(result.version, 'synthetic-7');
    assert.ok(Number.isSafeInteger(result.durationMs) && result.durationMs >= 0);
    assert.equal(result.inputSha256, input.sha256);
    assert.equal(terminated, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Tesseract.js refuses missing local assets without downloading a worker or language model', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-missing-local-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let engineLoaded = false;
  const reader = createTesseractJsReader({
    version: 'synthetic-7',
    engineLoader: async () => { engineLoaded = true; return {}; },
  });
  const result = await reader.recognize(makeInput(), {
    settings: { workerOptions: { langPath: path.join(root, 'tessdata'), corePath: path.join(root, 'core'), workerPath: path.join(root, 'worker.js') } },
  });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.version, 'synthetic-7');
  assert.equal(result.error.code, 'reader_local_assets_missing');
  assert.equal(engineLoaded, false);
});

test('native Tesseract reader writes the original bytes to a private temp file and retains TSV geometry', async () => {
  const input = makeInput();
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'dwbot-native-tesseract-'));
  let invocation;
  const rawTsv = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n' +
    '5\t1\t1\t1\t1\t1\t10\t20\t30\t12\t95.0\tDamage\n' +
    '5\t1\t1\t1\t1\t2\t45\t20\t40\t12\t91.0\t1234\n';
  const reader = createNativeTesseractReader({
    executable: 'C:/tools/tesseract.exe',
    dataDirectory: 'C:/local-data',
    version: '5.5.4',
    runner: async (executable, args) => {
      invocation = { executable, args, inputBytes: await (await import('node:fs/promises')).readFile(args[0]) };
      return {
        stdout: rawTsv,
        stderr: '',
        code: 0,
      };
    },
  });
  try {
    const result = await reader.recognize(input, { dataDirectory, settings: { language: 'eng', psm: 6 } });
    assert.deepEqual(invocation.inputBytes, input.bytes);
    assert.equal(invocation.executable, 'C:/tools/tesseract.exe');
    assert.equal(invocation.args.at(-1), 'tsv');
    assert.equal(result.rawText, 'Damage 1234');
    assert.equal(result.rawResponse, rawTsv);
    assert.equal(result.rawResponseMediaType, 'text/tab-separated-values');
    assert.equal(result.version, '5.5.4');
    assert.ok(Number.isSafeInteger(result.durationMs) && result.durationMs >= 0);
    assert.equal(result.geometry.length, 2);
    assert.equal(result.confidence[0].confidence, 0.95);
    assert.equal(result.inputSha256, input.sha256);
  } finally { await rm(dataDirectory, { recursive: true, force: true }); }
});

test('native Tesseract unavailable executable returns an attributable unavailable result', async () => {
  const reader = createNativeTesseractReader({ executable: null, dataDirectory: 'C:/local-data', version: 'synthetic-5' });
  const result = await reader.recognize(makeInput());
  assert.equal(result.status, 'unavailable');
  assert.equal(result.version, 'synthetic-5');
  assert.equal(result.error.code, 'reader_not_configured');
});
