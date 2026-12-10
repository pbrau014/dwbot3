const ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_JSON_BYTES = 32 * 1024;
const DRAFT_STATUS = new Set(['in_progress', 'complete_for_host_review', 'abandoned']);

function requiredText(value, label, maxLength) {
  if (typeof value !== 'string') throw new Error('A valid ' + label + ' is required.');
  const result = value.trim();
  if (!result || result.length > maxLength || /[\u0000-\u001f\u007f]/.test(result)) throw new Error('A valid ' + label + ' is required.');
  return result;
}

function identifier(value) {
  const result = requiredText(value, 'organizer setup draft ID', 80);
  if (!ID.test(result)) throw new Error('A valid organizer setup draft ID is required.');
  return result;
}

function timestamp(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error(label + ' must be normalized UTC.');
  }
  return value;
}

function encodeAnswers(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error('Organizer questionnaire answers must be a plain object.');
  }
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json, 'utf8') > MAX_JSON_BYTES) throw new Error('Organizer questionnaire answers exceed the size limit.');
  return json;
}

function mapDraft(row) {
  return Object.freeze({
    draftId: row.setup_draft_id,
    registryVersion: row.registry_version,
    answers: Object.freeze(JSON.parse(row.answers_json)),
    status: row.status,
    revision: row.revision,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedForReviewAt: row.completed_for_review_at,
  });
}

function mapReview(row) {
  if (!row) return null;
  return Object.freeze({
    reviewId: row.review_id,
    setupDraftId: row.setup_draft_id,
    draftRevision: row.draft_revision,
    registryVersion: row.registry_version,
    sourceRuleCatalogVersion: row.source_rule_catalog_version,
    artifactSha256: row.artifact_sha256,
    decision: row.decision,
    reviewerIdentity: row.reviewer_identity,
    reviewedAt: row.reviewed_at,
    reason: row.reason,
  });
}

