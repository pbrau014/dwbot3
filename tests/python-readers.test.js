import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReaderInput } from '../src/domain/reader-contract.js';
import { createPaddleOcrReader, createOpenOcrReader } from '../src/ocr/adapters/python-bridge.js';

function makeInput() {
  const bytes = Buffer.from('synthetic exact original image');
  return createReaderInput({
    artifactId: 'original-local', sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes, mediaType: 'image/png', width: 1280, height: 720,
  });
}

test('PaddleOCR adapter passes exact original path and retains structured words and confidence', async () => {
  let request;
  const rawResponse = '\n  { "elapsedMs": 42, "results": [{ "res": { "rec_texts": ["Damage ", "1234"], "rec_scores": [0.98, 0.91], "rec_polys": [[[1,2],[3,2],[3,4],[1,4]]] } }] } \n';
  const reader = createPaddleOcrReader({
    pythonExecutable: 'C:/python/python.exe',
    dataDirectory: 'C:/local-data',
    version: 'synthetic-paddle',
    runner: async (_python, _script, payload) => {
      request = payload;
      return rawResponse;
    },
  });
  const input = makeInput();
  const result = await reader.recognize(input, { settings: { textDetectionModelDir: 'C:/models/det', textRecognitionModelDir: 'C:/models/rec' } });
  assert.equal(request.reader, 'paddleocr');
  assert.equal(request.inputSha256, input.sha256);
  assert.equal(result.inputArtifactId, input.artifactId);
  assert.equal(result.version, 'synthetic-paddle');
  assert.equal(result.durationMs, 42);
  assert.equal(result.status, 'succeeded');
  assert.equal(result.rawText, 'Damage \n1234');
  assert.equal(result.rawResponse, rawResponse);
  assert.equal(result.rawResponseMediaType, 'application/json');
  assert.deepEqual(result.structuredOutput.results[0].res.rec_texts, ['Damage ', '1234']);
  assert.equal(result.confidence.length, 2);
  assert.equal(result.geometry.length, 1);
});

test('OpenOCR adapter requires explicitly pinned local models and passes exact original bytes to the bridge', async () => {
  const reader = createOpenOcrReader({
    pythonExecutable: 'C:/python/python.exe',
    dataDirectory: 'C:/local-data',
    version: 'synthetic-openocr',
    runner: async (_python, _script, payload) => {
      const bytes = await (await import('node:fs/promises')).readFile(payload.imagePath);
      assert.deepEqual(bytes, makeInput().bytes);
      return { elapsedMs: 5, results: [{ text: 'Player One', score: 0.9, box: [1, 2, 3, 4] }] };
    },
  });
  const missing = await reader.recognize(makeInput());
  assert.equal(missing.status, 'unavailable');
  assert.equal(missing.error.code, 'reader_model_not_configured');

  const result = await reader.recognize(makeInput(), {
    settings: { onnxDetModelPath: 'C:/models/det.onnx', onnxRecModelPath: 'C:/models/rec.onnx' },
  });
  assert.equal(result.version, 'synthetic-openocr');
  assert.equal(result.durationMs, 5);
  assert.equal(result.status, 'succeeded');
  assert.equal(result.rawText, 'Player One');
  assert.equal(result.confidence[0], 0.9);
  assert.equal(result.geometry[0][0], 1);
});

test('Python local readers report missing runtime without network fallback', async () => {
  const reader = createPaddleOcrReader({ dataDirectory: 'C:/local-data' });
  const result = await reader.recognize(makeInput(), {
    settings: { textDetectionModelDir: 'C:/models/det', textRecognitionModelDir: 'C:/models/rec' },
  });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.error.code, 'reader_not_configured');
});
