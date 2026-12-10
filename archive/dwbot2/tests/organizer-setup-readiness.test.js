import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrganizerSetupReadinessService } from '../src/application/organizer-setup-readiness.js';

function fixture({ prerequisiteChecks, setupOverride } = {}) {
  let confirmations = [];
  const setup = setupOverride || {
    async getCurrentDraft() {
      return {
        draft: { draftId: 'setup-one', revision: 2, registryVersion: 'questionnaire-v1' },
        evaluation: { status: 'complete_for_host_review', missingRequired: [], invalidAnswers: [] },
        derivedArtifacts: { rulePackage: { sourceRuleCatalogVersion: 'rules-v1', blockers: [] } },
        reviewState: {
          status: 'approved_for_prerequisites', artifactSha256: 'a'.repeat(64),
          review: { reviewId: 'review-one', decision: 'approved_for_prerequisites' },
        },
      };
    },
  };
  const repository = {
    getConfirmationByFingerprint({ readinessFingerprint }) {
      return confirmations.find((item) => item.readinessFingerprint === readinessFingerprint) || null;
    },
    createConfirmationWithAudit({ confirmation, audit }) {
      confirmations.push(Object.freeze({ ...confirmation }));
      return confirmations.at(-1);
    },
  };
  const service = createOrganizerSetupReadinessService({
    setupDraftService: setup,
    repository,
    prerequisitesProvider: async () => ({ checks: prerequisiteChecks || [
      { id: 'discord-service-validation', label: 'Discord connection verified', status: 'ready', required: true },
      { id: 'provider-service-validation', label: 'OCR provider connection verified', status: 'ready', required: true },
    ] }),
    authorize: async (_actor, { operation }) => ['read-organizer-setup-readiness', 'confirm-organizer-setup'].includes(operation),
    now: () => '2026-11-09T18:00:00.000Z',
  });
  return { service, repository, getConfirmations: () => confirmations };
}

const admin = Object.freeze({ identity: 'windows:synthetic-owner', role: 'administrator' });

test('readiness remains false until the administrator confirms the current fully-ready snapshot', async () => {
  const { service, getConfirmations } = fixture();
  const before = await service.getStatus({ actor: admin });
  assert.equal(before.canConfirm, true);
  assert.equal(before.eventReady, false);
  assert.equal(getConfirmations().length, 0);

  const confirmed = await service.confirm({ actor: admin, expectedFingerprint: before.readinessFingerprint, acknowledgeReadiness: true });
  assert.equal(confirmed.eventReady, true);
  assert.equal(confirmed.confirmation.confirmedBy, admin.identity);
  assert.equal(confirmed.confirmation.readinessFingerprint, before.readinessFingerprint);
  assert.equal(getConfirmations().length, 1);
});

test('incomplete questionnaire and unapproved rules block final readiness confirmation', async () => {
  const { service, getConfirmations } = fixture({ setupOverride: {
    async getCurrentDraft() {
      return {
        draft: { draftId: 'setup-one', revision: 1, registryVersion: 'questionnaire-v1' },
        evaluation: { status: 'in_progress', missingRequired: ['timezone'], invalidAnswers: [] },
        derivedArtifacts: null,
        reviewState: { status: 'not_ready', artifactSha256: null, review: null },
      };
    },
  } });
  const status = await service.getStatus({ actor: admin });
  assert.equal(status.canConfirm, false);
  assert.equal(status.eventReady, false);
  assert.ok(status.blockers.some((item) => item.id === 'questionnaire-complete'));
  await assert.rejects(() => service.confirm({ actor: admin, expectedFingerprint: status.readinessFingerprint, acknowledgeReadiness: true }),
    (error) => error.code === 'organizer_readiness_blocked');
  assert.equal(getConfirmations().length, 0);
});

