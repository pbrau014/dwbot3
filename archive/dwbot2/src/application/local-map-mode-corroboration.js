import { randomUUID, createHash } from 'node:crypto';
import { validateImageUpload, storeCanonicalOriginal } from '../domain/image-contract.js';
import { createReaderInput } from '../domain/reader-contract.js';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const FIELD_NAMES = Object.freeze(['map', 'mode']);
const FIELD_STATES = new Set(['candidate', 'conflicting', 'missing', 'unresolved', 'unusable_response', 'reader_unavailable', 'reader_failed']);
const RELATIONSHIPS = new Set(['not_compared', 'corroborates', 'conflicts', 'unresolved']);
const MAX_CANDIDATES = 100;

function validateId(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error('A valid ' + label + ' is required.');
  return value;
}

function validateExpectedLabels(value) {
  if (value == null) return Object.freeze({ labels: Object.freeze({}), source: null });
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.source !== 'string' || !value.source.trim() || value.source.length > 120 ||
      typeof value.version !== 'string' || !value.version.trim() || value.version.length > 120) {
    throw new Error('Confirmed Map/Mode comparison provenance is invalid.');
  }
  const labels = {};
  for (const field of FIELD_NAMES) {
    const label = value[field];
    if (label !== null && label !== undefined) {
      if (typeof label !== 'string' || !label.trim() || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) {
        throw new Error('Confirmed Map/Mode comparison label is invalid.');
      }
      labels[field] = label.trim();
    }
  }
  return Object.freeze({
    labels: Object.freeze(labels),
    source: Object.freeze({ name: value.source.trim(), version: value.version.trim(), labels: Object.freeze({ ...labels }) }),
  });
}

function sanitizeField(value, fieldName) {
  if (!value || typeof value !== 'object' || !FIELD_STATES.has(value.status) || !RELATIONSHIPS.has(value.relationship) ||
      !Array.isArray(value.candidates) || value.candidates.length > MAX_CANDIDATES) {
    return Object.freeze({ status: 'unusable_response', relationship: 'unresolved', candidates: Object.freeze([]) });
  }
  const candidates = [];
  for (const candidate of value.candidates) {
    if (!candidate || typeof candidate !== 'object' || typeof candidate.value !== 'string' ||
        !candidate.value.trim() || candidate.value.length > 120) {
      return Object.freeze({ status: 'unusable_response', relationship: 'unresolved', candidates: Object.freeze([]) });
    }
    const confidence = Number.isFinite(candidate.confidence) && candidate.confidence >= 0 && candidate.confidence <= 1 ? candidate.confidence : null;
    const geometry = candidate.geometry && ['x0', 'y0', 'x1', 'y1'].every((key) => Number.isSafeInteger(candidate.geometry[key]))
      ? Object.freeze({ x0: candidate.geometry.x0, y0: candidate.geometry.y0, x1: candidate.geometry.x1, y1: candidate.geometry.y1 })
      : null;
    candidates.push(Object.freeze({
      fieldName,
      value: candidate.value.trim(),
      confidence,
      geometry,
      sourcePath: 'screenshot.map_mode_ocr',
      reviewState: 'review_required',
    }));
  }
  return Object.freeze({ status: value.status, relationship: value.relationship, candidates: Object.freeze(candidates) });
}

function mapPrior(prior) {
  if (!prior || typeof prior !== 'object' || typeof prior.runId !== 'string' || !ID.test(prior.runId) ||
      !['review_required', 'unresolved', 'unavailable', 'failed'].includes(prior.status)) return null;
  return Object.freeze({
    runId: prior.runId,
    status: prior.status,
    duplicate: true,
    replayEligibilityChanged: false,
    scoreChanged: false,
    fields: Object.freeze({
      map: sanitizeField(prior.fields?.map, 'map'),
      mode: sanitizeField(prior.fields?.mode, 'mode'),
    }),
  });
}

