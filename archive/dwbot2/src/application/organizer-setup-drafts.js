import { createHash, randomUUID } from 'node:crypto';
import { QUESTIONNAIRE_CATALOG, evaluateQuestionnaireAnswers } from '../setup/tournament-questionnaire.js';
import { buildQuestionnaireDerivedArtifacts } from '../domain/questionnaire-derived-artifacts.js';
import { createWriteQueue } from '../persistence/write-queue.js';

const MAX_JSON_BYTES = 32 * 1024;

function validateActor(actor) {
  const identity = typeof actor?.identity === 'string' ? actor.identity.trim() : '';
  if (!identity || identity.length > 100 || actor?.role !== 'administrator') throw new Error('Organizer setup draft access is not authorized.');
  return Object.freeze({ identity, role: actor.role });
}

function validateAnswers(answers) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers) || Object.getPrototypeOf(answers) !== Object.prototype) {
    throw Object.assign(new Error('Organizer questionnaire answers must be an object.'), { code: 'invalid_questionnaire_answers' });
  }
  let json;
  try { json = JSON.stringify(answers); }
  catch { throw Object.assign(new Error('Organizer questionnaire answers cannot be serialized.'), { code: 'invalid_questionnaire_answers' }); }
  if (Buffer.byteLength(json, 'utf8') > MAX_JSON_BYTES) {
    throw Object.assign(new Error('Organizer questionnaire answers exceed the size limit.'), { code: 'invalid_questionnaire_answers' });
  }
  const evaluation = evaluateQuestionnaireAnswers(answers);
  if (evaluation.invalidAnswers.length > 0) {
    throw Object.assign(new Error('Organizer questionnaire answers contain invalid, unknown, or inapplicable values.'), {
      code: 'invalid_questionnaire_answers', validation: evaluation,
    });
  }
  return { answers, evaluation };
}

function validTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error('Organizer setup clock must return normalized UTC.');
  return value;
}

function auditRecord({ actor, action, draftId, registryVersion, revision, status, answers, occurredAt }) {
  return {
    actor,
    action,
    targetType: 'organizer_setup_draft',
    targetId: draftId,
    occurredAt,
    after: { registryVersion, revision, status, answeredQuestionIds: Object.keys(answers).sort() },
  };
}
function deriveArtifacts(draft, catalog) {
  if (!draft || draft.status !== 'complete_for_host_review') return null;
  return buildQuestionnaireDerivedArtifacts({
    answers: draft.answers,
    catalog,
    eventConfigVersion: draft.draftId + '.r' + draft.revision,
    generatedAt: draft.updatedAt,
  });
}

function artifactFingerprint(derivedArtifacts) {
  if (!derivedArtifacts) return null;
  return createHash('sha256').update(JSON.stringify(derivedArtifacts), 'utf8').digest('hex');
}

function reviewStateFor(draft, derivedArtifacts, repository) {
  if (!draft) return null;
  const currentArtifactSha256 = artifactFingerprint(derivedArtifacts);
  const priorReview = repository.getLatestReviewForDraft({ draftId: draft.draftId });
  let status = derivedArtifacts ? 'pending' : 'not_ready';
  if (priorReview) {
    const matchesCurrent = priorReview.draftRevision === draft.revision &&
      priorReview.registryVersion === draft.registryVersion &&
      priorReview.artifactSha256 === currentArtifactSha256 &&
      priorReview.sourceRuleCatalogVersion === derivedArtifacts?.rulePackage?.sourceRuleCatalogVersion;
    status = matchesCurrent ? priorReview.decision : 'stale';
  }
  return Object.freeze({
    status,
    review: priorReview,
    draftRevision: draft.revision,
    registryVersion: draft.registryVersion,
    sourceRuleCatalogVersion: derivedArtifacts?.rulePackage?.sourceRuleCatalogVersion || null,
    artifactSha256: currentArtifactSha256,
    eventReady: false,
  });
}

function reviewAuditRecord({ actor, draft, review, occurredAt }) {
  return {
    actor,
    action: 'organizer_setup.review',
    targetType: 'organizer_setup_review',
    targetId: review.reviewId,
    occurredAt,
    after: {
      setupDraftId: draft.draftId,
      draftRevision: draft.revision,
      registryVersion: draft.registryVersion,
      sourceRuleCatalogVersion: review.sourceRuleCatalogVersion,
      artifactSha256: review.artifactSha256,
      decision: review.decision,
      reason: review.reason,
    },
  };
}

