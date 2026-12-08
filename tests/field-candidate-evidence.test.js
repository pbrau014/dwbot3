import test from 'node:test';
import assert from 'node:assert/strict';
import { attachCandidateSourceEvidence } from '../src/domain/field-candidate-evidence.js';

function candidate(rawTextSpan) {
  return { fieldName: 'player', rawTextSpan, normalizedValue: 'Synthetic Pilot', confidence: null, geometry: null };
}

test('maps an OCR.Space candidate to one exact overlay line and keeps raw word confidence', () => {
  const words = [
    { WordText: 'Player:', Left: 10, Top: 20, Width: 40, Height: 8, Confidence: 91 },
    { WordText: 'Synthetic', Left: 55, Top: 20, Width: 60, Height: 8, Confidence: 95 },
    { WordText: 'Pilot', Left: 120, Top: 20, Width: 30, Height: 8, Confidence: 89 },
  ];
  const [mapped] = attachCandidateSourceEvidence([candidate('Player: Synthetic Pilot')], {
    resultId: 'result-ocr-space',
    structuredOutput: { parsedResults: [{ TextOverlay: { Lines: [{ LineText: 'Player: Synthetic Pilot', Words: words }] } }] },
  });

  assert.equal(mapped.geometry.sourceResultId, 'result-ocr-space');
  assert.equal(mapped.geometry.sourceFormat, 'ocr-space-text-overlay-line');
  assert.equal(mapped.geometry.coordinateSpace, 'reader_input');
  assert.deepEqual(mapped.geometry.sourceLine.Words, words);
  assert.equal(mapped.confidence, null);
});

test('maps an Azure candidate to the exact page line without deriving field confidence', () => {
  const line = { content: 'Credits: 1,234', polygon: [10, 20, 100, 20, 100, 40, 10, 40] };
  const [mapped] = attachCandidateSourceEvidence([candidate('Credits: 1,234')], {
    resultId: 'result-azure',
    structuredOutput: { pages: [{ pageNumber: 2, lines: [line], words: [{ content: '1,234', confidence: 0.94 }] }] },
  });

  assert.equal(mapped.geometry.sourceFormat, 'azure-document-intelligence-page-line');
  assert.deepEqual(mapped.geometry.sourceLine, { pageNumber: 2, line });
  assert.equal(mapped.confidence, null);
});

test('maps a Tesseract.js candidate to its exact line record', () => {
  const line = { text: 'Map: Hotspot', bbox: { x0: 10, y0: 12, x1: 100, y1: 24 }, words: [{ text: 'Map:' }, { text: 'Hotspot' }] };
  const [mapped] = attachCandidateSourceEvidence([candidate('Map: Hotspot')], {
    resultId: 'result-tesseract-js',
    structuredOutput: { blocks: [{ paragraphs: [{ lines: [line] }] }] },
  });

  assert.equal(mapped.geometry.sourceFormat, 'tesseract-js-line');
  assert.equal(mapped.geometry.sourceLine, line);
});

test('maps aligned Python OCR text, polygon, and normalized confidence as source line evidence', () => {
  const polygon = [[10, 20], [100, 20], [100, 40], [10, 40]];
  const [mapped] = attachCandidateSourceEvidence([candidate('Damage: 1234')], {
    resultId: 'result-paddle',
    structuredOutput: { results: [{ res: { rec_texts: ['Damage: 1234'], rec_polys: [polygon], rec_scores: [0.93] } }] },
  });

  assert.equal(mapped.geometry.sourceFormat, 'python-reader-recognition-line');
  assert.deepEqual(mapped.geometry.sourceLine.polygon, polygon);
  assert.equal(mapped.confidence, 0.93);
});

test('maps OpenOCR text boxes and declines ambiguous or unsupported source mappings', () => {
  const [mapped] = attachCandidateSourceEvidence([candidate('Map: Hotspot')], {
    resultId: 'result-openocr',
    structuredOutput: { results: [{ text: 'Map: Hotspot', score: 0.9, box: [10, 20, 100, 40] }] },
  });
  assert.equal(mapped.geometry.sourceFormat, 'python-reader-text-box');
  assert.equal(mapped.confidence, 0.9);

  const [ambiguous] = attachCandidateSourceEvidence([candidate('Player: Synthetic Pilot')], {
    resultId: 'result-ambiguous',
    structuredOutput: { parsedResults: [{ TextOverlay: { Lines: [
      { LineText: 'Player: Synthetic Pilot', Words: [{ WordText: 'first', Left: 1 }] },
      { LineText: 'Player: Synthetic Pilot', Words: [{ WordText: 'second', Left: 2 }] },
    ] } }] },
  });
  const [unsupported] = attachCandidateSourceEvidence([candidate('Player: Synthetic Pilot')], {
    resultId: 'result-unsupported',
    structuredOutput: { text: 'Player: Synthetic Pilot', opaqueGeometry: [{ x: 1, y: 2 }] },
  });
  assert.equal(ambiguous.geometry, null);
  assert.equal(unsupported.geometry, null);
});

test('declines a candidate mapping when the source line list reaches its safety bound', () => {
  const lines = Array.from({ length: 10_001 }, (_, index) => ({
    LineText: index === 0 || index === 10_000 ? 'Player: Synthetic Pilot' : 'Other: Value ' + index,
    Words: [{ WordText: 'Synthetic', Left: index, Top: 1, Width: 2, Height: 3 }],
  }));
  const [mapped] = attachCandidateSourceEvidence([candidate('Player: Synthetic Pilot')], {
    resultId: 'result-bounded',
    structuredOutput: { parsedResults: [{ TextOverlay: { Lines: lines } }] },
  });

  assert.equal(mapped.geometry, null);
});
