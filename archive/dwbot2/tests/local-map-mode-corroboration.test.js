import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createLocalMapModeCorroborationService } from '../src/application/local-map-mode-corroboration.js';

const bytes = Buffer.from('synthetic screenshot bytes');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const runId = 'replay-run-1';
const submissionId = 'submission-1';

function fixture(overrides = {}) {
  const saved = [];
  const calls = { stored: 0, verified: 0, authorized: 0, consentParticipantId: null };
  const opened = {
    artifactsPath: 'C:\\private\\artifacts',
    repositories: {
      submissions: { getParticipantConsent: ({ participantId } = {}) => {
        calls.consentParticipantId = participantId ?? null;
        return participantId === 'participant-1'
          ? { deletionState: 'active', consentNoticeVersion: 'notice-v1', consentedAt: '2026-11-12T00:00:00.000Z' }
          : null;
      } },
      submissionEvidence: { load: () => ({
        submission: { submission_id: submissionId, participant_id: 'participant-1', event_id: 'event-1', status: 'review_required' },
        replayArtifacts: [{ parseRuns: [{ replay_run_id: runId, status: 'review_required' }] }],
      }) },
      localMapModeOcr: {
        findByImage: () => null,
        createRun: (record) => { saved.push(record); return { runId: record.run.runId }; },
      },
    },
  };
  const service = createLocalMapModeCorroborationService({
    opened,
    enabled: true,
    authorizeSubmission: async () => { calls.authorized += 1; return true; },
    consentNoticeVersion: 'notice-v1',
    imageValidator: (input) => ({
      bytes: Buffer.from(input.bytes), filename: input.filename, mediaType: 'image/png',
      byteLength: bytes.length, width: 1920, height: 1080, sha256,
    }),
    storeImage: async () => { calls.stored += 1; return { artifactId: 'image-artifact-1', storageKey: 'originals/ab/image.png', sha256, mediaType: 'image/png', byteLength: bytes.length }; },
    verifier: { async verify({ input, expected }) {
      calls.verified += 1;
      assert.equal(input.sha256, sha256);
      assert.equal(input.artifactId, 'image-artifact-1');
      assert.deepEqual(expected, { map: 'Aegis', mode: 'Random Battle' });
      return {
        status: 'review_required',
        source: { artifactId: input.artifactId, sha256, mediaType: 'image/png', width: 1920, height: 1080, reader: 'tesseract-js', readerVersion: '6.0.1', modelVersion: 'eng-model-v1' },
        fields: {
          map: { status: 'candidate', relationship: 'corroborates', candidates: [{ value: 'Aegis', confidence: 0.97, geometry: { x0: 10, y0: 20, x1: 90, y1: 45 }, sourcePath: 'screenshot.map_mode_ocr', reviewState: 'review_required' }] },
          mode: { status: 'missing', relationship: 'unresolved', candidates: [] },
        },
      };
    } },
    resolveExpectedLabels: async () => ({ map: 'Aegis', mode: 'Random Battle', source: 'confirmed_event_game', version: 'event-config-v2' }),
    now: () => new Date('2026-11-12T18:00:00.000Z'),
    ...overrides,
  });
  return { service, opened, calls, saved };
}

test('stores only separate Map/Mode evidence linked to an existing replay and screenshot', async () => {
  const { service, calls, saved } = fixture();
  const result = await service.corroborate({
    submissionId, replayRunId: runId, actor: { role: 'participant', participantId: 'participant-1' },
    image: { bytes, filename: 'battle.png', declaredMediaType: 'image/png' },
  });

  assert.equal(calls.authorized, 1);
  assert.equal(calls.consentParticipantId, 'participant-1');
  assert.equal(calls.stored, 1);
  assert.equal(calls.verified, 1);
  assert.equal(result.status, 'review_required');
  assert.equal(result.replayEligibilityChanged, false);
  assert.equal(result.scoreChanged, false);
  assert.deepEqual(Object.keys(result.fields), ['map', 'mode']);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].run.submissionId, submissionId);
  assert.equal(saved[0].run.replayRunId, runId);
  assert.equal(saved[0].run.inputArtifactId, 'image-artifact-1');
  assert.deepEqual(saved[0].fields.map.candidates.map((candidate) => candidate.value), ['Aegis']);
  assert.equal(saved[0].fields.mode.status, 'missing');
});

