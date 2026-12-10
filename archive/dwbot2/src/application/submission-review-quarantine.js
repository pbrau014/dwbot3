import { randomUUID } from 'node:crypto';

const submissionIdPattern = /^[A-Za-z0-9_-]{1,100}$/;
const quarantineIdPattern = /^[a-f0-9-]{36}$/;
const listLimit = 50;

function reject(code, status) {
  throw Object.assign(new Error(code), { code, status });
}

export function createSubmissionReviewQuarantine({ opened, transaction, cleanupRunning }) {
  const { db, repositories } = opened;
  const readSubmission = db.prepare('SELECT event_id AS eventId FROM submissions WHERE submission_id = ?');
  const fields = `quarantine_id AS quarantineId, submission_id AS submissionId, reason,
    quarantined_at AS quarantinedAt, restored_at AS restoredAt`;
  const readActive = db.prepare(`SELECT ${fields} FROM submission_review_quarantine
    WHERE submission_id = ? AND restored_at IS NULL`);
  const readRecent = db.prepare(`SELECT ${fields} FROM submission_review_quarantine
    WHERE restored_at IS NULL ORDER BY quarantined_at DESC, quarantine_id DESC LIMIT ?`);
  const readRow = db.prepare(`SELECT ${fields} FROM submission_review_quarantine WHERE quarantine_id = ?`);
  const insert = db.prepare(`INSERT INTO submission_review_quarantine
    (quarantine_id, submission_id, reason, quarantined_at) VALUES (?, ?, ?, ?)`);
  const restore = db.prepare('UPDATE submission_review_quarantine SET restored_at = ? WHERE quarantine_id = ?');
  const pendingCleanup = db.prepare(`SELECT 1 FROM evidence_records WHERE submission_id = ? AND deletion_state = 'pending' LIMIT 1`);

  function requireAdministrator(actor) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim()) {
      reject('not_authorized', 403);
    }
  }

  function requireSubmission(submissionId) {
    if (typeof submissionId !== 'string' || !submissionIdPattern.test(submissionId)) reject('invalid_quarantine_submission', 400);
    const submission = readSubmission.get(submissionId);
    if (!submission) reject('quarantine_submission_not_found', 404);
    return submission;
  }

  function list({ actor, submissionId }) {
    requireAdministrator(actor);
    if (submissionId !== undefined) {
      requireSubmission(submissionId);
      const row = readActive.get(submissionId);
      return { items: row ? [row] : [], hasMore: false };
    }
    const rows = readRecent.all(listLimit + 1);
    return { items: rows.slice(0, listLimit), hasMore: rows.length > listLimit };
  }

  function change({ actor, submissionId, action, reason, quarantineId }) {
    requireAdministrator(actor);
    const creating = action === 'quarantine';
    if (!creating && action !== 'undo') reject('invalid_quarantine_request', 400);
    if (creating && (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500)) {
      reject('invalid_quarantine_reason', 400);
    }
    if (!creating && (typeof quarantineId !== 'string' || !quarantineIdPattern.test(quarantineId))) {
      reject('invalid_quarantine_request', 400);
    }
    return transaction(() => {
      const { eventId } = requireSubmission(submissionId);
      if (cleanupRunning()) reject('quarantine_cleanup_busy', 409);
      const previous = readActive.get(submissionId);
      const occurredAt = new Date().toISOString();
      if (creating) {
        if (previous) reject('quarantine_already_active', 409);
        if (pendingCleanup.get(submissionId)) reject('quarantine_evidence_pending', 409);
        quarantineId = randomUUID();
        insert.run(quarantineId, submissionId, reason.trim(), occurredAt);
      } else {
        if (!previous || previous.quarantineId !== quarantineId) reject('quarantine_changed', 409);
        restore.run(occurredAt, quarantineId);
      }
      const row = readRow.get(quarantineId);
      repositories.adminAudit.insertInTransaction({
        actor, occurredAt, targetType: 'submission', targetId: submissionId,
        action: creating ? 'submission.review.quarantine' : 'submission.review.quarantine.undo',
        before: { quarantined: Boolean(previous) },
        after: { quarantined: creating, eventId, quarantineId },
      });
      return row;
    });
  }

  return Object.freeze({ list, change, holds: submissionId => Boolean(readActive.get(submissionId)) });
}
