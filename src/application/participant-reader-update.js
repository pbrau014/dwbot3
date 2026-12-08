import { encodeCompactPublicSnapshot } from '../feed/signed-public-snapshot.js';

const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const DISCORD_USER_ID = /^\d{17,24}$/;
const READABLE_EVENT_STATUSES = new Set(['scheduled', 'active', 'paused', 'closed', 'archived']);
const MAX_DISCORD_REPLY_CHARS = 1750;
const RATE_LIMIT_MS = 15_000;

export function createParticipantReaderUpdateService({ eventsRepository, projection, signer, clock = () => Date.now() } = {}) {
  if (typeof eventsRepository?.findParticipantEventByCode !== 'function' || typeof eventsRepository?.getEventDetails !== 'function' ||
      typeof projection?.buildPreview !== 'function' || typeof signer?.sign !== 'function') {
    throw new Error('Participant membership, public projection, and protected signing services are required.');
  }
  if (typeof clock !== 'function') throw new Error('Participant Reader update clock is invalid.');
  const recentRequests = new Map();

  async function issueUpdate({ discordUserId, eventCode, baseSequence } = {}) {
    const code = typeof eventCode === 'string' ? eventCode.trim().toUpperCase() : '';
    if (!DISCORD_USER_ID.test(discordUserId || '') || !EVENT_CODE.test(code)) return null;
    const membership = eventsRepository.findParticipantEventByCode({ discordUserId, eventCode: code });
    if (!membership || !READABLE_EVENT_STATUSES.has(membership.status) || membership.eventCode !== code) return null;
    const details = eventsRepository.getEventDetails({ eventId: membership.eventId });
    if (!details?.event || details.event.eventCode !== code || !READABLE_EVENT_STATUSES.has(details.event.status)) return null;
    const now = clock();
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('Participant Reader update clock is invalid.');
    const requestKey = `${discordUserId}:${code}`;
    const lastRequest = recentRequests.get(requestKey);
    if (lastRequest !== undefined && now - lastRequest < RATE_LIMIT_MS) return Object.freeze({ status: 'rate_limited' });
    if (recentRequests.size >= 512) recentRequests.delete(recentRequests.keys().next().value);
    recentRequests.set(requestKey, now);
    const snapshot = projection.buildPreview({ eventId: membership.eventId });
    if (!snapshot?.event || snapshot.event.eventCode !== code || !Number.isSafeInteger(snapshot.sourceVersion)) return null;
    const envelope = await signer.sign(snapshot, { baseSequence });
    const compactText = encodeCompactPublicSnapshot(envelope);
    if (compactText.length > MAX_DISCORD_REPLY_CHARS) {
      return Object.freeze({ status: 'too_large', eventCode: code, sourceVersion: snapshot.sourceVersion });
    }
    return Object.freeze({ status: 'ready', eventCode: code, sourceVersion: snapshot.sourceVersion,
      updateSequence: envelope.updateSequence ?? null, compactText });
  }

  return Object.freeze({ issueUpdate, supportsDelta: signer.supportsDelta === true });
}
