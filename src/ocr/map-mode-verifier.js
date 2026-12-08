import { createHash } from 'node:crypto';

const MAP_MODE_READER_ID = 'tesseract-js';
const MAX_RAW_TEXT_BYTES = 256 * 1024;
const MAX_LABELS_PER_FIELD = 500;
const MAX_LABEL_LENGTH = 120;
const MAX_LINES = 4000;

function requiredText(value, label, maxLength = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(label + ' is required and must be bounded text.');
  }
  return value.trim();
}

function normalizeText(value) {
  return String(value)
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function validateLabels(values, label) {
  if (!Array.isArray(values) || values.length === 0 || values.length > MAX_LABELS_PER_FIELD) {
    throw new Error(label + ' labels must be a non-empty bounded list.');
  }
  const seen = new Set();
  const normalized = [];
  for (const value of values) {
    const text = requiredText(value, label + ' label', MAX_LABEL_LENGTH);
    const key = normalizeText(text);
    if (!key || seen.has(key)) throw new Error(label + ' labels must be unique normalized strings.');
    seen.add(key);
    normalized.push(Object.freeze({ value: text, normalized: key }));
  }
  return Object.freeze(normalized);
}

function finiteConfidence(value) {
  if (!Number.isFinite(value)) return null;
  const scaled = value > 1 ? value / 100 : value;
  return scaled >= 0 && scaled <= 1 ? scaled : null;
}

function safeGeometry(value, width, height) {
  if (!value || typeof value !== 'object') return null;
  const { x0, y0, x1, y1 } = value;
  if (![x0, y0, x1, y1].every(Number.isFinite) ||
      x0 < 0 || y0 < 0 || x1 <= x0 || y1 <= y0 || x1 > width || y1 > height) return null;
  return Object.freeze({
    x0: Math.round(x0), y0: Math.round(y0), x1: Math.round(x1), y1: Math.round(y1),
  });
}

function collectLineRecords(result, input) {
  const records = [];
  const blocks = result?.structuredOutput?.blocks;
  if (Array.isArray(blocks)) {
    for (const block of blocks) {
      for (const paragraph of Array.isArray(block?.paragraphs) ? block.paragraphs : []) {
        for (const line of Array.isArray(paragraph?.lines) ? paragraph.lines : []) {
          if (typeof line?.text !== 'string' || !line.text.trim()) continue;
          records.push({
            text: line.text,
            confidence: finiteConfidence(line.confidence),
            geometry: safeGeometry(line.bbox, input.width, input.height),
          });
          if (records.length > MAX_LINES) throw new Error('OCR line count exceeds the local Map/Mode limit.');
        }
      }
    }
  }

  if (records.length === 0 && typeof result?.rawText === 'string') {
    const lines = result.rawText.split(/\r?\n/);
    if (lines.length > MAX_LINES) throw new Error('OCR line count exceeds the local Map/Mode limit.');
    for (const text of lines) if (text.trim()) records.push({ text, confidence: null, geometry: null });
  }
  return records;
}

function hasLabel(lineText, label) {
  const line = ' ' + normalizeText(lineText) + ' ';
  const needle = ' ' + label.normalized + ' ';
  return line.includes(needle);
}

function makeFieldEvidence({ labelSet, lines, expected, fieldName }) {
  const hits = [];
  for (const label of labelSet) {
    for (const line of lines) {
      if (!hasLabel(line.text, label)) continue;
      hits.push({
        value: label.value,
        normalized: label.normalized,
        confidence: line.confidence,
        geometry: line.geometry,
      });
    }
  }

  // Prefer a longer recognized label over a shorter overlapping label on the same line.
  const filtered = hits.filter((hit) => !hits.some((other) =>
    other !== hit &&
    other.normalized.length > hit.normalized.length &&
    (' ' + other.normalized + ' ').includes(' ' + hit.normalized + ' ') &&
    lines.some((line) => hasLabel(line.text, hit) && hasLabel(line.text, other))));
  const byValue = new Map();
  for (const hit of filtered) {
    const key = normalizeText(hit.value);
    const existing = byValue.get(key) || { ...hit, positions: [] };
    if (hit.geometry) existing.positions.push(hit.geometry);
    if (existing.confidence === null && hit.confidence !== null) existing.confidence = hit.confidence;
    byValue.set(key, existing);
  }

  const candidates = [...byValue.values()]
    .sort((a, b) => a.value.localeCompare(b.value, 'en-US'))
    .map((entry) => Object.freeze({
      value: entry.value,
      confidence: entry.confidence,
      geometry: entry.positions.length === 1 ? entry.positions[0] : null,
      sourcePath: 'screenshot.map_mode_ocr',
      reviewState: 'review_required',
    }));
  const status = candidates.length === 0 ? 'missing' : candidates.length === 1 ? 'candidate' : 'conflicting';
  const expectedValue = typeof expected?.[fieldName] === 'string' ? expected[fieldName] : null;
  let relationship = 'not_compared';
  if (expectedValue !== null && candidates.length === 1) {
    relationship = normalizeText(expectedValue) === normalizeText(candidates[0].value) ? 'corroborates' : 'conflicts';
  } else if (expectedValue !== null && candidates.length > 1) {
    relationship = 'conflicts';
  } else if (expectedValue !== null) {
    relationship = 'unresolved';
  }
  return Object.freeze({ status, relationship, candidates: Object.freeze(candidates) });
}

function emptyField(status, relationship = 'unresolved') {
  return Object.freeze({ status, relationship, candidates: Object.freeze([]) });
}

function validateInput(input) {
  if (!input || typeof input.artifactId !== 'string' || !input.artifactId.trim() ||
      !/^[a-f0-9]{64}$/.test(input.sha256 || '') ||
      !['image/png', 'image/jpeg'].includes(input.mediaType) ||
      !Number.isSafeInteger(input.width) || input.width < 1 ||
      !Number.isSafeInteger(input.height) || input.height < 1 ||
      !(Buffer.isBuffer(input.bytes) || input.bytes instanceof Uint8Array)) {
    throw new Error('A canonical local screenshot artifact with hash and dimensions is required.');
  }
  const bytes = Buffer.from(input.bytes);
  const actualHash = createHash('sha256').update(bytes).digest('hex');
  if (actualHash !== input.sha256) throw new Error('Screenshot artifact hash does not match its exact input bytes.');
  return Object.freeze({
    artifactId: input.artifactId,
    sha256: input.sha256,
    mediaType: input.mediaType,
    width: input.width,
    height: input.height,
    bytes,
  });
}

function safeReaderLabel(value, fallback, maxLength = 120) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  return value.trim().slice(0, maxLength);
}

