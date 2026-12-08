const ID = /^[A-Za-z0-9_-]{1,100}$/;
const RECIPIENT_ROLES = new Set(['participant', 'captain']);

export function createParticipantViewerInviteService({ eventsRepository, publicationRepository, createViewerCode, auditRepository, clock = () => Date.now() } = {}) {
  if (typeof eventsRepository?.getEventDetails !== 'function' || typeof publicationRepository?.getFeedTarget !== 'function') {
    throw new Error('Local event and participant-feed repositories are required.');
  }
  if (typeof createViewerCode !== 'function' || typeof auditRepository?.append !== 'function') {
    throw new Error('Protected viewer-code issuance and audit adapters are required.');
  }
  const recent = new Map();
  const inFlight = new Map();

  async function issue({ actor, eventId, participantId } = {}) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim()) {
      throw new Error('Organizer-issued viewer invitations require an administrator.');
    }
    if (!ID.test(eventId || '') || !ID.test(participantId || '')) throw new Error('Event or participant identity is invalid.');
    const details = eventsRepository.getEventDetails({ eventId });
    if (!details || details.event?.status !== 'active') throw new Error('Viewer invitations require an active event.');
    const participant = details.participants.find((item) => item.participantId === participantId && RECIPIENT_ROLES.has(item.eventRole));
    if (!participant) throw new Error('An active event participant was not found.');
    const feed = publicationRepository.getFeedTarget({ eventId });
    if (!feed?.enabled || typeof feed.endpoint !== 'string') throw new Error('The participant feed is not enabled for this event.');

    const key = eventId + ':' + participantId;
    const active = inFlight.get(key);
    if (active) return active;
    const now = clock();
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('Viewer invitation clock is invalid.');
    const cutoff = now - 15 * 60 * 1000;
    const prior = (recent.get(key) || []).filter((entry) => entry.issuedAt > cutoff);
    if (prior.length >= 3) throw new Error('A viewer invitation was issued too many times for this participant.');
    const reservation = { issuedAt: now };
    prior.push(reservation);
    recent.set(key, prior);
    const operation = (async () => {
      try {
        const issued = await createViewerCode({ feedEndpoint: feed.endpoint, eventCode: details.event.eventCode, participantId, lifetimeMs: 10 * 60 * 1000 });
        const completedAt = clock();
        if (!issued || issued.eventCode !== details.event.eventCode || typeof issued.code !== 'string' || !/^[A-Za-z0-9_-]{20,64}$/.test(issued.code) ||
            !Number.isSafeInteger(issued.expiresAt) || !Number.isSafeInteger(completedAt) || issued.expiresAt <= completedAt) {
          throw new Error('The feed returned an invalid viewer invitation.');
        }
        const createdAt = new Date(completedAt).toISOString();
        await auditRepository.append({
          actor, action: 'participant.viewer_invite.issue', targetType: 'event_roster', targetId: participantId,
          occurredAt: createdAt, after: { eventId, eventCode: details.event.eventCode, expiresAt: issued.expiresAt, delivery: 'organizer_private_message' },
        });
        return Object.freeze({ eventCode: details.event.eventCode, participantName: participant.displayName, code: issued.code, expiresAt: issued.expiresAt });
      } catch (error) {
        const retained = (recent.get(key) || []).filter((entry) => entry !== reservation && entry.issuedAt > cutoff);
        if (retained.length) recent.set(key, retained); else recent.delete(key);
        throw error;
      }
    })();
    inFlight.set(key, operation);
    try { return await operation; }
    finally { if (inFlight.get(key) === operation) inFlight.delete(key); }
  }

  return Object.freeze({ issue });
}
