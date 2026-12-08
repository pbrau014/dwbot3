const ID = /^[A-Za-z0-9_-]{1,80}$/;
const SHA256 = /^[a-f0-9]{64}$/;

function requiredText(value, label, limit) {
  if (typeof value !== 'string') throw new Error(label + ' is invalid.');
  const result = value.trim();
  if (!result || result.length > limit || /[\u0000-\u001f\u007f]/.test(result)) throw new Error(label + ' is invalid.');
  return result;
}

function validTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error('Readiness confirmation time must be UTC.');
  return value;
}

function mapConfirmation(row) {
  if (!row) return null;
  return Object.freeze({
    confirmationId: row.confirmation_id,
    setupDraftId: row.setup_draft_id,
    draftRevision: row.draft_revision,
    registryVersion: row.registry_version,
    sourceRuleCatalogVersion: row.source_rule_catalog_version,
    artifactSha256: row.artifact_sha256,
    reviewId: row.review_id,
    readinessFingerprint: row.readiness_fingerprint,
    confirmedBy: row.confirmed_by,
    confirmedAt: row.confirmed_at,
  });
}

export function createOrganizerSetupReadinessRepository({ db, adminAudit } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function' || typeof adminAudit?.insertInTransaction !== 'function') {
    throw new Error('An organizer setup readiness persistence context is required.');
  }

  const selectByFingerprint = db.prepare(`SELECT * FROM organizer_setup_readiness_confirmations
    WHERE setup_draft_id = ? AND draft_revision = ? AND readiness_fingerprint = ?`);
  const currentDraft = db.prepare('SELECT revision, registry_version, status FROM organizer_setup_drafts WHERE setup_draft_id = ?');
  const approvedReview = db.prepare(`SELECT review_id, artifact_sha256, source_rule_catalog_version
    FROM organizer_setup_reviews WHERE review_id = ? AND setup_draft_id = ? AND draft_revision = ? AND decision = 'approved_for_prerequisites'`);
  const insertConfirmation = db.prepare(`INSERT INTO organizer_setup_readiness_confirmations
    (confirmation_id, setup_draft_id, draft_revision, registry_version, source_rule_catalog_version,
     artifact_sha256, review_id, readiness_fingerprint, confirmed_by, confirmed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  function getConfirmationByFingerprint({ setupDraftId, draftRevision, readinessFingerprint } = {}) {
    if (!ID.test(setupDraftId || '') || !Number.isSafeInteger(draftRevision) || draftRevision < 1 || !SHA256.test(readinessFingerprint || '')) {
      throw new Error('Readiness confirmation lookup is invalid.');
    }
    return mapConfirmation(selectByFingerprint.get(setupDraftId, draftRevision, readinessFingerprint));
  }

  function createConfirmationWithAudit({ confirmation, audit } = {}) {
    if (!confirmation || typeof confirmation !== 'object' || Array.isArray(confirmation)) throw new Error('Readiness confirmation is invalid.');
    const value = {
      id: requiredText(confirmation.confirmationId, 'Readiness confirmation ID', 80),
      draftId: requiredText(confirmation.setupDraftId, 'Setup draft ID', 80),
      revision: confirmation.draftRevision,
      registryVersion: requiredText(confirmation.registryVersion, 'Questionnaire registry version', 80),
      sourceVersion: requiredText(confirmation.sourceRuleCatalogVersion, 'Source rule catalog version', 80),
      artifactSha256: requiredText(confirmation.artifactSha256, 'Generated artifact SHA-256', 64),
      reviewId: requiredText(confirmation.reviewId, 'Review ID', 80),
      fingerprint: requiredText(confirmation.readinessFingerprint, 'Readiness fingerprint', 64),
      actor: requiredText(confirmation.confirmedBy, 'Confirming administrator', 100),
      time: validTimestamp(confirmation.confirmedAt),
    };
    if (!ID.test(value.id) || !ID.test(value.draftId) || !ID.test(value.reviewId) ||
        !Number.isSafeInteger(value.revision) || value.revision < 1 ||
        !SHA256.test(value.artifactSha256) || !SHA256.test(value.fingerprint)) {
      throw new Error('Readiness confirmation fields are invalid.');
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const draft = currentDraft.get(value.draftId);
      if (!draft || draft.revision !== value.revision || draft.registry_version !== value.registryVersion || draft.status !== 'complete_for_host_review') {
        throw new Error('Organizer setup revision changed before readiness was recorded.');
      }
      const review = approvedReview.get(value.reviewId, value.draftId, value.revision);
      if (!review || review.artifact_sha256 !== value.artifactSha256 || review.source_rule_catalog_version !== value.sourceVersion) {
        throw new Error('The current generated rules do not have an approved administrator review.');
      }
      insertConfirmation.run(value.id, value.draftId, value.revision, value.registryVersion, value.sourceVersion,
        value.artifactSha256, value.reviewId, value.fingerprint, value.actor, value.time);
      adminAudit.insertInTransaction(audit);
      db.exec('COMMIT');
      return mapConfirmation(selectByFingerprint.get(value.draftId, value.revision, value.fingerprint));
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return Object.freeze({ getConfirmationByFingerprint, createConfirmationWithAudit });
}