test('administrator submission processing checks the linked participant consent without requiring an admin participant ID', async () => {
  const { service, calls } = fixture();
  const result = await service.corroborate({
    submissionId, replayRunId: runId, actor: { role: 'administrator', identity: 'local-owner' },
    image: { bytes, filename: 'battle.png', declaredMediaType: 'image/png' },
  });
  assert.equal(result.status, 'review_required');
  assert.equal(calls.consentParticipantId, 'participant-1');
  assert.equal(calls.stored, 1);
  assert.equal(calls.verified, 1);
});

test('missing linked participant consent blocks storage and OCR', async () => {
  const { service, calls } = fixture({
    opened: { artifactsPath: 'C:\\private\\artifacts', repositories: {
      submissions: { getParticipantConsent: ({ participantId } = {}) => {
        calls.consentParticipantId = participantId ?? null;
        return participantId === 'participant-1' ? null : null;
      } },
      submissionEvidence: { load: () => ({
        submission: { submission_id: submissionId, participant_id: 'participant-1', event_id: 'event-1', status: 'review_required' },
        replayArtifacts: [{ parseRuns: [{ replay_run_id: runId, status: 'review_required' }] }],
      }) },
      localMapModeOcr: { findByImage: () => null, createRun: () => { throw new Error('must not persist'); } },
    } },
  });
  await assert.rejects(() => service.corroborate({
    submissionId, replayRunId: runId, actor: { role: 'administrator' }, image: { bytes },
  }), { code: 'image_consent_required' });
  assert.equal(calls.consentParticipantId, 'participant-1');
  assert.equal(calls.stored, 0);
  assert.equal(calls.verified, 0);
});

test('denies unauthorized screenshot access before storage or OCR', async () => {
  const { service, calls } = fixture({ authorizeSubmission: async () => false });
  await assert.rejects(() => service.corroborate({
    submissionId, replayRunId: runId, actor: { role: 'participant', participantId: 'other-user' }, image: { bytes },
  }), { code: 'submission_access_denied' });
  assert.equal(calls.stored, 0);
  assert.equal(calls.verified, 0);
});

test('rejects a replay run that is not attached to the target submission', async () => {
  const { service, calls } = fixture();
  await assert.rejects(() => service.corroborate({
    submissionId, replayRunId: 'other-run', actor: { role: 'participant', participantId: 'participant-1' }, image: { bytes },
  }), { code: 'replay_run_not_found' });
  assert.equal(calls.stored, 0);
  assert.equal(calls.verified, 0);
});

test('reuses a prior result for the same replay and screenshot hash', async () => {
  const prior = { runId: 'prior-map-mode-run', status: 'review_required', fields: { map: { status: 'candidate', relationship: 'corroborates', candidates: [{ value: 'Aegis', confidence: 0.97, geometry: null }] }, mode: { status: 'missing', relationship: 'unresolved', candidates: [] } } };
  const { service, calls } = fixture({
    opened: { artifactsPath: 'C:\\private\\artifacts', repositories: {
      submissions: { getParticipantConsent: () => ({ deletionState: 'active', consentNoticeVersion: 'notice-v1', consentedAt: '2026-11-12T00:00:00.000Z' }) },
      submissionEvidence: { load: () => ({ submission: { submission_id: submissionId, participant_id: 'participant-1', event_id: 'event-1', status: 'review_required' }, replayArtifacts: [{ parseRuns: [{ replay_run_id: runId, status: 'review_required' }] }] }) },
      localMapModeOcr: { findByImage: () => prior, createRun: () => { throw new Error('must reuse'); } },
    } },
  });
  const result = await service.corroborate({ submissionId, replayRunId: runId, actor: {}, image: { bytes } });
  assert.equal(result.duplicate, true);
  assert.equal(result.runId, prior.runId);
  assert.equal(calls.stored, 0);
  assert.equal(calls.verified, 0);
});



