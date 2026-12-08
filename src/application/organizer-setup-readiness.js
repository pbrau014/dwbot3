import { createHash, randomUUID } from 'node:crypto';

const CHECK_ID = /^[a-z][a-z0-9-]{1,79}$/;
const CHECK_STATES = new Set(['ready', 'pending', 'blocked', 'unavailable', 'not_applicable']);
const PREREQUISITE_UNAVAILABLE_DETAIL = 'Setup checks are unavailable. Refresh this screen, then retry any connection or backup check that remains missing.';

function validateActor(actor) {
  const identity = typeof actor?.identity === 'string' ? actor.identity.trim() : '';
  if (!identity || identity.length > 100 || actor?.role !== 'administrator') throw new Error('Organizer setup readiness access is not authorized.');
  return Object.freeze({ identity, role: actor.role });
}

function normalizeCheck(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Organizer setup prerequisite check is invalid.');
  const allowed = new Set(['id', 'label', 'status', 'required', 'detail']);
  if (Object.keys(value).some((key) => !allowed.has(key)) || !CHECK_ID.test(value.id || '') ||
      typeof value.label !== 'string' || !value.label.trim() || value.label.length > 120 ||
      !CHECK_STATES.has(value.status) || typeof value.required !== 'boolean' ||
      (value.detail !== undefined && (typeof value.detail !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value.detail)))) {
    throw new Error('Organizer setup prerequisite check is invalid.');
  }
  // Keep each provider's status visible even if its explanatory copy is too long.
  // Reject malformed controls, but bound presentation text instead of replacing
  // the entire prerequisite set with the generic unavailable fallback.
  const detail = value.detail?.trim() || null;
  return Object.freeze({
    id: value.id,
    label: value.label.trim(),
    status: value.status,
    required: value.required,
    detail: detail === null ? null : detail.slice(0, 240),
  });
}

function safePrerequisites(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.checks) || payload.checks.length > 40) {
    throw new Error('Organizer setup prerequisite check list is invalid.');
  }
  const checks = payload.checks.map(normalizeCheck);
  if (checks.length === 0) checks.push(Object.freeze({
    id: 'prerequisite-checks-unavailable', label: 'Required setup checks', status: 'unavailable', required: true,
    detail: PREREQUISITE_UNAVAILABLE_DETAIL,
  }));
  const ids = new Set();
  for (const check of checks) {
    if (ids.has(check.id)) throw new Error('Organizer setup prerequisite check IDs must be unique.');
    ids.add(check.id);
  }
  return checks;
}

function ready(check) { return check.status === 'ready' || check.status === 'not_applicable'; }

