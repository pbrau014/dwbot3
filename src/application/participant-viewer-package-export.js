import { createHash } from 'node:crypto';
import { MAX_PARTICIPANT_PACKAGE_BYTES } from '../domain/participant-package-limits.js';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;

export function createParticipantViewerPackageExportService({ eventsRepository, projection = null, auditRepository, buildPackage, signer = null,
  gatewayUrl = null, getGatewayStatus = () => null, clock = () => new Date() } = {}) {
  if (typeof eventsRepository?.getEventDetails !== 'function') {
    throw new Error('The local event repository is required.');
  }
  if (typeof auditRepository?.append !== 'function' || typeof buildPackage !== 'function') {
    throw new Error('Administrator audit and package-build adapters are required.');
  }
  async function exportPackage({ actor, eventId } = {}) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim()) {
      throw new Error('Participant viewer package export requires an administrator.');
    }
    if (!ID.test(eventId || '')) throw new Error('Event identity is invalid.');
    const details = eventsRepository.getEventDetails({ eventId });
    if (!details || !['scheduled', 'active', 'paused', 'closed', 'archived'].includes(details.event?.status)) throw new Error('Participant viewer packages require a configured readable event.');
    if (!EVENT_CODE.test(details.event.eventCode || '')) throw new Error('The event does not have a valid public event code.');
    const signingTrust = typeof signer?.getPublicKey === 'function' ? await signer.getPublicKey() : null;
    const publicGatewayUrl = await readyGatewayUrl(typeof gatewayUrl === 'function' ? gatewayUrl() : gatewayUrl, getGatewayStatus);
    if (!signingTrust && !publicGatewayUrl) throw new Error('A protected event signing key or a fully verified participant gateway is required before building the viewer package.');
    let initialSnapshotEnvelope = null;
    let initialSnapshotSha256 = null;
    let initialSnapshotSourceVersion = null;
    if (signingTrust && typeof projection?.buildPreview === 'function' && typeof signer?.sign === 'function') {
      const snapshot = projection.buildPreview({ eventId });
      if (snapshot?.event?.eventCode !== details.event.eventCode) throw new Error('The initial participant snapshot does not match the selected event.');
      initialSnapshotEnvelope = await signer.sign(snapshot);
      if (initialSnapshotEnvelope?.keyId !== signingTrust.keyId) throw new Error('The initial participant snapshot signing key changed during package export.');
      initialSnapshotSha256 = createHash('sha256').update(JSON.stringify(initialSnapshotEnvelope)).digest('hex');
      initialSnapshotSourceVersion = snapshot.sourceVersion;
    }
    const archive = await buildPackage({ gatewayUrl: publicGatewayUrl, eventCode: details.event.eventCode, displayName: details.event.name || details.event.eventCode, eventId,
      ...(signingTrust ? { snapshotPublicKeyPem: signingTrust.publicKeyPem, snapshotKeyId: signingTrust.keyId } : {}),
      ...(initialSnapshotEnvelope ? { initialSnapshotEnvelope } : {}) });
    const archiveNameValid = typeof archive?.fileName === 'string' &&
      (archive.fileName === `participant-viewer-${details.event.eventCode}.zip` ||
        new RegExp(`^participant-viewer-${details.event.eventCode}-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\\.zip$`).test(archive.fileName));
    if (!archiveNameValid ||
        !Buffer.isBuffer(archive.bytes) || archive.bytes.length < 1 || archive.bytes.length > MAX_PARTICIPANT_PACKAGE_BYTES ||
        !Number.isSafeInteger(archive.fileCount) || archive.fileCount < 1 ||
        typeof archive.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(archive.sha256) ||
        createHash('sha256').update(archive.bytes).digest('hex') !== archive.sha256) {
      throw new Error('The participant package builder returned an invalid package archive.');
    }

    const builtAt = clock().toISOString();
    await auditRepository.append({
      actor,
      action: 'participant.viewer_package.export',
      targetType: 'event',
      targetId: eventId,
      occurredAt: builtAt,
      after: { eventCode: details.event.eventCode, fileName: archive.fileName, sha256: archive.sha256, byteLength: archive.bytes.length, fileCount: archive.fileCount,
        signedUpdateTrustConfigured: Boolean(signingTrust), snapshotKeyId: signingTrust?.keyId || null, gatewayConfigured: Boolean(publicGatewayUrl),
        initialSnapshotIncluded: Boolean(initialSnapshotEnvelope), initialSnapshotSourceVersion, initialSnapshotSha256 },
    });
    return Object.freeze({ ...archive, eventCode: details.event.eventCode, builtAt });
  }

  async function exportEventProfile({ actor, eventId } = {}) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim()) throw new Error('Participant event profile export requires an administrator.');
    if (!ID.test(eventId || '')) throw new Error('Event identity is invalid.');
    const details = eventsRepository.getEventDetails({ eventId });
    if (!details || !['scheduled', 'active', 'paused', 'closed', 'archived'].includes(details.event?.status)) throw new Error('Participant event profiles require a configured readable event.');
    if (!EVENT_CODE.test(details.event.eventCode || '')) throw new Error('The event does not have a valid public event code.');
    const signingTrust = typeof signer?.getPublicKey === 'function' ? await signer.getPublicKey() : null;
    const publicGatewayUrl = await readyGatewayUrl(gatewayUrl, getGatewayStatus);
    if (!signingTrust && !publicGatewayUrl) throw new Error('A protected event signing key or a fully verified participant gateway is required before exporting an event profile.');
    let initialSnapshot = null; let sourceVersion = null;
    if (signingTrust && typeof projection?.buildPreview === 'function' && typeof signer?.sign === 'function') {
      const snapshot = projection.buildPreview({ eventId });
      if (snapshot?.event?.eventCode !== details.event.eventCode) throw new Error('The participant snapshot does not match the selected event.');
      initialSnapshot = await signer.sign(snapshot);
      if (initialSnapshot?.keyId !== signingTrust.keyId) throw new Error('The participant signing key changed during profile export.');
      sourceVersion = snapshot.sourceVersion;
    }
    const displayName = typeof details.event.name === 'string' && details.event.name.trim() ? details.event.name.trim() : details.event.eventCode;
    if (displayName.length > 80 || /[<>\u0000-\u001f]/.test(displayName)) throw new Error('The participant event display name is invalid.');
    const profile = { schemaVersion: 1, eventCode: details.event.eventCode,
      displayName,
      gatewayUrl: publicGatewayUrl, ...(signingTrust ? { snapshotPublicKeyPem: signingTrust.publicKeyPem, snapshotKeyId: signingTrust.keyId } : {}),
      manifestVersion: 1, ...(initialSnapshot ? { initialSnapshot } : {}) };
    const bytes = Buffer.from(JSON.stringify(profile, null, 2) + '\n');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const fileName = `participant-event-profile-${details.event.eventCode}.json`;
    const exportedAt = clock().toISOString();
    await auditRepository.append({ actor, action: 'participant.viewer_event_profile.export', targetType: 'event', targetId: eventId,
      occurredAt: exportedAt, after: { eventCode: details.event.eventCode, fileName, sha256, byteLength: bytes.length,
        gatewayConfigured: Boolean(publicGatewayUrl), signingKeyId: signingTrust?.keyId || null, initialSnapshotIncluded: Boolean(initialSnapshot), sourceVersion } });
    return Object.freeze({ profile: Object.freeze(profile), bytes, sha256, fileName, eventCode: details.event.eventCode, exportedAt });
  }

  return Object.freeze({ exportPackage, exportEventProfile });
}

async function readyGatewayUrl(value, getStatus) {
  if (typeof getStatus !== 'function') throw new Error('Participant gateway readiness check is unavailable.');
  let status;
  try { status = await getStatus(); } catch { return null; }
  if (status?.state !== 'ready' || status?.routeState !== 'ready' || typeof value !== 'string') return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      ((url.port || status.routeHost) && status.routeHost !== url.host)) return null;
  return url.origin;
}
