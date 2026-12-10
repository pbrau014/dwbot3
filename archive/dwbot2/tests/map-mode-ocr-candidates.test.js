import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReaderInput } from '../src/domain/reader-contract.js';
import { createLocalMapModeVerifier } from '../src/ocr/map-mode-verifier.js';

const bytes = Buffer.from('synthetic screenshot bytes');
const input = () => createReaderInput({
  artifactId: 'screen-artifact-1',
  sha256: createHash('sha256').update(bytes).digest('hex'),
  bytes,
  mediaType: 'image/png',
  width: 1920,
  height: 1080,
  filename: 'battle.png',
});

function makeReader(rawText, lines = []) {
  return {
    id: 'tesseract-js',
    async recognize() {
      return {
        readerName: 'tesseract-js',
        engine: 'local Tesseract.js',
        version: '6.0.1',
        status: rawText ? 'succeeded' : 'no_text',
        rawText,
        structuredOutput: { blocks: [{ paragraphs: [{ lines }] }] },
      };
    },
  };
}

const line = (text, x0 = 10, y0 = 20, confidence = 96) => ({
  text, confidence, bbox: { x0, y0, x1: x0 + 400, y1: y0 + 30 },
});

test('returns only Map and Mode candidates with exact screenshot provenance', async () => {
  const verifier = createLocalMapModeVerifier({
    reader: makeReader('Map Alpha\nRandom Battle\nCredits 1,234\nPrivate Pilot Name', [
      line('Map Alpha', 100, 90), line('Random Battle', 500, 90),
      line('Credits 1,234', 100, 900), line('Private Pilot Name', 100, 950),
    ]),
    mapLabels: ['Map Alpha', 'Map Beta'],
    modeLabels: ['Random Battle', 'Training Battle', 'Brawl'],
    modelVersion: 'eng-model-v1',
  });

  const result = await verifier.verify({
    input: input(),
    expected: { map: 'Map Alpha', mode: 'Random Battle' },
  });

  assert.equal(result.status, 'review_required');
  assert.equal(result.fields.map.status, 'candidate');
  assert.equal(result.fields.map.candidates[0].value, 'Map Alpha');
  assert.equal(result.fields.map.relationship, 'corroborates');
  assert.equal(result.fields.map.candidates[0].geometry.x0, 100);
  assert.equal(result.fields.mode.candidates[0].value, 'Random Battle');
  assert.equal(result.fields.mode.relationship, 'corroborates');
  assert.equal(result.source.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(JSON.stringify(result).includes('Credits'), false);
  assert.equal(JSON.stringify(result).includes('Private Pilot Name'), false);
  assert.equal(JSON.stringify(result).includes('rawText'), false);
});

test('preserves disagreement as a conflict and never selects a replay value', async () => {
  const verifier = createLocalMapModeVerifier({
    reader: makeReader('Map Alpha\nTraining Battle', [line('Map Alpha'), line('Training Battle')]),
    mapLabels: ['Map Alpha', 'Map Beta'],
    modeLabels: ['Random Battle', 'Training Battle'],
    modelVersion: 'eng-model-v1',
  });

  const result = await verifier.verify({
    input: input(),
    expected: { map: 'Map Beta', mode: 'Random Battle' },
  });

  assert.equal(result.fields.map.status, 'candidate');
  assert.equal(result.fields.map.relationship, 'conflicts');
  assert.equal(result.fields.map.selectedValue, undefined);
  assert.equal(result.fields.mode.relationship, 'conflicts');
  assert.equal(result.status, 'review_required');
});

test('reports multiple recognized map or mode labels as conflicting evidence', async () => {
  const verifier = createLocalMapModeVerifier({
    reader: makeReader('Map Alpha and Map Beta; Brawl or Training Battle', [
      line('Map Alpha and Map Beta'), line('Brawl or Training Battle'),
    ]),
    mapLabels: ['Map Alpha', 'Map Beta'],
    modeLabels: ['Brawl', 'Training Battle'],
    modelVersion: 'eng-model-v1',
  });

  const result = await verifier.verify({ input: input() });

  assert.equal(result.fields.map.status, 'conflicting');
  assert.deepEqual(result.fields.map.candidates.map((candidate) => candidate.value), ['Map Alpha', 'Map Beta']);
  assert.equal(result.fields.mode.status, 'conflicting');
});

test('leaves absent and unreadable Map/Mode unresolved without imputation', async () => {
  const verifier = createLocalMapModeVerifier({
    reader: makeReader('Player One\nVictory\nCredits 0', [
      line('Player One'), line('Victory'), line('Credits 0'),
    ]),
    mapLabels: ['Map Alpha'],
    modeLabels: ['Random Battle'],
    modelVersion: 'eng-model-v1',
  });

  const result = await verifier.verify({ input: input() });

  assert.equal(result.fields.map.status, 'missing');
  assert.equal(result.fields.mode.status, 'missing');
  assert.equal(result.fields.map.candidates.length, 0);
  assert.equal(result.fields.mode.candidates.length, 0);
  assert.equal(JSON.stringify(result).includes('Player One'), false);
});

test('rejects mismatched artifact hashes before invoking the local reader', async () => {
  let invoked = 0;
  const verifier = createLocalMapModeVerifier({
    reader: { id: 'tesseract-js', async recognize() { invoked += 1; return makeReader('', []).recognize(); } },
    mapLabels: ['Map Alpha'],
    modeLabels: ['Random Battle'],
    modelVersion: 'eng-model-v1',
  });

  await assert.rejects(() => verifier.verify({
    input: { ...input(), sha256: '0'.repeat(64) },
  }), /hash/i);
  assert.equal(invoked, 0);
});

test('refuses a provider reader and invalid or duplicate vocabularies', () => {
  assert.throws(() => createLocalMapModeVerifier({
    reader: { id: 'online-provider', async recognize() {} },
    mapLabels: ['Map Alpha'], modeLabels: ['Random Battle'], modelVersion: 'eng-model-v1',
  }), /local Tesseract.js/i);
  assert.throws(() => createLocalMapModeVerifier({
    reader: makeReader(''), mapLabels: ['Map Alpha', 'Map Alpha'],
    modeLabels: ['Random Battle'], modelVersion: 'eng-model-v1',
  }), /labels/i);
});

test('distinguishes successful no-text response from reader failure', async () => {
  const noTextVerifier = createLocalMapModeVerifier({
    reader: makeReader('', []),
    mapLabels: ['Map Alpha'],
    modeLabels: ['Random Battle'],
    modelVersion: 'eng-model-v1',
  });
  const noText = await noTextVerifier.verify({ input: input() });
  assert.equal(noText.status, 'unresolved');
  assert.equal(noText.fields.map.status, 'missing');
  assert.equal(noText.fields.mode.status, 'missing');
});test('suppresses case-insensitive shorter overlapping map labels on the same OCR line', async () => {
  const verifier = createLocalMapModeVerifier({
    reader: makeReader('SEA OF FORTUNE', [line('SEA OF FORTUNE')]),
    mapLabels: ['Sea', 'Sea of Fortune'],
    modeLabels: ['Random Battle'],
    modelVersion: 'eng-model-v1',
  });

  const result = await verifier.verify({ input: input() });

  assert.equal(result.fields.map.status, 'candidate');
  assert.deepEqual(result.fields.map.candidates.map((candidate) => candidate.value), ['Sea of Fortune']);
});
