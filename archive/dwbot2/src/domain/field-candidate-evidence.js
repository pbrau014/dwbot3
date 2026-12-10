const MAX_SOURCE_LINES = 10_000;
const MAX_CANDIDATE_GEOMETRY_BYTES = 8 * 1024;
const MAPPING_VERSION = 'dwbot-exact-reader-line/1.0.0';

function normalizedTokens(value) {
  if (typeof value !== 'string') return [];
  return (value.normalize('NFKC').toLocaleLowerCase('en-US').match(/[\p{L}\p{N}]+/gu) || []);
}

function confidenceValue(value) {
  const number = typeof value === 'number' ? value :
    typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 && number <= 1 ? number : null;
}

function addLine(lines, { text, sourceFormat, sourceLine, confidence = null } = {}) {
  if (lines.length >= MAX_SOURCE_LINES || typeof text !== 'string' || !text.trim() ||
      !sourceLine || typeof sourceLine !== 'object' || Array.isArray(sourceLine)) return;
  const tokens = normalizedTokens(text);
  if (!tokens.length) return;
  lines.push({
    text,
    tokens,
    sourceFormat,
    sourceLine,
    confidence: confidenceValue(confidence),
  });
}

function ocrSpaceLines(structuredOutput) {
  const lines = [];
  const parsed = Array.isArray(structuredOutput?.parsedResults) ? structuredOutput.parsedResults : [];
  for (const result of parsed) {
    const overlayLines = result?.TextOverlay?.Lines;
    if (!Array.isArray(overlayLines)) continue;
    for (const line of overlayLines) {
      const words = Array.isArray(line?.Words) ? line.Words : [];
      const text = typeof line?.LineText === 'string' ? line.LineText :
        words.map((word) => String(word?.WordText ?? '')).filter(Boolean).join(' ');
      addLine(lines, {
        text,
        sourceFormat: 'ocr-space-text-overlay-line',
        sourceLine: line,
        confidence: line?.Confidence,
      });
    }
  }
  return lines.length >= MAX_SOURCE_LINES ? [] : lines;
}

function azureLines(structuredOutput) {
  const lines = [];
  const pages = Array.isArray(structuredOutput?.pages) ? structuredOutput.pages : [];
  for (const page of pages) {
    if (!Array.isArray(page?.lines)) continue;
    for (const line of page.lines) {
      addLine(lines, {
        text: line?.content,
        sourceFormat: 'azure-document-intelligence-page-line',
        sourceLine: { pageNumber: page.pageNumber ?? null, line },
        confidence: line?.confidence,
      });
    }
  }
  return lines.length >= MAX_SOURCE_LINES ? [] : lines;
}

function nativeTesseractLines(geometry) {
  if (!Array.isArray(geometry) || !geometry.length ||
      !geometry.every((word) => word && typeof word === 'object' && typeof word.text === 'string' &&
        Number.isInteger(word.page) && Number.isInteger(word.block) &&
        Number.isInteger(word.paragraph) && Number.isInteger(word.line))) return [];
  const groups = new Map();
  for (const word of geometry) {
    const key = [word.page, word.block, word.paragraph, word.line].join(':');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(word);
    if (groups.size >= MAX_SOURCE_LINES) return [];
  }
  return Array.from(groups.values(), (words) => {
    const text = words.map((word) => word.text).join(' ');
    return {
      text,
      tokens: normalizedTokens(text),
      sourceFormat: 'native-tesseract-tsv-line',
      sourceLine: {
        page: words[0].page,
        block: words[0].block,
        paragraph: words[0].paragraph,
        line: words[0].line,
        words,
      },
      confidence: null,
    };
  });
}