export function createLocalMapModeVerifier({
  reader,
  mapLabels,
  modeLabels,
  modelVersion,
} = {}) {
  if (!reader || reader.id !== MAP_MODE_READER_ID || typeof reader.recognize !== 'function') {
    throw new Error('A local Tesseract.js reader is required for Map/Mode verification.');
  }
  const maps = validateLabels(mapLabels, 'Map');
  const modes = validateLabels(modeLabels, 'Mode');
  const selectedModelVersion = requiredText(modelVersion, 'Local OCR model version');

  return Object.freeze({
    id: 'local-map-mode-verifier',
    version: '1',
    async verify({ input: untrustedInput, expected = {}, signal } = {}) {
      const input = validateInput(untrustedInput);
      let readerResult;
      try {
        readerResult = await reader.recognize(input, { signal });
      } catch {
        readerResult = null;
      }
      const readerName = safeReaderLabel(readerResult?.readerName, MAP_MODE_READER_ID);
      const readerVersion = safeReaderLabel(readerResult?.version, 'unknown');
      const source = Object.freeze({
        artifactId: input.artifactId,
        sha256: input.sha256,
        mediaType: input.mediaType,
        width: input.width,
        height: input.height,
        reader: readerName,
        engine: safeReaderLabel(readerResult?.engine, 'Tesseract.js'),
        readerVersion,
        modelVersion: selectedModelVersion,
      });

      const rawText = typeof readerResult?.rawText === 'string' ? readerResult.rawText : '';
      if (Buffer.byteLength(rawText, 'utf8') > MAX_RAW_TEXT_BYTES) {
        return Object.freeze({
          status: 'unresolved',
          source,
          fields: Object.freeze({ map: emptyField('unusable_response'), mode: emptyField('unusable_response') }),
        });
      }
      if (!readerResult || readerResult.status === 'unavailable') {
        return Object.freeze({
          status: 'unavailable',
          source,
          fields: Object.freeze({ map: emptyField('reader_unavailable'), mode: emptyField('reader_unavailable') }),
        });
      }
      if (readerResult.status === 'no_text' && !rawText) {
        return Object.freeze({
          status: 'unresolved',
          source,
          fields: Object.freeze({ map: emptyField('missing'), mode: emptyField('missing') }),
        });
      }
      if (readerResult.status !== 'succeeded' || !rawText) {
        return Object.freeze({
          status: 'unresolved',
          source,
          fields: Object.freeze({ map: emptyField('reader_failed'), mode: emptyField('reader_failed') }),
        });
      }

      let lines;
      try { lines = collectLineRecords(readerResult, input); }
      catch {
        return Object.freeze({
          status: 'unresolved',
          source,
          fields: Object.freeze({ map: emptyField('unusable_response'), mode: emptyField('unusable_response') }),
        });
      }

      const fields = Object.freeze({
        map: makeFieldEvidence({ labelSet: maps, lines, expected, fieldName: 'map' }),
        mode: makeFieldEvidence({ labelSet: modes, lines, expected, fieldName: 'mode' }),
      });
      return Object.freeze({
        status: 'review_required',
        source,
        fields,
      });
    },
  });
}



