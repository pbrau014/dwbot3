import { createWriteQueue } from '../persistence/write-queue.js';
import { FIELD_NAMES, parseFieldCandidates } from '../domain/field-candidate-parser.js';
import { attachCandidateSourceEvidence } from '../domain/field-candidate-evidence.js';

function summarize(candidates) {
  return Object.fromEntries(FIELD_NAMES.map((fieldName) => {
    const fieldCandidates = candidates.filter((candidate) => candidate.fieldName === fieldName);
    if (!fieldCandidates.length) return [fieldName, { state: 'absent', candidateCount: 0, distinctValueCount: 0 }];
    const valid = fieldCandidates.filter((candidate) => candidate.normalizationStatus === 'candidate');
    const values = new Set(valid.map((candidate) => JSON.stringify(candidate.normalizedValue)));
    const invalidCount = fieldCandidates.length - valid.length;
    const state = values.size > 1 || (values.size > 0 && invalidCount > 0) ? 'conflicting' :
      values.size === 0 ? 'invalid' : 'review_required';
    return [fieldName, { state, candidateCount: fieldCandidates.length, distinctValueCount: values.size, invalidCount }];
  }));
}

export function createFieldCandidateService({ opened, writeQueue = opened?.writeQueue ?? createWriteQueue() } = {}) {
  const repository = opened?.repositories?.fieldCandidates;
  if (!repository) throw new Error('An open DWBOT persistence context with a field-candidate repository is required.');
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Persistence services must share the database write queue.');

  async function processReaderRun(runId) {
    if (typeof runId !== 'string' || !runId.trim()) throw new Error('A reader run ID is required.');
    const readerResult = repository.getLatestReaderResult({ runId });
    if (!readerResult) throw new Error('A persisted reader result is required before field parsing.');

    let candidates = repository.listForResult({ resultId: readerResult.resultId });
    if (candidates.length) return { resultId: readerResult.resultId, candidates, fields: summarize(candidates), reused: true };
    const parsed = parseFieldCandidates(readerResult.rawText);
    const candidatesWithSourceEvidence = attachCandidateSourceEvidence(parsed.candidates, readerResult);

    const inserted = await writeQueue.run(() => repository.insertForResult({
      resultId: readerResult.resultId,
      createdAt: readerResult.createdAt,
      candidates: candidatesWithSourceEvidence,
    }));

    candidates = repository.listForResult({ resultId: readerResult.resultId });
    return { resultId: readerResult.resultId, candidates, fields: summarize(candidates), reused: !inserted };
  }

  return Object.freeze({ processReaderRun, get pendingWrites() { return writeQueue.pending; } });
}