export function createOrganizerSetupDraftsRepository({ db, adminAudit } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function' ||
      typeof adminAudit?.insertInTransaction !== 'function') {
    throw new Error('An open DWBOT organizer setup/audit persistence context is required.');
  }
  const byId = db.prepare('SELECT * FROM organizer_setup_drafts WHERE setup_draft_id = ?');
  const latestOpen = db.prepare("SELECT * FROM organizer_setup_drafts WHERE status IN ('in_progress', 'complete_for_host_review') ORDER BY updated_at DESC, setup_draft_id DESC LIMIT 1");
  const latestReview = db.prepare('SELECT * FROM organizer_setup_reviews WHERE setup_draft_id = ? ORDER BY draft_revision DESC, reviewed_at DESC, review_id DESC LIMIT 1');
  const reviewAtRevision = db.prepare('SELECT review_id FROM organizer_setup_reviews WHERE setup_draft_id = ? AND draft_revision = ?');
  const currentDraftState = db.prepare('SELECT revision, status, registry_version FROM organizer_setup_drafts WHERE setup_draft_id = ?');
  const insert = db.prepare('INSERT INTO organizer_setup_drafts (setup_draft_id, registry_version, answers_json, status, revision, created_by, updated_by, created_at, updated_at, completed_for_review_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)');
  const update = db.prepare('UPDATE organizer_setup_drafts SET registry_version = ?, answers_json = ?, status = ?, revision = revision + 1, updated_by = ?, updated_at = ?, completed_for_review_at = ? WHERE setup_draft_id = ? AND revision = ?');
  const insertReview = db.prepare('INSERT INTO organizer_setup_reviews (review_id, setup_draft_id, draft_revision, registry_version, source_rule_catalog_version, artifact_sha256, decision, reviewer_identity, reviewed_at, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');

  function createDraftWithAudit({ draft, audit } = {}) {
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error('Organizer setup draft is invalid.');
    const values = {
      id: identifier(draft.draftId),
      registryVersion: requiredText(draft.registryVersion, 'questionnaire registry version', 80),
      answersJson: encodeAnswers(draft.answers),
      status: draft.status,
      createdBy: requiredText(draft.createdBy, 'draft creator identity', 100),
      updatedBy: requiredText(draft.updatedBy, 'draft editor identity', 100),
      createdAt: timestamp(draft.createdAt, 'Draft creation time'),
      updatedAt: timestamp(draft.updatedAt, 'Draft update time'),
      completedForReviewAt: draft.completedForReviewAt === null ? null : timestamp(draft.completedForReviewAt, 'Draft review time'),
    };
    if (!DRAFT_STATUS.has(values.status) || (values.status === 'complete_for_host_review') !== (values.completedForReviewAt !== null)) {
      throw new Error('Organizer setup draft status is invalid.');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      insert.run(values.id, values.registryVersion, values.answersJson, values.status, values.createdBy, values.updatedBy,
        values.createdAt, values.updatedAt, values.completedForReviewAt);
      adminAudit.insertInTransaction(audit);
      db.exec('COMMIT');
      return mapDraft(byId.get(values.id));
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function updateDraftWithAudit({ draft, expectedRevision, audit } = {}) {
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error('Organizer setup draft is invalid.');
    const values = {
      id: identifier(draft.draftId),
      registryVersion: requiredText(draft.registryVersion, 'questionnaire registry version', 80),
      answersJson: encodeAnswers(draft.answers),
      status: draft.status,
      updatedBy: requiredText(draft.updatedBy, 'draft editor identity', 100),
      updatedAt: timestamp(draft.updatedAt, 'Draft update time'),
      completedForReviewAt: draft.completedForReviewAt === null ? null : timestamp(draft.completedForReviewAt, 'Draft review time'),
    };
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new Error('Expected draft revision is invalid.');
    if (!DRAFT_STATUS.has(values.status) || (values.status === 'complete_for_host_review') !== (values.completedForReviewAt !== null)) {
      throw new Error('Organizer setup draft status is invalid.');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = update.run(values.registryVersion, values.answersJson, values.status, values.updatedBy,
        values.updatedAt, values.completedForReviewAt, values.id, expectedRevision);
      if (result.changes !== 1) {
        if (!byId.get(values.id)) throw new Error('Organizer setup draft was not found.');
        throw new Error('Organizer setup draft revision conflict.');
      }
      adminAudit.insertInTransaction(audit);
      db.exec('COMMIT');
      return mapDraft(byId.get(values.id));
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function getDraft({ draftId } = {}) {
    const row = byId.get(identifier(draftId));
    return row ? mapDraft(row) : null;
  }

  function getLatestOpenDraft() {
    const row = latestOpen.get();
    return row ? mapDraft(row) : null;
  }

  function getLatestReviewForDraft({ draftId } = {}) {
    return mapReview(latestReview.get(identifier(draftId)));
  }

  function createReviewWithAudit({ review, audit } = {}) {
    if (!review || typeof review !== 'object' || Array.isArray(review)) throw new Error('Organizer setup review is invalid.');
    const values = {
      reviewId: identifier(review.reviewId),
      draftId: identifier(review.setupDraftId),
      draftRevision: review.draftRevision,
      registryVersion: requiredText(review.registryVersion, 'questionnaire registry version', 80),
      sourceRuleCatalogVersion: requiredText(review.sourceRuleCatalogVersion, 'source rule catalog version', 80),
      artifactSha256: requiredText(review.artifactSha256, 'artifact SHA-256', 64),
      decision: review.decision,
      reviewerIdentity: requiredText(review.reviewerIdentity, 'reviewer identity', 100),
      reviewedAt: timestamp(review.reviewedAt, 'Review time'),
      reason: review.reason == null ? null : requiredText(review.reason, 'review reason', 500),
    };
    if (!Number.isSafeInteger(values.draftRevision) || values.draftRevision < 1 ||
        !/^[a-f0-9]{64}$/.test(values.artifactSha256) ||
        !['approved_for_prerequisites', 'changes_requested'].includes(values.decision) ||
        (values.decision === 'changes_requested') !== (values.reason !== null)) {
      throw new Error('Organizer setup review fields are invalid.');
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const draftState = currentDraftState.get(values.draftId);
      if (!draftState) throw new Error('Organizer setup draft was not found.');
      if (draftState.revision !== values.draftRevision || draftState.registry_version !== values.registryVersion) {
        throw new Error('Organizer setup draft revision conflict.');
      }
      if (draftState.status !== 'complete_for_host_review') throw new Error('Organizer setup draft must be complete before review.');
      if (reviewAtRevision.get(values.draftId, values.draftRevision)) throw new Error('Organizer setup revision has already been reviewed.');
      insertReview.run(values.reviewId, values.draftId, values.draftRevision, values.registryVersion,
        values.sourceRuleCatalogVersion, values.artifactSha256, values.decision, values.reviewerIdentity,
        values.reviewedAt, values.reason);
      adminAudit.insertInTransaction(audit);
      db.exec('COMMIT');
      return mapReview(latestReview.get(values.draftId));
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return Object.freeze({ createDraftWithAudit, updateDraftWithAudit, getDraft, getLatestOpenDraft, getLatestReviewForDraft, createReviewWithAudit });
}
