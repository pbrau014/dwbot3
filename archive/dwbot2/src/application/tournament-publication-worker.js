import { publicSnapshotSha256 } from '../feed/public-feed-contract.js';
import { createTournamentCompletion } from './tournament-completion.js';
import { formatPublicTournamentMessage } from '../discord/public-tournament-message.js';
import { createTraceId, runWithTraceId } from '../context/trace-context.js';

function utc(value) { return new Date(value).toISOString(); }
export function createTournamentPublicationWorker({ opened, projectionService, feedClient, feedClientFactory, discordClient, clock = () => new Date(), snapshotTtlMs = 24 * 60 * 60 * 1000 } = {}) {
  const repository = opened?.repositories?.publicationOutbox;
  if (!repository || !projectionService || typeof projectionService.buildSnapshot !== 'function') throw new Error('Publication persistence and projection services are required.');
  async function publishOneFeed() {
    if (!feedClient && typeof feedClientFactory !== 'function') return false;
    const job = repository.claimNextFeedJob({ now: utc(clock()) });
    if (!job) return false;
    let selectedFeedClient = feedClient;
    try {
      if (typeof feedClientFactory === 'function') selectedFeedClient = await feedClientFactory(job.endpoint);
      const snapshot = projectionService.buildSnapshot({ eventCode: opened.db.prepare('SELECT event_code FROM events WHERE event_id=?').get(job.eventId)?.event_code, sourceVersion: job.sourceVersion, publishedAt: job.createdAt });
      await runWithTraceId(job.traceId || createTraceId(), () => selectedFeedClient.publishSnapshot({ snapshot, expiresAt: Date.parse(utc(clock())) + snapshotTtlMs }));
      repository.finishFeedJob({ jobId: job.jobId, status: 'sent', sha256: publicSnapshotSha256(snapshot), now: utc(clock()) });
    } catch (error) {
      repository.finishFeedJob({ jobId: job.jobId, status: error.status === 409 || error.code === 'stale_projection_version' ? 'stale' : 'retry', errorCode: error.code || 'feed_unavailable', now: utc(clock()) });
    } finally { selectedFeedClient?.clear?.(); }
    return true;
  }
  async function publishOneDiscord() {
    if (!discordClient) return false;
    const job = repository.claimNextDiscordPublication({ now: utc(clock()) });
    if (!job) return false;
    try {
      const eventCode = opened.db.prepare('SELECT event_code FROM events WHERE event_id=?').get(job.eventId)?.event_code;
      const snapshot = projectionService.buildSnapshot({ eventCode, sourceVersion: job.sourceVersion, publishedAt: job.createdAt });
      const formatted = formatPublicTournamentMessage(snapshot);
      const result = await runWithTraceId(job.traceId || createTraceId(), () => discordClient.publishMessage({
        channelId: job.channelId, messageId: job.messageId, content: formatted.content, idempotencyKey: job.publicationId + ':' + job.sourceVersion,
        durableReceipt: true, recoverReceipt: job.interrupted }));
      repository.finishDiscordPublication({ outboxId: job.outboxId, status: 'sent', messageId: result.messageId, sha256: formatted.contentSha256, now: utc(clock()) });
    } catch (error) {
      const status = error.retryable === false ? 'failed' : error.status === 409 || error.code === 'stale_projection_version' ? 'stale' : 'retry';
      const errorCode = job.interrupted && status === 'retry' ? 'discord_publication_reconciliation_unavailable' : error.code || 'discord_unavailable';
      repository.finishDiscordPublication({ outboxId: job.outboxId, status, errorCode, now: utc(clock()) });
    }
    return true;
  }
  return Object.freeze({ publishOneFeed, publishOneDiscord, async publishPending({ limit = 20 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Publication drain limit is invalid.');
    let feed = 0; let discord = 0;
    for (let index = 0; index < limit; index += 1) {
      const progressed = await publishOneFeed(); if (!progressed) break; feed += 1;
    }
    for (let index = 0; index < limit; index += 1) {
      const progressed = await publishOneDiscord(); if (!progressed) break; discord += 1;
    }
    if (discordClient && opened.writeQueue) {
      const completion = createTournamentCompletion(opened);
      for (let index=0; index<limit; index++) {
        if (!await completion.publishOne(discordClient,clock())) break;
      }
    }
    return Object.freeze({ feedJobs: feed, discordJobs: discord });
  } });
}
