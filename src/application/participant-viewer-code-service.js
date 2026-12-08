export function createParticipantViewerCodeService({ eventsRepository, interactionsRepository, feedClient, verifyInteraction, sendPrivateResponse, clock = () => Date.now() } = {}) {
  if (!eventsRepository || typeof eventsRepository.findActiveEventByCode !== 'function' || typeof eventsRepository.findActiveEventParticipant !== 'function') throw new Error('The local event identity repository is required.');
  if (!feedClient || typeof feedClient.createViewerCode !== 'function') throw new Error('The protected public feed client is required.');
  if (!interactionsRepository || typeof interactionsRepository.beginInteraction !== 'function' || typeof interactionsRepository.transitionOutcome !== 'function') throw new Error('Discord interaction idempotency persistence is required.');
  if (typeof verifyInteraction !== 'function' || typeof sendPrivateResponse !== 'function') throw new Error('Authenticated Discord interaction and private response adapters are required.');
  const recent = new Map();
  async function issueViewerCode({ interaction, eventCode } = {}) {
    const verified = await verifyInteraction(interaction);
    if (!verified || typeof verified.userId !== 'string' || verified.isApplicationInteraction !== true) throw new Error('A verified Discord application interaction is required.');
    const event = eventsRepository.findActiveEventByCode({ eventCode });
    if (!event) throw new Error('This event is not active.');
    const membership = eventsRepository.findActiveEventParticipant({ discordUserId: verified.userId, eventId: event.eventId });
    if (!membership) throw new Error('The requesting Discord account is not an active event participant.');
    const key = event.eventCode + ':' + verified.userId;
    const cutoff = clock() - 15 * 60 * 1000;
    const prior = (recent.get(key) || []).filter((time) => time > cutoff);
    if (prior.length >= 3) throw new Error('A new viewer code was requested too many times.');
    const interactionRecord = interactionsRepository.beginInteraction({
      interactionId: verified.interactionId, userId: verified.userId, eventId: event.eventId,
      commandOrAction: 'dwbot-view', receivedAt: new Date(clock()).toISOString(),
    });
    if (interactionRecord.duplicate) {
      await sendPrivateResponse(interaction, { ephemeral: true, content: 'This request was already handled. Use the DWBOT viewer command again if you need a new one-use code.' });
      return Object.freeze({ eventCode: event.eventCode, duplicate: true });
    }
    interactionsRepository.transitionOutcome({ interactionId: verified.interactionId, nextOutcome: 'processing' });
    try {
      const issued = await feedClient.createViewerCode({ eventCode: event.eventCode, participantId: membership.participantId, lifetimeMs: 10 * 60 * 1000 });
      await sendPrivateResponse(interaction, {
        ephemeral: true,
        content: `Participant viewer code for ${event.eventCode}: ${issued.code}\nIt expires in 10 minutes and can be used once. Enter it in the read-only DWBOT participant viewer. Do not share it.`,
      });
      prior.push(clock()); recent.set(key, prior);
      interactionsRepository.transitionOutcome({ interactionId: verified.interactionId, nextOutcome: 'succeeded', completedAt: new Date(clock()).toISOString() });
      return Object.freeze({ eventCode: event.eventCode, expiresAt: issued.expiresAt });
    } catch (error) {
      interactionsRepository.transitionOutcome({ interactionId: verified.interactionId, nextOutcome: 'failed', completedAt: new Date(clock()).toISOString() });
      throw error;
    }
  }
  return Object.freeze({ issueViewerCode });
}