export function createLocalMapModeCorroborationService({
  opened,
  verifier,
  authorizeSubmission,
  consentNoticeVersion,
  resolveExpectedLabels = async () => null,
  imageValidator = validateImageUpload,
  storeImage = storeCanonicalOriginal,
  enabled = false,
  now = () => new Date(),
  maxBytes = 20 * 1024 * 1024,
} = {}) {
  const evidenceRepository = opened?.repositories?.submissionEvidence;
  const ocrRepository = opened?.repositories?.localMapModeOcr;
  if (!evidenceRepository || !ocrRepository || typeof verifier?.verify !== 'function' ||
      typeof authorizeSubmission !== 'function' || typeof consentNoticeVersion !== 'string' || !consentNoticeVersion.trim() || typeof imageValidator !== 'function' || typeof storeImage !== 'function') {
    throw new Error('Local Map/Mode corroboration dependencies are incomplete.');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 20 * 1024 * 1024) throw new Error('Local screenshot size limit is invalid.');

  async function corroborate({ submissionId: submissionInput, replayRunId: runInput, actor, image, signal } = {}) {
    if (enabled !== true) throw Object.assign(new Error('Local Map/Mode corroboration is not enabled.'), { code: 'local_map_mode_disabled' });
    const submissionId = validateId(submissionInput, 'submission ID');
    const replayRunId = validateId(runInput, 'replay run ID');
    if (await authorizeSubmission({ actor, submissionId }) !== true) {
      throw Object.assign(new Error('The caller cannot access this submission.'), { code: 'submission_access_denied' });
    }
    const evidence = evidenceRepository.load({ submissionId });
    const submission = evidence?.submission;
    if (!submission || submission.submission_id !== submissionId) {
      throw Object.assign(new Error('The replay submission was not found.'), { code: 'submission_not_found' });
    }
    const participantConsent = opened.repositories.submissions?.getParticipantConsent?.({ participantId: submission.participant_id });
    if (!participantConsent || participantConsent.deletionState !== 'active' ||
        participantConsent.consentNoticeVersion !== consentNoticeVersion || !participantConsent.consentedAt) {
      throw Object.assign(new Error('The participant attached to this submission must accept the current image notice before screenshot processing.'), { code: 'image_consent_required' });
    }
    const replayRun = (evidence.replayArtifacts || []).flatMap((artifact) => artifact.parseRuns || [])
      .find((run) => run.replay_run_id === replayRunId);
    if (!replayRun || !['review_required', 'training_room_review_required', 'completed', 'unsupported'].includes(replayRun.status)) {
      throw Object.assign(new Error('The requested replay run is not available for corroboration.'), { code: 'replay_run_not_found' });
    }

    let screenshot;
    try {
      screenshot = imageValidator({
        bytes: image?.bytes,
        filename: image?.filename,
        declaredMediaType: image?.declaredMediaType,
        maxBytes,
      });
    } catch {
      throw Object.assign(new Error('The screenshot must be a valid local PNG or JPEG within the configured size limit.'), { code: 'screenshot_invalid' });
    }
    const imageSha256 = createHash('sha256').update(screenshot.bytes).digest('hex');
    if (imageSha256 !== screenshot.sha256 || imageSha256 !== imageSha256.toLowerCase()) {
      throw Object.assign(new Error('Screenshot bytes failed hash validation.'), { code: 'screenshot_hash_mismatch' });
    }

    const prior = mapPrior(ocrRepository.findByImage({ submissionId, replayRunId, imageSha256 }));
    if (prior) return prior;

    const imageArtifact = await storeImage({ opened, submissionId, original: screenshot });
    if (!imageArtifact || typeof imageArtifact.artifactId !== 'string' || !ID.test(imageArtifact.artifactId) ||
        imageArtifact.sha256 !== imageSha256 || imageArtifact.byteLength !== screenshot.byteLength ||
        typeof imageArtifact.storageKey !== 'string' || !imageArtifact.storageKey.trim()) {
      throw new Error('Stored screenshot artifact metadata failed validation.');
    }
    const expected = validateExpectedLabels(await resolveExpectedLabels({ submission, replayRun }));
    const input = createReaderInput({
      artifactId: imageArtifact.artifactId,
      sha256: imageSha256,
      bytes: screenshot.bytes,
      mediaType: screenshot.mediaType,
      width: screenshot.width,
      height: screenshot.height,
      filename: screenshot.filename,
    });
    const startedAt = now().toISOString();
    const runId = randomUUID();
    let result;
    let runStatus = 'review_required';
    try {
      result = await verifier.verify({ input, expected: expected.labels, signal });
      if (!result || typeof result !== 'object' || !result.fields || typeof result.fields !== 'object') throw new Error('Map/Mode reader response is invalid.');
    } catch {
      result = {
        status: 'failed',
        source: { reader: 'local-map-mode-verifier', readerVersion: 'unknown', modelVersion: 'unknown' },
        fields: {
          map: { status: 'reader_failed', relationship: 'unresolved', candidates: [] },
          mode: { status: 'reader_failed', relationship: 'unresolved', candidates: [] },
        },
      };
      runStatus = 'failed';
    }
    const fields = Object.freeze({
      map: sanitizeField(result.fields.map || { status: 'missing', relationship: 'unresolved', candidates: [] }, 'map'),
      mode: sanitizeField(result.fields.mode || { status: 'missing', relationship: 'unresolved', candidates: [] }, 'mode'),
    });
    if (result.status === 'unavailable') runStatus = 'unavailable';
    else if (['failed', 'unresolved'].includes(result.status)) runStatus = result.status;
    const finishedAt = now().toISOString();
    const source = result.source && typeof result.source === 'object' ? result.source : {};
    const record = {
      run: {
        runId, submissionId, replayRunId, inputArtifactId: imageArtifact.artifactId,
        inputSha256: imageSha256, readerName: 'local-map-mode-verifier',
        readerVersion: typeof source.readerVersion === 'string' ? source.readerVersion.slice(0, 120) : 'unknown',
        engine: typeof source.engine === 'string' ? source.engine.slice(0, 120) : 'Tesseract.js',
        modelVersion: typeof source.modelVersion === 'string' ? source.modelVersion.slice(0, 160) : 'unknown',
        status: runStatus, startedAt, finishedAt,
        comparisonSource: expected.source,
      },
      fields,
    };
    const saved = ocrRepository.createRun(record);
    return Object.freeze({
      runId: saved?.runId || runId,
      status: runStatus,
      duplicate: false,
      screenshotArtifactId: imageArtifact.artifactId,
      replayEligibilityChanged: false,
      scoreChanged: false,
      fields,
    });
  }

  return Object.freeze({ corroborate });
}



