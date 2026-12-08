export const FIELD_NAMES = Object.freeze([
  'result', 'player', 'map', 'mode', 'battleStart', 'credits', 'freeXp', 'damage', 'xp', 'kills',
]);

export const FIELD_PARSER_VERSION = 'dwbot-labeled-values/1.1.0';

const LABELS = new Map([
  ['result', 'result'], ['battleresult', 'result'],
  ['player', 'player'], ['playername', 'player'],
  ['map', 'map'], ['battlemap', 'map'],
  ['mode', 'mode'], ['battlemode', 'mode'],
  ['battlestart', 'battleStart'], ['starttime', 'battleStart'],
  ['credits', 'credits'], ['credit', 'credits'],
  ['freexp', 'freeXp'], ['freeexperience', 'freeXp'],
  ['damage', 'damage'], ['damagedealt', 'damage'],
  ['xp', 'xp'], ['experience', 'xp'], ['baseexperience', 'xp'],
  ['kills', 'kills'], ['kill', 'kills'], ['shipkills', 'kills'], ['shipskilled', 'kills'],
]);

const NUMERIC_FIELDS = new Set(['credits', 'freeXp', 'damage', 'xp', 'kills']);

function canonicalLabel(value) {
  return value.toLocaleLowerCase('en-US').replace(/[^a-z0-9]/g, '');
}

function normalizeValue(fieldName, value) {
  const trimmed = value.trim();
  if (!trimmed) return { value: null, status: 'invalid', reason: 'empty_value' };
  if (!NUMERIC_FIELDS.has(fieldName)) return { value: trimmed, status: 'candidate', reason: null };

  // Accept plain integers or conventional three-digit comma grouping only.
  // Preserve malformed values as source evidence without guessing their meaning.
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(trimmed)) {
    return { value: null, status: 'invalid', reason: 'invalid_integer_format' };
  }
  const number = Number(trimmed.replace(/,/g, ''));
  if (!Number.isSafeInteger(number)) return { value: null, status: 'invalid', reason: 'integer_out_of_range' };
  return { value: number, status: 'candidate', reason: null };
}

function summarizeField(candidates) {
  if (candidates.length === 0) return { state: 'absent', candidateCount: 0, distinctValueCount: 0 };
  const validValues = new Set(candidates
    .filter((candidate) => candidate.normalizationStatus === 'candidate')
    .map((candidate) => JSON.stringify(candidate.normalizedValue)));
  const invalidCount = candidates.filter((candidate) => candidate.normalizationStatus === 'invalid').length;
  let state = 'review_required';
  if (validValues.size > 1 || (validValues.size > 0 && invalidCount > 0)) state = 'conflicting';
  else if (validValues.size === 0 && invalidCount > 0) state = 'invalid';
  return { state, candidateCount: candidates.length, distinctValueCount: validValues.size, invalidCount };
}

/** Extract only explicit label/value lines; never selects a reconciled value. */
export function parseFieldCandidates(rawText, { parserVersion = FIELD_PARSER_VERSION } = {}) {
  if (typeof rawText !== 'string') throw new Error('Reader raw text must be a string.');
  if (typeof parserVersion !== 'string' || !parserVersion.trim()) throw new Error('A parser version is required.');

  const candidates = [];
  for (const line of rawText.split(/\r\n|\n|\r/)) {
    const match = /^\s*([^:=]{1,40})\s*[:=]\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const fieldName = LABELS.get(canonicalLabel(match[1]));
    if (!fieldName) continue;
    const normalized = normalizeValue(fieldName, match[2]);
    candidates.push({
      fieldName,
      rawTextSpan: line,
      sourceValue: match[2],
      normalizedValue: normalized.value,
      normalizationStatus: normalized.status,
      normalizationReason: normalized.reason,
      confidence: null,
      geometry: null,
      parserVersion,
    });
  }

  const byField = new Map(FIELD_NAMES.map((fieldName) => [fieldName, []]));
  for (const candidate of candidates) byField.get(candidate.fieldName).push(candidate);
  const fields = Object.fromEntries(FIELD_NAMES.map((fieldName) => [fieldName, summarizeField(byField.get(fieldName))]));
  return Object.freeze({
    parserVersion,
    candidates: Object.freeze(candidates.map((candidate) => Object.freeze(candidate))),
    fields: Object.freeze(fields),
  });
}
