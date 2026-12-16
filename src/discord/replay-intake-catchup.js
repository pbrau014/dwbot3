import { createTraceId, getCurrentTraceId, runWithTraceId } from '../context/trace-context.js';

const DISCORD_EPOCH_MS = 1420070400000;
const PAGE_SIZE = 100;
const MAX_PAGES_PER_PASS = 10;
const MIN_MESSAGE_ID = /^[0-9]{17,24}$/;

function messageIdAt(timestamp) {
  // Gateway checkpoints are written after the dispatch is received. Leave a
  // safety window so a message arriving just before that checkpoint is replayed.
  const milliseconds = Date.parse(timestamp) - 60_000;
  if (!Number.isFinite(milliseconds) || milliseconds < DISCORD_EPOCH_MS) return null;
  const snowflake = (BigInt(milliseconds - DISCORD_EPOCH_MS) << 22n).toString();
  return MIN_MESSAGE_ID.test(snowflake) ? snowflake : null;
}

function safeErrorCode(error) {
  return typeof error?.code === 'string' && /^(?:discord_http_[0-9]{3}|discord_invalid_response)$/.test(error.code)
    ? error.code : 'replay_catchup_unavailable';
}

export function createReplayIntakeCatchup({ applicationId, guildId, opened, restClient, replayIntakeHandler,
  checkpointUpdatedAt = null, logger = () => {}, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout } = {}) {
  const scope = replayIntakeHandler?.getChannelScope?.();
  const repository = opened?.repositories?.discordReplayIntakeCursors;
  const enabled = MIN_MESSAGE_ID.test(applicationId || '') && MIN_MESSAGE_ID.test(guildId || '') &&
    scope?.guildId === guildId && MIN_MESSAGE_ID.test(scope?.channelId || '') &&
    typeof repository?.load === 'function' && typeof repository?.save === 'function' &&
    typeof restClient?.listChannelMessages === 'function' && typeof replayIntakeHandler?.handleMessageCreate === 'function';
  if (!enabled) return Object.freeze({ enqueueCatchup: async () => {}, enqueueMessage: async () => {}, close: async () => {}, getStatus: () => 'not_configured' });

  const identity = { applicationId, guildId, channelId: scope.channelId };
  let cursor = repository.load(identity)?.messageId || null;
  let status = 'ready';
  let queue = Promise.resolve();
  let retryTimer = null;
  let retryAttempt = 0;
  let catchupQueued = false;
  let stopped = false;

  function enqueue(task) {
    const result = queue.then(() => { if (!stopped) return task(); });
    queue = result.catch(() => {});
    return result;
  }

  async function saveCursor(messageId) {
    await (opened.writeQueue?.run
      ? opened.writeQueue.run(() => repository.save({ ...identity, messageId, updatedAt: new Date().toISOString() }))
      : repository.save({ ...identity, messageId, updatedAt: new Date().toISOString() }));
    cursor = repository.load(identity)?.messageId || messageId;
  }

  async function processMessage(message, { persist = true, fromHistory = false } = {}) {
    if (message?.guild_id !== guildId || message?.channel_id !== scope.channelId || !MIN_MESSAGE_ID.test(message?.id || '')) return;
    if (cursor && BigInt(message.id) <= BigInt(cursor)) return;
    await replayIntakeHandler.handleMessageCreate(message);
    if (persist && (fromHistory || status === 'ready')) await saveCursor(message.id);
  }

  async function initializeCursor(metrics) {
    if (cursor) return;
    const checkpointCursor = messageIdAt(checkpointUpdatedAt || '');
    if (checkpointCursor) {
      await saveCursor(checkpointCursor);
      return;
    }
    metrics.historyRequests += 1;
    const latest = await restClient.listChannelMessages({ channelId: scope.channelId, limit: 1 });
    const newest = latest.slice().sort((a,b) => BigInt(b.id) > BigInt(a.id) ? 1 : BigInt(b.id) < BigInt(a.id) ? -1 : 0)[0];
    if (newest) await saveCursor(newest.id);
  }

  async function drainHistory(metrics) {
    await initializeCursor(metrics);
    if (!cursor) return false;
    for (let pageNumber = 0; pageNumber < MAX_PAGES_PER_PASS; pageNumber += 1) {
      if (stopped) return false;
      metrics.historyRequests += 1;
      const page = await restClient.listChannelMessages({ channelId: scope.channelId, after: cursor, limit: PAGE_SIZE });
      if (stopped) return false;
      if (!Array.isArray(page)) throw Object.assign(new Error('Replay history response is invalid.'), { code: 'discord_invalid_response', retryable: false });
      if (page.some(message => message?.channel_id !== scope.channelId || !MIN_MESSAGE_ID.test(message?.id || '') || (message.guild_id != null && message.guild_id !== guildId))) {
        throw Object.assign(new Error('Replay history scope is invalid.'), { code: 'discord_invalid_response', retryable: false });
      }
      // REST history messages may omit guild_id; the channel was already resolved
      // to this configured guild. Explicitly conflicting guilds remain rejected.
      const ordered = page.map(message => ({ ...message, guild_id: guildId }))
        .sort((a,b) => BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0);
      let advanced = false;
      for (const message of ordered) {
        if (stopped) return false;
        if (BigInt(message.id) <= BigInt(cursor)) continue;
        await processMessage(message, { fromHistory: true });
        if (cursor === message.id) { advanced = true; metrics.messagesReplayed += 1; }
      }
      if (page.length < PAGE_SIZE) return false;
      if (!advanced) throw Object.assign(new Error('Replay history cursor did not advance.'), { code: 'discord_invalid_response', retryable: false });
    }
    return true;
  }

  function scheduleRetry(delay) {
    if (stopped || retryTimer) return;
    retryTimer = setTimeoutImpl(() => { retryTimer = null; void enqueueCatchup(); }, delay);
    retryTimer?.unref?.();
  }

  function retryAfterFailure(error) {
    retryAttempt = Math.min(retryAttempt + 1, 6);
    if (error?.retryable !== false && error?.status !== 403) scheduleRetry(Math.min(60_000, 1000 * (2 ** retryAttempt)));
  }

  async function enqueueCatchup() {
    if (stopped || catchupQueued) return queue;
    catchupQueued = true;
    status = 'syncing';
    const traceId = getCurrentTraceId() || createTraceId();
    const result = enqueue(() => runWithTraceId(traceId, async () => {
      const metrics = { historyRequests: 0, messagesReplayed: 0 };
      try {
        const hasMore = await drainHistory(metrics);
        retryAttempt = 0;
        status = hasMore ? 'pending' : 'ready';
        try { logger('replay_catchup_completed', { status, ...metrics, traceId }); } catch {}
        if (hasMore) scheduleRetry(1000);
      } catch (error) {
        status = 'blocked';
        try { logger('replay_catchup_failed', { code: safeErrorCode(error), ...metrics, traceId }); } catch {}
        retryAfterFailure(error);
      } finally { catchupQueued = false; }
    }));
    await result;
    return queue;
  }

  function enqueueMessage(message) {
    const traceId = getCurrentTraceId() || createTraceId();
    return enqueue(() => runWithTraceId(traceId, async () => {
      // While history is pending, live traffic must not move the cursor past
      // older messages that have not yet been backfilled. They will be replayed
      // idempotently from history after the gap closes.
      try { await processMessage(message, { persist: status === 'ready' }); }
      catch (error) {
        status = 'blocked';
        try { logger('replay_intake_failed', { code: safeErrorCode(error), traceId }); } catch {}
        if (!catchupQueued && !retryTimer) retryAfterFailure(error);
      }
    }));
  }

  async function close() {
    stopped = true;
    if (retryTimer) clearTimeoutImpl(retryTimer);
    retryTimer = null;
    await queue;
  }

  return Object.freeze({ enqueueCatchup, enqueueMessage, close, getStatus: () => status });
}
