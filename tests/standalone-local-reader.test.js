import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { createReaderResult } from '../src/domain/reader-contract.js';
import { LOCAL_READER_IDS, createConfiguredLocalReader, parseLocalReaderArguments, readStandaloneLocalImage, runLocalReaderCli } from '../src/runtime/local-reader-cli.js';
import { syntheticPng } from './helpers/synthetic-images.js';

const png = syntheticPng(8, 6);
const sha256 = createHash('sha256').update(png).digest('hex');

function resultFor(input, readerId) {
  return createReaderResult({
    input,
    readerName: readerId,
    status: 'succeeded',
    rawText: 'synthetic result',
    version: 'fixture-version',
    durationMs: 3,
    settings: { fixture: true },
  });
}

test('standalone reader arguments require one named local reader and local input/config paths', () => {
  const imagePath = path.join(os.tmpdir(), 'screenshots', 'battle.png');
  const configPath = path.join(os.tmpdir(), 'DWBOT', 'local-readers.json');
  assert.deepEqual(parseLocalReaderArguments([
    '--reader', 'tesseract-native', '--image', imagePath, '--config', configPath,
  ]), {
    readerId: 'tesseract-native',
    imagePath,
    configPath,
    help: false,
  });
  assert.equal(parseLocalReaderArguments(['--help']).help, true);
  assert.throws(() => parseLocalReaderArguments(['--reader', 'ocr-space', '--image', 'x', '--config', 'y']), /local reader/i);
  assert.throws(() => parseLocalReaderArguments(['--reader', 'tesseract-js', '--image', 'x']), /config/i);
  assert.throws(() => parseLocalReaderArguments([
    '--reader', 'tesseract-js', '--image', 'x', '--image', 'y', '--config', 'z',
  ]), /repeated/i);
});

test('each supported local reader is individually selectable', () => {
  assert.deepEqual(LOCAL_READER_IDS, ['tesseract-js', 'tesseract-native', 'paddleocr', 'openocr']);
});

test('each local adapter factory can be selected individually without invoking an online provider', () => {
  const dataDirectory = path.join(os.tmpdir(), 'dwbot-standalone-local-data');
  for (const readerId of LOCAL_READER_IDS) {
    const reader = createConfiguredLocalReader(readerId, { localReaders: { [readerId]: {} } }, dataDirectory);
    assert.equal(reader.id, readerId);
    assert.equal(typeof reader.recognize, 'function');
  }
});

test('standalone input inspects a real synthetic image without modifying its bytes', async () => {
  let seenBytes;
  const result = await readStandaloneLocalImage({
    readerId: 'tesseract-js',
    imagePath: path.join(os.tmpdir(), 'synthetic-original.png'),
    reader: {
      id: 'tesseract-js',
      async recognize(input) {
        seenBytes = input.bytes;
        return resultFor(input, 'tesseract-js');
      },
    },
    statFileImpl: async () => ({ isFile: () => true, size: png.length }),
    readFileImpl: async () => png,
  });
  assert.deepEqual(seenBytes, png);
  assert.equal(result.inputSha256, sha256);
  assert.equal(result.inputWidth, 8);
  assert.equal(result.inputHeight, 6);
});

test('standalone input preserves the exact original bytes and hashes them before invoking one reader', async () => {
  let observedInput;
  const result = await readStandaloneLocalImage({
    readerId: 'tesseract-native',
    imagePath: path.join(os.tmpdir(), 'synthetic-battle.png'),
    reader: {
      id: 'tesseract-native',
      async recognize(input) {
        observedInput = input;
        return resultFor(input, 'tesseract-native');
      },
    },
    statFileImpl: async () => ({ isFile: () => true, size: png.length }),
    readFileImpl: async () => png,
    imageInspector: async () => ({ format: 'png', width: 8, height: 6 }),
  });
  assert.equal(observedInput.sha256, sha256);
  assert.equal(observedInput.artifactId, 'standalone-original:' + sha256);
  assert.equal(observedInput.filename, 'synthetic-battle.png');
  assert.equal(observedInput.mediaType, 'image/png');
  assert.equal(observedInput.width, 8);
  assert.equal(observedInput.height, 6);
  assert.deepEqual(observedInput.bytes, png);
  assert.equal(result.inputSha256, sha256);
  assert.equal(result.status, 'succeeded');
});

test('standalone reader rejects a mismatched reader, unsupported image, and oversized bytes before OCR', async () => {
  const reader = { id: 'tesseract-js', recognize: async () => { throw new Error('must not invoke'); } };
  await assert.rejects(readStandaloneLocalImage({
    readerId: 'openocr', imagePath: 'image.png', reader,
    statFileImpl: async () => ({ isFile: () => true, size: png.length }),
    readFileImpl: async () => png,
    imageInspector: async () => ({ format: 'png', width: 8, height: 6 }),
  }), /adapter must match/i);
  await assert.rejects(readStandaloneLocalImage({
    readerId: 'tesseract-js', imagePath: 'image.svg', reader,
    statFileImpl: async () => ({ isFile: () => true, size: png.length }),
    readFileImpl: async () => png,
    imageInspector: async () => ({ format: 'svg', width: 8, height: 6 }),
  }), /accepts PNG/i);
  await assert.rejects(readStandaloneLocalImage({
    readerId: 'tesseract-js', imagePath: 'image.png', reader, maxBytes: png.length - 1,
    statFileImpl: async () => ({ isFile: () => true, size: png.length }),
    readFileImpl: async () => png,
    imageInspector: async () => ({ format: 'png', width: 8, height: 6 }),
  }), /size limit/i);
});

test('standalone reader refuses results that claim a different input artifact or hash', async () => {
  await assert.rejects(readStandaloneLocalImage({
    readerId: 'tesseract-js',
    imagePath: path.join(os.tmpdir(), 'synthetic-battle.png'),
    reader: {
      id: 'tesseract-js',
      async recognize(input) {
        return { ...createReaderResult({ input, readerName: 'tesseract-js', status: 'succeeded', rawText: 'wrong' }), inputSha256: '0'.repeat(64) };
      },
    },
    statFileImpl: async () => ({ isFile: () => true, size: png.length }),
    readFileImpl: async () => png,
    imageInspector: async () => ({ format: 'png', width: 8, height: 6 }),
  }), /input lineage/i);
});

test('standalone reader CLI refuses OCR while the project hold is active before reading input', async () => {
  let errorText = '';
  const exitCode = await runLocalReaderCli([
    '--reader', 'tesseract-native', '--image', 'C:\\private\\held-image.png', '--config', 'C:\\private\\reader.json',
  ], {
    imageProcessingHold: true,
    stderr: { write(value) { errorText += value; } },
    stdout: { write() { throw new Error('The held CLI must not write OCR output.'); } },
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(JSON.parse(errorText), { error: { code: 'image_processing_on_hold' } });
});