function fingerprint({ draft, reviewState, checks }) {
  const body = JSON.stringify({
    draftId: draft?.draftId || null,
    draftRevision: draft?.revision || null,
    registryVersion: draft?.registryVersion || null,
    artifactSha256: reviewState?.artifactSha256 || null,
    reviewId: reviewState?.review?.reviewId || null,
    sourceRuleCatalogVersion: reviewState?.sourceRuleCatalogVersion || null,
    checks: checks.map(({ id, status, required, detail }) => ({ id, status, required, detail })),
  });
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

function auditRecord({ actor, confirmation, checks }) {
  return {
    actor,
    action: 'organizer_setup.final_readiness_confirm',
    targetType: 'organizer_setup_readiness',
    targetId: confirmation.confirmationId,
    occurredAt: confirmation.confirmedAt,
    after: {
      setupDraftId: confirmation.setupDraftId,
      draftRevision: confirmation.draftRevision,
      registryVersion: confirmation.registryVersion,
      sourceRuleCatalogVersion: confirmation.sourceRuleCatalogVersion,
      artifactSha256: confirmation.artifactSha256,
      readinessFingerprint: confirmation.readinessFingerprint,
      checkStates: checks.map(({ id, status }) => ({ id, status })),
    },
  };
}

export function createOrganizerSetupReadinessService({ setupDraftService, repository, prerequisitesProvider,
  authorize, now = () => new Date().toISOString() } = {}) {
  if (!setupDraftService || typeof setupDraftService.getCurrentDraft !== 'function' ||
      !repository || typeof repository.getConfirmationByFingerprint !== 'function' || typeof repository.createConfirmationWithAudit !== 'function' ||
      typeof authorize !== 'function' || typeof now !== 'function' ||
      (prerequisitesProvider !== undefined && typeof prerequisitesProvider !== 'function')) {
    throw new Error('Organizer setup readiness dependencies are required.');
  }

  async function buildStatus(actor) {
    const current = await setupDraftService.getCurrentDraft({ actor });
    const draft = current?.draft || null;
    const evaluation = current?.evaluation || null;
    const derivedArtifacts = current?.derivedArtifacts || null;
    const reviewState = current?.reviewState || null;
    const questionnaireReady = Boolean(draft && evaluation?.status === 'complete_for_host_review');
    const ruleBlockers = Array.isArray(derivedArtifacts?.rulePackage?.blockers) ? derivedArtifacts.rulePackage.blockers : [];
    const reviewReady = Boolean(reviewState?.status === 'approved_for_prerequisites' &&
      reviewState?.review?.decision === 'approved_for_prerequisites' && derivedArtifacts && ruleBlockers.length === 0);
    const checks = [
      Object.freeze({ id: 'questionnaire-complete', label: 'Required questionnaire answers', status: questionnaireReady ? 'ready' : 'pending', required: true,
        detail: questionnaireReady ? 'The current event profile is complete.' : 'Complete the general discovery and every conditional event question.' }),
      Object.freeze({ id: 'rules-approved', label: 'Current generated rules review', status: reviewReady ? 'ready' : ruleBlockers.length > 0 ? 'blocked' : 'pending', required: true,
        detail: ruleBlockers.length > 0 ? `${ruleBlockers.length} source or rule blocker(s) remain.` : reviewReady ? 'The current participant and administrator rule preview is approved.' : 'Review and approve the current generated rules and participant-view preview.' }),
    ];
    let prerequisiteChecks;
    try {
      const supplied = prerequisitesProvider ? await prerequisitesProvider(Object.freeze({ actor, draft, evaluation, derivedArtifacts, reviewState })) : { checks: [] };
      prerequisiteChecks = safePrerequisites(supplied);
    } catch {
      prerequisiteChecks = safePrerequisites({ checks: [{
        id: 'prerequisite-checks-unavailable', label: 'Required setup checks', status: 'unavailable', required: true,
        detail: PREREQUISITE_UNAVAILABLE_DETAIL,
      }] });
    }
    checks.push(...prerequisiteChecks);
    const unique = new Set();
    for (const check of checks) {
      if (unique.has(check.id)) throw new Error('Organizer setup readiness check IDs must be unique.');
      unique.add(check.id);
    }
    const readinessFingerprint = fingerprint({ draft, reviewState, checks });
    const blockers = checks.filter((check) => check.required && !ready(check));
    const canConfirm = blockers.length === 0 && Boolean(draft && reviewReady);
    const confirmation = canConfirm ? repository.getConfirmationByFingerprint({
      setupDraftId: draft.draftId, draftRevision: draft.revision, readinessFingerprint,
    }) : null;
    return Object.freeze({
      status: confirmation ? 'event_ready' : canConfirm ? 'ready_for_final_confirmation' : 'setup_incomplete',
      setupDraftId: draft?.draftId || null,
      draftRevision: draft?.revision || null,
      registryVersion: draft?.registryVersion || null,
      artifactSha256: reviewState?.artifactSha256 || null,
      sourceRuleCatalogVersion: reviewState?.sourceRuleCatalogVersion || null,
      reviewId: reviewState?.review?.reviewId || null,
      readinessFingerprint,
      checks: Object.freeze(checks),
      blockers: Object.freeze(blockers),
      canConfirm,
      eventReady: Boolean(confirmation && canConfirm),
      confirmation,
    });
  }

  async function getStatus({ actor } = {}) {
    const safeActor = validateActor(actor);
    if (await authorize(safeActor, Object.freeze({ operation: 'read-organizer-setup-readiness' })) !== true) {
      throw new Error('Organizer setup readiness access is not authorized.');
    }
    return buildStatus(safeActor);
  }

  async function confirm({ actor, expectedFingerprint, acknowledgeReadiness } = {}) {
    const safeActor = validateActor(actor);
    if (await authorize(safeActor, Object.freeze({ operation: 'confirm-organizer-setup' })) !== true) {
      throw new Error('Organizer setup readiness access is not authorized.');
    }
    if (acknowledgeReadiness !== true) throw new Error('The administrator must acknowledge the final setup confirmation.');
    if (typeof expectedFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(expectedFingerprint)) {
      throw new Error('A valid current readiness fingerprint is required.');
    }
    const status = await buildStatus(safeActor);
    if (status.readinessFingerprint !== expectedFingerprint) {
      throw Object.assign(new Error('Organizer setup changed since final readiness was displayed.'), { code: 'organizer_readiness_changed' });
    }
    if (!status.canConfirm) {
      throw Object.assign(new Error('Organizer setup prerequisites are incomplete.'), { code: 'organizer_readiness_blocked', blockers: status.blockers });
    }
    if (status.eventReady) throw Object.assign(new Error('This setup snapshot was already confirmed.'), { code: 'organizer_readiness_already_confirmed' });
    const confirmedAt = now();
    if (typeof confirmedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(confirmedAt) ||
        Number.isNaN(Date.parse(confirmedAt)) || new Date(confirmedAt).toISOString() !== confirmedAt) {
      throw new Error('Organizer setup clock must return normalized UTC.');
    }
    const confirmation = {
      confirmationId: randomUUID(), setupDraftId: status.setupDraftId, draftRevision: status.draftRevision,
      registryVersion: status.registryVersion, sourceRuleCatalogVersion: status.sourceRuleCatalogVersion,
      artifactSha256: status.artifactSha256, reviewId: status.reviewId,
      readinessFingerprint: status.readinessFingerprint, confirmedBy: safeActor.identity, confirmedAt,
    };
    const saved = await repository.createConfirmationWithAudit({
      confirmation, audit: auditRecord({ actor: safeActor, confirmation, checks: status.checks }),
    });
    return buildStatus(safeActor).then((current) => Object.freeze({ ...current, confirmation: saved }));
  }

  async function isReady({ actor } = {}) {
    try { return (await buildStatus(validateActor(actor))).eventReady; }
    catch { return false; }
  }

  return Object.freeze({ getStatus, confirm, isReady });
}