function tesseractJsLines(structuredOutput) {
  const lines = [];
  const blocks = Array.isArray(structuredOutput?.blocks) ? structuredOutput.blocks : [];
  for (const block of blocks) {
    for (const paragraph of Array.isArray(block?.paragraphs) ? block.paragraphs : []) {
      for (const line of Array.isArray(paragraph?.lines) ? paragraph.lines : []) {
        const words = Array.isArray(line?.words) ? line.words : [];
        const text = typeof line?.text === 'string' ? line.text :
          words.map((word) => String(word?.text ?? '')).filter(Boolean).join(' ');
        addLine(lines, {
          text,
          sourceFormat: 'tesseract-js-line',
          sourceLine: line,
          confidence: line?.confidence,
        });
      }
    }
  }
  return lines.length >= MAX_SOURCE_LINES ? [] : lines;
}

function pythonReaderLines(structuredOutput) {
  const lines = [];
  const visited = new Set();
  function walk(value) {
    if (lines.length >= MAX_SOURCE_LINES || !value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    if (!Array.isArray(value) && Array.isArray(value.rec_texts)) {
      const texts = value.rec_texts;
      const polygons = Array.isArray(value.rec_polys) ? value.rec_polys :
        Array.isArray(value.rec_boxes) ? value.rec_boxes : null;
      const scores = Array.isArray(value.rec_scores) ? value.rec_scores : null;
      if (polygons && polygons.length === texts.length && (!scores || scores.length === texts.length)) {
        for (let index = 0; index < texts.length; index += 1) {
          const text = texts[index];
          if (typeof text !== 'string') continue;
          addLine(lines, {
            text,
            sourceFormat: 'python-reader-recognition-line',
            sourceLine: {
              text,
              polygon: polygons[index],
              rawConfidence: scores ? scores[index] : null,
            },
            confidence: scores ? scores[index] : null,
          });
        }
      }
    }
    if (!Array.isArray(value) && typeof value.text === 'string' &&
        (value.box || value.points || value.polygon)) {
      addLine(lines, {
        text: value.text,
        sourceFormat: 'python-reader-text-box',
        sourceLine: value,
        confidence: value.score,
      });
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
    } else {
      for (const [key, item] of Object.entries(value)) {
        if (!['rec_texts', 'rec_polys', 'rec_boxes', 'rec_scores'].includes(key)) walk(item);
      }
    }
  }
  walk(structuredOutput);
  return lines.length >= MAX_SOURCE_LINES ? [] : lines;
}

function sourceLines(readerResult) {
  const structured = readerResult?.structuredOutput;
  const geometry = readerResult?.geometry;
  const candidates = [
    ocrSpaceLines(structured),
    azureLines(structured),
    nativeTesseractLines(geometry),
    nativeTesseractLines(structured?.words),
    tesseractJsLines(structured),
    pythonReaderLines(structured),
  ];
  return candidates.find((items) => items.length > 0) || [];
}

/** Attach source geometry only when one reader line uniquely matches the unchanged candidate source span. */
export function attachCandidateSourceEvidence(candidates, readerResult) {
  if (!Array.isArray(candidates)) throw new Error('Field candidates must be an array.');
  const lines = sourceLines(readerResult);
  return Object.freeze(candidates.map((candidate) => {
    const targetTokens = normalizedTokens(candidate.rawTextSpan);
    if (!targetTokens.length) return candidate;
    const matches = lines.filter((line) => line.tokens.length === targetTokens.length &&
      line.tokens.every((token, index) => token === targetTokens[index]));
    if (matches.length !== 1) return candidate;
    const match = matches[0];
    const geometry = {
      sourceResultId: readerResult.resultId,
      sourceFormat: match.sourceFormat,
      coordinateSpace: 'reader_input',
      mappingVersion: MAPPING_VERSION,
      mappingMethod: 'unique-token-sequence',
      sourceLineText: match.text,
      sourceLine: match.sourceLine,
    };
    let encoded;
    try { encoded = JSON.stringify(geometry); }
    catch { return candidate; }
    if (typeof encoded !== 'string' || Buffer.byteLength(encoded, 'utf8') > MAX_CANDIDATE_GEOMETRY_BYTES) return candidate;
    return Object.freeze({
      ...candidate,
      confidence: match.confidence,
      geometry: Object.freeze(geometry),
    });
  }));
}
