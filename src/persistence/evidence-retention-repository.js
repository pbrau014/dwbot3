const ID = /^[A-Za-z0-9_-]{1,100}$/;
const SHA256 = /^[a-f0-9]{64}$/;
function validLogKey(value) {
  if (typeof value !== 'string') return false;
  const parts = value.split('/');
  return parts.length === 3 && parts[0] === 'participant-logs' && /^[a-z0-9_-]+$/i.test(parts[1]) && /^[a-z0-9_-]+[.]log$/i.test(parts[2]);
}
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PENDING_REASON = new Set(['host_selected_retention_expired']);
const DELETED_REASON = new Set(['verified_source_and_backup_removal']);

function validTimestamp(value, label) {
  if (typeof value !== 'string' || !UTC.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error(label + ' must be normalized UTC.');
  }
  return value;
}

function validActor(actor) {
  if (!actor || typeof actor !== 'object' || Array.isArray(actor) || actor.role !== 'administrator' ||
      typeof actor.identity !== 'string' || !actor.identity.trim() || actor.identity.trim().length > 100) {
    throw new Error('An authorized owner administrator is required for evidence retention changes.');
  }
  return Object.freeze({ identity: actor.identity.trim(), role: actor.role });
}

function validReason(value, allowed) {
  if (typeof value !== 'string' || !allowed.has(value)) throw new Error('Evidence retention reason code is invalid.');
  return value;
}

export function createEvidenceRetentionRepository({ db, adminAudit } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function' ||
      typeof adminAudit?.insertInTransaction !== 'function') {
    throw new Error('An open evidence/audit persistence context is required.');
  }
  const find = db.prepare(
    'SELECT evidence_id, submission_id, evidence_type, storage_key, content_sha256, byte_length, retention_class, retention_expires_at, deletion_state ' +
    'FROM evidence_records WHERE evidence_id = ?',
  );
  const lifecycleUpdate = db.prepare(
    'UPDATE evidence_records SET deletion_state = ? WHERE evidence_id = ? AND deletion_state = ? AND content_sha256 = ?',
  );
  const cannotRemove = db.prepare('SELECT 1 FROM submission_review_quarantine WHERE submission_id = ? AND restored_at IS NULL');

  function findLifecycle({ evidenceId } = {}) {
    if (typeof evidenceId !== 'string' || !ID.test(evidenceId)) throw new Error('Evidence ID is invalid.');
    const row = find.get(evidenceId);
    if (!row) return null;
    return Object.freeze({
      evidenceId: row.evidence_id,
      evidenceType: row.evidence_type,
      storageKey: row.storage_key,
      contentSha256: row.content_sha256,
      byteLength: row.byte_length,
      retentionClass: row.retention_class,
      retentionExpiresAt: row.retention_expires_at,
      deletionState: row.deletion_state,
    });
  }

  function transition({ evidenceId, expectedSha256, actor, occurredAt, from, to, reasonCode, removalProof = null } = {}) {
    if (typeof evidenceId !== 'string' || !ID.test(evidenceId)) throw new Error('Evidence ID is invalid.');
    if (typeof expectedSha256 !== 'string' || !SHA256.test(expectedSha256)) throw new Error('Evidence SHA-256 is invalid.');
    const trustedActor = validActor(actor);
    const timestamp = validTimestamp(occurredAt, 'Evidence lifecycle timestamp');
    const allowedReasons = to === 'pending' ? PENDING_REASON : DELETED_REASON;
    const reason = validReason(reasonCode, allowedReasons);
    if (to === 'deleted' && (!removalProof || removalProof.evidenceSha256 !== expectedSha256 ||
        removalProof.localFileAbsent !== true || removalProof.priorBackupCopiesExpired !== true)) {
      throw new Error('Verified local-file and prior-backup removal evidence is required before completion.');
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const row = find.get(evidenceId);
      if (!row) throw new Error('Evidence record was not found.');
      if (cannotRemove.get(row.submission_id)) throw new Error('Evidence belongs to a submission quarantined for review.');
      if (row.evidence_type !== 'participant_python_log') {
        throw new Error('Only participant python.log evidence is supported by this lifecycle operation.');
      }
      if (typeof row.storage_key !== 'string' || !validLogKey(row.storage_key)) {
        throw new Error('Participant python.log storage key is invalid for lifecycle changes.');
      }
      if (row.content_sha256 !== expectedSha256) throw new Error('Evidence hash does not match the lifecycle request.');
      if (!row.retention_expires_at || !Number.isFinite(Date.parse(row.retention_expires_at)) ||
          new Date(Date.parse(row.retention_expires_at)).toISOString() !== row.retention_expires_at || Date.parse(row.retention_expires_at) > Date.parse(timestamp)) {
        throw new Error('Evidence retention expiry is unresolved or not yet due.');
      }
      if (row.deletion_state === to) {
        db.exec('COMMIT');
        return to;
      }
      if (row.deletion_state !== from) throw new Error('Evidence must be pending before it can be marked deleted.');
      const changed = lifecycleUpdate.run(to, evidenceId, from, expectedSha256);
      if (changed.changes !== 1) throw new Error('Evidence lifecycle state changed concurrently.');
      adminAudit.insertInTransaction({
        actor: trustedActor,
        action: to === 'pending' ? 'evidence.retention.pending' : 'evidence.retention.deleted',
        targetType: 'evidence',
        targetId: evidenceId,
        occurredAt: timestamp,
        before: { deletionState: from },
        after: { deletionState: to, evidenceType: row.evidence_type },
      });
      db.exec('COMMIT');
      return to;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function markPending(input = {}) {
    return transition({ ...input, from: 'present', to: 'pending', reasonCode: validReason(input.reasonCode, PENDING_REASON) });
  }

  function markDeleted(input = {}) {
    return transition({ ...input, from: 'pending', to: 'deleted', reasonCode: validReason(input.reasonCode, DELETED_REASON) });
  }

  return Object.freeze({ findLifecycle, markPending, markDeleted });
}



