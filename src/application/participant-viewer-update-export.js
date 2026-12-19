import { createHash } from 'node:crypto';
import { tournamentDate } from '../context/tournament-clock.js';
import { finalRevision, usesReviewedFinals } from '../persistence/evening-results.js';
import { encodeCompactPublicSnapshot } from '../feed/signed-public-snapshot.js';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const MAX_TEXT_DELIVERY = 1800;

function snapshotDigest(snapshot) {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

// A signed download is preparation only. Publication requires a separate administrator attestation.
export function offlinePublication(opened, projection, eventId, confirmation = null) {
  if (!confirmation) return readOrRecordDelivery(opened, projection, eventId, null);
  const { db } = opened;
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = readOrRecordDelivery(opened, projection, eventId, confirmation);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function readOrRecordDelivery(opened, projection, eventId, confirmation) {
  const { db, repositories } = opened;
  const snapshot = projection.buildPreview({ eventId, requireCoherentRoundRevision: true });
  const digest = snapshotDigest(snapshot);
  const latest = action => db.prepare(`SELECT rowid, occurred_at, redacted_after_json FROM admin_audit_events
    WHERE target_type='event' AND target_id=? AND actor_role='administrator' AND action=?
    ORDER BY rowid DESC LIMIT 1`).get(eventId, action);
  const approval = latest('evening.publish');
  if (usesReviewedFinals(db, eventId)) {
    const rows = repositories.publicTournamentProjection.getPublicProjectionRows({ eventId, organizerPreview: true });
    if (!approval || !finalRevision(db, eventId, rows).approved) return null;
  }
  const prior = latest('participant.viewer_update.delivered');
  const previous = prior && JSON.parse(prior.redacted_after_json);
  const current = previous?.snapshotDigest === digest && prior.rowid > (approval?.rowid ?? 0)
    ? { last_published_at: prior.occurred_at } : null;
  if (!confirmation) return current;
  const { actor, sha256 } = confirmation;
  const download = latest('participant.viewer_update.export');
  const data = download && JSON.parse(download.redacted_after_json);
  if (actor?.role !== 'administrator' || !/^[a-f0-9]{64}$/.test(sha256) ||
      data?.sha256 !== sha256 || data.snapshotDigest !== digest || !data.fullUpdate || download.rowid <= (approval?.rowid ?? 0) ||
      !snapshot.standings.some(row => Number.isSafeInteger(row.scoreTotalMicrounits))) return null;
  if (current) return current;
  const occurredAt = tournamentDate().toISOString();
  if (occurredAt < download.occurred_at) return null;
  repositories.adminAudit.insertInTransaction({ actor, action: 'participant.viewer_update.delivered', targetType: 'event',
    targetId: eventId, occurredAt, after: { sha256, snapshotDigest: digest, sourceVersion: snapshot.sourceVersion } });
  return { last_published_at: occurredAt };
}

export function createParticipantViewerUpdateExportService({ eventsRepository, projection, signer, auditRepository, clock = () => new Date() } = {}) {
  if (typeof eventsRepository?.getEventDetails !== 'function' || typeof projection?.buildPreview !== 'function' ||
      typeof signer?.sign !== 'function' || typeof auditRepository?.append !== 'function') {
    throw new Error('Event, participant projection, signing, and administrator audit services are required.');
  }
  async function exportUpdate({ actor, eventId, baseSequence } = {}) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim()) throw new Error('Participant viewer updates require an administrator.');
    if (!ID.test(eventId || '')) throw new Error('Event identity is invalid.');
    const details = eventsRepository.getEventDetails({ eventId });
    const event = details?.event;
    if (!event) throw new Error('Event was not found.');
    if (!['scheduled', 'active', 'paused', 'closed', 'archived'].includes(event.status)) throw new Error('Participant viewer updates require a configured readable event.');
    if (!EVENT_CODE.test(event.eventCode || '')) throw new Error('Event does not have a valid public event code.');
    const snapshot = projection.buildPreview({ eventId });
    if (snapshot.event.eventCode !== event.eventCode) throw new Error('Participant projection does not match the selected event.');
    const envelope = await signer.sign(snapshot, { baseSequence });
    const compactText = encodeCompactPublicSnapshot(envelope);
    const content = Buffer.from(JSON.stringify(envelope, null, 2) + '\n', 'utf8');
    if (content.byteLength > 300 * 1024) throw new Error('Signed participant update exceeds its file size limit.');
    const exportedAt = clock().toISOString();
    const sha256 = createHash('sha256').update(content).digest('hex');
    await auditRepository.append({ actor, action: 'participant.viewer_update.export', targetType: 'event', targetId: eventId,
      occurredAt: exportedAt, after: { eventCode: event.eventCode, sourceVersion: snapshot.sourceVersion, keyId: envelope.keyId, sha256, byteLength: content.byteLength,
        fullUpdate: baseSequence === undefined && Boolean(envelope.snapshot), snapshotDigest: snapshotDigest(snapshot) } });
    return Object.freeze({ fileName: `dwbot-update-${event.eventCode}-v${snapshot.sourceVersion}.json`, content, envelope, sha256,
      sourceVersion: snapshot.sourceVersion, eventCode: event.eventCode, exportedAt,
      compactText: compactText.length <= MAX_TEXT_DELIVERY ? compactText : null, compactTextLimit: MAX_TEXT_DELIVERY });
  }
  return Object.freeze({ exportUpdate });
}