export function createOrganizerSetupDraftService({ repository, authorize, writeQueue = createWriteQueue(), now = () => new Date().toISOString(), catalog = QUESTIONNAIRE_CATALOG } = {}) {
  if (!repository || typeof repository.createDraftWithAudit !== 'function' || typeof repository.updateDraftWithAudit !== 'function' ||
      typeof repository.getDraft !== 'function' || typeof repository.getLatestOpenDraft !== 'function' ||
      typeof repository.getLatestReviewForDraft !== 'function' || typeof repository.createReviewWithAudit !== 'function') {
    throw new Error('An organizer setup draft repository is required.');
  }
  if (typeof authorize !== 'function' || typeof now !== 'function') throw new Error('Organizer setup authorization and UTC clock callbacks are required.');

  async function authorizeActor(actor, operation) {
    const safeActor = validateActor(actor);
    if (await authorize(safeActor, Object.freeze({ operation })) !== true) throw new Error('Organizer setup draft access is not authorized.');
    return safeActor;
  }

  async function saveDraft({ draftId, expectedRevision, registryVersion, answers, actor } = {}, prepared = null) {
    const safeActor = await authorizeActor(actor, 'manage-organizer-setup');
    if (registryVersion !== catalog.registryVersion) throw new Error('Questionnaire catalog version is not current.');
    if (draftId !== undefined && (typeof draftId !== 'string' || !draftId.trim())) throw new Error('Organizer setup draft ID is invalid.');
    if (draftId === undefined && expectedRevision !== undefined) throw new Error('An expected revision requires an existing draft ID.');
    if (draftId !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) throw new Error('An expected revision is required when updating a draft.');
    const checked = validateAnswers(answers);
    const updatedAt = validTime(prepared?.updatedAt ?? now());
    const status = checked.evaluation.status === 'complete_for_host_review' ? 'complete_for_host_review' : 'in_progress';
    const completedForReviewAt = status === 'complete_for_host_review' ? updatedAt : null;
    const id = draftId || prepared?.draftId || randomUUID();
    const created = draftId === undefined;
    let draft;
    if (created) {
      const record = { draftId: id, registryVersion, answers: checked.answers, status, createdBy: safeActor.identity,
        updatedBy: safeActor.identity, createdAt: updatedAt, updatedAt, completedForReviewAt };
      draft = await writeQueue.run(() => repository.createDraftWithAudit({
        draft: record,
        audit: auditRecord({ actor: safeActor, action: 'organizer_setup.draft.create', draftId: id, registryVersion, revision: 1,
          status, answers: checked.answers, occurredAt: updatedAt }),
      }));
    } else {
      const existing = repository.getDraft({ draftId: id });
      if (!existing) throw new Error('Organizer setup draft was not found.');
      if (existing.registryVersion !== registryVersion) throw new Error('Questionnaire catalog version is not current for this draft.');
      const record = { draftId: id, registryVersion, answers: checked.answers, status, updatedBy: safeActor.identity, updatedAt, completedForReviewAt };
      draft = await writeQueue.run(() => repository.updateDraftWithAudit({
        draft: record, expectedRevision,
        audit: auditRecord({ actor: safeActor, action: 'organizer_setup.draft.update', draftId: id, registryVersion,
          revision: expectedRevision + 1, status, answers: checked.answers, occurredAt: updatedAt }),
      }));
    }
    const derivedArtifacts = deriveArtifacts(draft, catalog);
    return Object.freeze({ created, draft, evaluation: checked.evaluation, derivedArtifacts,
      reviewState: reviewStateFor(draft, derivedArtifacts, repository) });
  }

  async function getDraft({ draftId, actor } = {}) {
    const safeActor = await authorizeActor(actor, 'manage-organizer-setup');
    const draft = repository.getDraft({ draftId });
    if (!draft) throw new Error('Organizer setup draft was not found.');
    if (draft.registryVersion !== catalog.registryVersion) throw new Error('Questionnaire catalog version is not current for this draft.');
    const evaluation = evaluateQuestionnaireAnswers(draft.answers, catalog);
    const derivedArtifacts = deriveArtifacts(draft, catalog);
    return Object.freeze({ draft, evaluation, registryVersion: catalog.registryVersion, derivedArtifacts,
      reviewState: reviewStateFor(draft, derivedArtifacts, repository) });
  }

  async function getCurrentDraft({ actor } = {}) {
    await authorizeActor(actor, 'manage-organizer-setup');
    const draft = repository.getLatestOpenDraft();
    if (draft && draft.registryVersion !== catalog.registryVersion) throw new Error('Questionnaire catalog version is not current for this draft.');
    if (!draft) return null;
    const evaluation = evaluateQuestionnaireAnswers(draft.answers, catalog);
    const derivedArtifacts = deriveArtifacts(draft, catalog);
    return Object.freeze({ draft, evaluation, registryVersion: catalog.registryVersion, derivedArtifacts,
      reviewState: reviewStateFor(draft, derivedArtifacts, repository) });
  }

  async function reviewDraft({ draftId, expectedRevision, registryVersion, sourceRuleCatalogVersion, artifactSha256,
    decision, acknowledgeReview, reason, actor } = {}) {
    const safeActor = await authorizeActor(actor, 'review-organizer-setup');
    if (typeof draftId !== 'string' || !draftId.trim()) throw new Error('Organizer setup draft ID is invalid.');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new Error('An expected questionnaire revision is required for review.');
    if (registryVersion !== catalog.registryVersion) throw new Error('Questionnaire catalog version is not current.');
    if (acknowledgeReview !== true) throw new Error('The administrator must acknowledge review of the displayed rules and viewer preview.');
    if (!['approved_for_prerequisites', 'changes_requested'].includes(decision)) throw new Error('Organizer setup review decision is invalid.');
    if (typeof artifactSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(artifactSha256)) throw new Error('Organizer setup artifact SHA-256 is invalid.');
    if (decision === 'changes_requested' && (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500)) {
      throw new Error('A brief reason is required when requesting changes.');
    }
    if (decision === 'approved_for_prerequisites' && reason !== undefined && reason !== null) throw new Error('An approval reason is not accepted by this review action.');

    const draft = repository.getDraft({ draftId });
    if (!draft) throw new Error('Organizer setup draft was not found.');
    if (draft.registryVersion !== registryVersion) throw new Error('Questionnaire catalog version is not current for this draft.');
    if (draft.revision !== expectedRevision) throw new Error('Organizer setup draft revision conflict.');
    if (draft.status !== 'complete_for_host_review') throw new Error('Organizer setup draft must be complete before review.');
    const evaluation = evaluateQuestionnaireAnswers(draft.answers, catalog);
    const derivedArtifacts = deriveArtifacts(draft, catalog);
    const currentArtifactSha256 = artifactFingerprint(derivedArtifacts);
    if (artifactSha256 !== currentArtifactSha256 || sourceRuleCatalogVersion !== derivedArtifacts.rulePackage.sourceRuleCatalogVersion) {
      throw new Error('Organizer setup preview changed since it was displayed. Reload the preview before reviewing it.');
    }
    if (decision === 'approved_for_prerequisites' && derivedArtifacts.rulePackage.blockers.length > 0) {
      throw Object.assign(new Error('The rules preview has unresolved blockers and cannot be approved.'), {
        code: 'organizer_review_blocked', blockers: derivedArtifacts.rulePackage.blockers,
      });
    }

    const reviewedAt = validTime(now());
    const review = {
      reviewId: randomUUID(), setupDraftId: draft.draftId, draftRevision: draft.revision,
      registryVersion: draft.registryVersion, sourceRuleCatalogVersion: derivedArtifacts.rulePackage.sourceRuleCatalogVersion,
      artifactSha256: currentArtifactSha256, decision, reviewerIdentity: safeActor.identity, reviewedAt,
      reason: decision === 'changes_requested' ? reason.trim() : null,
    };
    await writeQueue.run(() => repository.createReviewWithAudit({
      review,
      audit: reviewAuditRecord({ actor: safeActor, draft, review, occurredAt: reviewedAt }),
    }));
    const reviewState = reviewStateFor(draft, derivedArtifacts, repository);
    return Object.freeze({ draft, evaluation, derivedArtifacts, review: reviewState.review, reviewState });
  }

  return Object.freeze({ saveDraft, getDraft, getCurrentDraft, reviewDraft });
}
