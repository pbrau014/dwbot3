import { createHash } from 'node:crypto';
import { encodeCompactPublicSnapshot } from '../feed/signed-public-snapshot.js';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const MAX_TEXT_DELIVERY = 1800;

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
      occurredAt: exportedAt, after: { eventCode: event.eventCode, sourceVersion: snapshot.sourceVersion, keyId: envelope.keyId, sha256, byteLength: content.byteLength } });
    return Object.freeze({ fileName: `dwbot-update-${event.eventCode}-v${snapshot.sourceVersion}.json`, content, envelope, sha256,
      sourceVersion: snapshot.sourceVersion, eventCode: event.eventCode, exportedAt,
      compactText: compactText.length <= MAX_TEXT_DELIVERY ? compactText : null, compactTextLimit: MAX_TEXT_DELIVERY });
  }
  return Object.freeze({ exportUpdate });
}
