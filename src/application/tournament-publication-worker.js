import { validatePublicTournamentSnapshot } from '../feed/public-feed-contract.js';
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
    let selectedFeedClient = feedClient, outcome;
    try {
      if (typeof feedClientFactory === 'function') selectedFeedClient = await feedClientFactory(job.endpoint);
      const now=Date.parse(utc(clock()));
      const prepared=repository.preparePublicationPayload({destination:'feed',jobId:job.jobId,claimToken:job.claimToken,
        identity:JSON.stringify({eventId:job.eventId,sourceVersion:job.sourceVersion,endpoint:job.endpoint}),now,
        build() {
          const snapshot=projectionService.buildSnapshot({eventCode:opened.db.prepare('SELECT event_code FROM events WHERE event_id=?').get(job.eventId)?.event_code,
            sourceVersion:job.sourceVersion,publishedAt:job.createdAt,destination:'feed',endpoint:job.endpoint});
          validatePublicTournamentSnapshot(snapshot);
          return {bytes:JSON.stringify(snapshot),expiresAt:now+snapshotTtlMs};
        }});
      const snapshot=JSON.parse(prepared.bytes);
      await runWithTraceId(job.traceId || createTraceId(), () => selectedFeedClient.publishSnapshot({snapshot,expiresAt:prepared.expiresAt}));
      outcome={status:'sent',sha256:prepared.sha256};
    } catch (error) {
      outcome={status:error.retryable === false ? 'failed' : error.status === 409 || error.code === 'stale_projection_version' ? 'stale' : 'retry',errorCode:error.code || 'feed_unavailable'};
    } finally { selectedFeedClient?.clear?.(); }
    repository.finishFeedJob({jobId:job.jobId,claimToken:job.claimToken,...outcome,now:utc(clock())});
    return true;
  }
  async function publishOneDiscord() {
    if (!discordClient) return false;
    const job = repository.claimNextDiscordPublication({ now: utc(clock()) });
    if (!job) return false;
    let deliveryStarted=false,outcome;
    try {
      const identity=JSON.stringify({eventId:job.eventId,publicationId:job.publicationId,sourceVersion:job.sourceVersion,channelId:job.channelId,purpose:job.purpose,visibility:job.visibility});
      const prepared=job.interrupted
        ? repository.readDiscordReconciliationPayload({outboxId:job.outboxId,claimToken:job.claimToken,identity})
        : repository.preparePublicationPayload({destination:'discord',jobId:job.outboxId,claimToken:job.claimToken,
        identity,now:Date.parse(utc(clock())),
        build() {
          const eventCode=opened.db.prepare('SELECT event_code FROM events WHERE event_id=?').get(job.eventId)?.event_code;
          const snapshot=projectionService.buildSnapshot({eventCode,sourceVersion:job.sourceVersion,publishedAt:job.createdAt,destination:'discord',
            publicationId:job.publicationId,channelId:job.channelId,purpose:job.purpose,visibility:job.visibility});
          return {bytes:formatPublicTournamentMessage(snapshot).content,expiresAt:null};
        }});
      if (!job.interrupted) {
        repository.markDiscordDeliveryStarted({outboxId:job.outboxId,claimToken:job.claimToken,sha256:prepared.sha256,messageId:job.messageId});
        deliveryStarted=true;
      }
      const result = await runWithTraceId(job.traceId || createTraceId(), () => discordClient.publishMessage({
        channelId: job.channelId, messageId: job.messageId, content: prepared.bytes, idempotencyKey: job.publicationId + ':' + job.sourceVersion,
        durableReceipt: true, recoverReceipt: job.interrupted }));
      outcome={status:'sent',messageId:result.messageId,sha256:prepared.sha256};
    } catch (error) {
      // A rejected read during recovery cannot clear an earlier attempt.
      // Uncertain mutations still permit observation only, even across restart.
      const rejected=deliveryStarted && !job.interrupted && error.deliveryRejected===true;
      const uncertain=(deliveryStarted && !rejected) || job.interrupted;
      const status = deliveryStarted && !rejected ? 'retry' : error.retryable === false ? 'failed' :
        error.status === 409 || error.code === 'stale_projection_version' ? 'stale' : 'retry';
      const reason=({401:'discord_credential_rejected',403:'discord_permission_denied',
        404:'discord_destination_missing',429:'discord_rate_limited'})[error.status];
      const errorCode=reason || (uncertain?'discord_publication_reconciliation_unavailable':
        error.code==='stale_projection_version'?error.code:'discord_unavailable');
      outcome={status,errorCode,rejected,retryAfterMs:error.retryAfterMs};
    }
    repository.finishDiscordPublication({outboxId:job.outboxId,claimToken:job.claimToken,...outcome,now:utc(clock())});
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
