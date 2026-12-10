import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createLocalMapModeScreenshotService } from '../src/application/local-map-mode-verification.js';

const bytes = Buffer.from('local screenshot fixture');
const digest = createHash('sha256').update(bytes).digest('hex');

function service(overrides = {}) {
  return createLocalMapModeScreenshotService({
    enabled: true,
    reader: {
      id: 'tesseract-js',
      async recognize(input) {
        return {
          readerName: 'tesseract-js', engine: 'local Tesseract.js', version: '6.0.1',
          status: 'succeeded', rawText: 'Map Alpha\nRandom Battle\nCredits 4000\nCaptain Name',
          structuredOutput: { blocks: [{ paragraphs: [{ lines: [
            { text: 'Map Alpha', confidence: 95, bbox: { x0: 1, y0: 2, x1: 100, y1: 20 } },
            { text: 'Random Battle', confidence: 92, bbox: { x0: 200, y0: 2, x1: 300, y1: 20 } },
            { text: 'Credits 4000', confidence: 90, bbox: { x0: 1, y0: 900, x1: 100, y1: 920 } },
            { text: 'Captain Name', confidence: 89, bbox: { x0: 1, y0: 930, x1: 100, y1: 950 } },
          ] }] }] },
        };
      },
    },
    mapLabels: ['Map Alpha', 'Map Beta'],
    modeLabels: ['Random Battle', 'Training Battle'],
    modelVersion: 'eng-fast-sha256:fixture',
    imageInspector: async () => ({ format: 'png', width: 1920, height: 1080 }),
    statFileImpl: async () => ({ isFile: () => true, size: bytes.length }),
    readFileImpl: async () => bytes,
    realpathImpl: async (value) => value,
    ...overrides,
  });
}

test('local screenshot verifier returns only Map/Mode candidates with original-byte provenance', async () => {
  const result = await service().verify({ imagePath: 'C:\\local\\battle.png', expected: { map: 'Map Alpha', mode: 'Random Battle' } });
  assert.equal(result.source.sha256, digest);
  assert.equal(result.fields.map.candidates[0].value, 'Map Alpha');
  assert.equal(result.fields.map.relationship, 'corroborates');
  assert.equal(result.fields.mode.relationship, 'corroborates');
  const output = JSON.stringify(result);
  assert.equal(output.includes('Credits'), false);
  assert.equal(output.includes('Captain Name'), false);
  assert.equal(output.includes('rawText'), false);
  assert.equal(result.source.filename, undefined);
});

test('rejects network paths and unsupported image types before OCR', async () => {
  let inspected = 0;
  const candidate = service({ imageInspector: async () => { inspected += 1; return { format: 'png', width: 1, height: 1 }; } });
  await assert.rejects(() => candidate.verify({ imagePath: '\\\\server\\share\\battle.png' }), /local path/i);
  const unsupported = service({ imageInspector: async () => { inspected += 1; return { format: 'webp', width: 1, height: 1 }; } });
  await assert.rejects(() => unsupported.verify({ imagePath: 'C:\\local\\battle.webp' }), /PNG or JPEG/i);
  assert.equal(inspected, 1);
});

test('enforces the Map/Mode exception switch and screenshot bounds', async () => {
  const disabled = service({ enabled: false });
  await assert.rejects(() => disabled.verify({ imagePath: 'C:\\local\\battle.png' }), /not enabled/i);
  const tooLarge = service({ statFileImpl: async () => ({ isFile: () => true, size: 25 * 1024 * 1024 + 1 }) });
  await assert.rejects(() => tooLarge.verify({ imagePath: 'C:\\local\\battle.png' }), /size limit/i);
});