test('a changed prerequisite invalidates a prior confirmation and requires a new review', async () => {
  let providerReady = true;
  const { repository } = fixture();
  const mutableService = createOrganizerSetupReadinessService({
    setupDraftService: { async getCurrentDraft() {
      return {
        draft: { draftId: 'setup-one', revision: 2, registryVersion: 'questionnaire-v1' },
        evaluation: { status: 'complete_for_host_review', missingRequired: [], invalidAnswers: [] },
        derivedArtifacts: { rulePackage: { sourceRuleCatalogVersion: 'rules-v1', blockers: [] } },
        reviewState: { status: 'approved_for_prerequisites', artifactSha256: 'b'.repeat(64), review: { reviewId: 'review-two', decision: 'approved_for_prerequisites' } },
      };
    } },
    repository: {
      getConfirmationByFingerprint: (...args) => repository.getConfirmationByFingerprint(...args),
      createConfirmationWithAudit: (...args) => repository.createConfirmationWithAudit(...args),
    },
    prerequisitesProvider: async () => ({ checks: [{ id: 'discord-service-validation', label: 'Discord connection verified', status: providerReady ? 'ready' : 'unavailable', required: true }] }),
    authorize: async () => true,
    now: () => '2026-11-09T18:00:00.000Z',
  });
  const before = await mutableService.getStatus({ actor: admin });
  await mutableService.confirm({ actor: admin, expectedFingerprint: before.readinessFingerprint, acknowledgeReadiness: true });
  providerReady = false;
  const after = await mutableService.getStatus({ actor: admin });
  assert.notEqual(after.readinessFingerprint, before.readinessFingerprint);
  assert.equal(after.eventReady, false);
  assert.equal(after.confirmation, null);
});

test('required checks with unknown statuses and missing check provider fail closed', async () => {
  const invalid = fixture({ prerequisiteChecks: [{ id: 'discord', label: 'Discord', status: 'maybe', required: true }] });
  const invalidStatus = await invalid.service.getStatus({ actor: admin });
  assert.equal(invalidStatus.eventReady, false);
  assert.ok(invalidStatus.blockers.some((item) => item.id === 'prerequisite-checks-unavailable'));

  const missing = createOrganizerSetupReadinessService({
    setupDraftService: { async getCurrentDraft() { return null; } },
    repository: { getConfirmationByFingerprint() { return null; }, createConfirmationWithAudit() { throw new Error('unexpected'); } },
    authorize: async () => true,
  });
  const status = await missing.getStatus({ actor: admin });
  assert.equal(status.canConfirm, false);
  assert.ok(status.blockers.some((item) => item.id === 'prerequisite-checks-unavailable'));
  assert.equal(status.checks.find((item) => item.id === 'prerequisite-checks-unavailable').detail,
    'Setup checks are unavailable. Refresh this screen, then retry any connection or backup check that remains missing.');
});

test('an overlong prerequisite detail is bounded without discarding its actual status', async () => {
  const detail = 'A'.repeat(247);
  const { service } = fixture({ prerequisiteChecks: [
    { id: 'ocr-provider-usage-controls', label: 'OCR provider usage controls', status: 'pending', required: true, detail },
  ] });
  const status = await service.getStatus({ actor: admin });
  const check = status.checks.find((item) => item.id === 'ocr-provider-usage-controls');
  assert.equal(check.status, 'pending');
  assert.equal(check.detail.length, 240);
  assert.ok(!status.checks.some((item) => item.id === 'prerequisite-checks-unavailable'));
  assert.ok(status.blockers.includes(check));
});

test('confirmation requires the displayed current fingerprint and explicit acknowledgement', async () => {
  const { service, getConfirmations } = fixture();
  const status = await service.getStatus({ actor: admin });
  await assert.rejects(() => service.confirm({ actor: admin, expectedFingerprint: '0'.repeat(64), acknowledgeReadiness: true }),
    (error) => error.code === 'organizer_readiness_changed');
  await assert.rejects(() => service.confirm({ actor: admin, expectedFingerprint: status.readinessFingerprint, acknowledgeReadiness: false }),
    /acknowledge/i);
  assert.equal(getConfirmations().length, 0);
});
