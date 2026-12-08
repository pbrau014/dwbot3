import { createHash } from 'node:crypto';
import { validateReplayUpload } from '../domain/replay-contract.js';
import { validateImageUpload } from '../domain/image-contract.js';
import { DEFAULT_MAX_BATTLE_LOG_BYTES } from '../domain/replay-submission-package.js';

const DISCORD_API_ORIGIN = 'https://discord.com';
const WEBHOOK_PATH = /^\/api\/webhooks\/(\d{17,24})\/([A-Za-z0-9._-]{20,256})$/;
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const PARTICIPANT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const SUBMISSION_ID = /^[A-Za-z0-9_-]{16,100}$/;
const MAX_RESPONSE_BYTES = 32 * 1024;
const DISCORD_EPOCH_MS = 1420070400000;
const MAX_RECONCILIATION_PAGES = 10;

function parseWebhookUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('A Discord intake webhook URL is required.'); }
  const match = WEBHOOK_PATH.exec(url.pathname);
  if (url.protocol !== 'https:' || url.origin !== DISCORD_API_ORIGIN || !match || url.search || url.hash || url.username || url.password) {
    throw new Error('The replay intake webhook URL is invalid.');
  }
  return Object.freeze({ url: url.toString(), webhookId: match[1] });
}

async function readBoundedJson(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new Error('Discord webhook response exceeded its size limit.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks, size).toString('utf8')); }
  catch { throw new Error('Discord webhook returned an invalid response.'); }
}

export function createDiscordReplayRelay({ webhookUrl, expectedChannelId = null, fetchImpl = globalThis.fetch, listChannelMessages = null, clock = () => Date.now(), maxReplayBytes = 64 * 1024 * 1024, maxBattleLogBytes = DEFAULT_MAX_BATTLE_LOG_BYTES } = {}) {
  const webhook = parseWebhookUrl(webhookUrl);
  if (typeof fetchImpl !== 'function' || (listChannelMessages !== null && typeof listChannelMessages !== 'function') || !Number.isSafeInteger(maxReplayBytes) || maxReplayBytes < 5) throw new Error('Replay relay configuration is invalid.');
  const receipts = new Map();
  const screenshotReceipts = new Map();

  function evidenceMarker({ eventCode, participantId, submissionId, replayHash, battleLogHash, battleLog, gameId }) {
    return `DWBOT_EVIDENCE_V5|${eventCode}|${participantId}|${submissionId}|${replayHash || '-'}|${battleLogHash || '-'}|${battleLog ? (battleLog.sourcePath ?? 'profile/python.log') : '-'}|${battleLog ? battleLog.sourceLastModified : 0}|${gameId || '-'}`;
  }

  function timestampSnowflake(value) {
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return null;
    const relative = Math.max(0, Math.floor(timestamp) - DISCORD_EPOCH_MS);
    return (BigInt(relative) << 22n).toString();
  }

  async function verifyDestination() {
    if (expectedChannelId === null) return;
    const response = await fetchImpl(webhook.url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(5_000) });
    const body = await readBoundedJson(response);
    if (!response.ok || body.id !== webhook.webhookId || body.channel_id !== expectedChannelId) {
      throw new Error('The replay webhook does not match the configured intake channel.');
    }
  }

  async function forwardReplay({ eventCode, participantId, submissionId, replay, battleLog, gameId = null, scoreMetrics } = {}) {
    if (battleLog != null) throw new Error('Full battle logs are no longer accepted by the replay relay.');
    if (scoreMetrics !== undefined) throw new Error('This relay does not support score-only submissions.');
    if (!EVENT_CODE.test(eventCode || '') || !PARTICIPANT_ID.test(participantId || '') || !SUBMISSION_ID.test(submissionId || '')) throw new Error('Replay relay identity is invalid.');
    if (!replay && !battleLog) throw new Error('At least one allowed evidence file is required.');
    const validReplay = replay ? validateReplayUpload({ bytes: replay.bytes, filename: replay.filename, maxBytes: maxReplayBytes }) : null;
    if (battleLog && (battleLog.filename?.toLowerCase() !== 'python.log' || !Buffer.isBuffer(battleLog.bytes) || battleLog.bytes.length < 1 || battleLog.bytes.length > maxBattleLogBytes || !['python.log', 'profile/python.log'].includes(battleLog.sourcePath ?? 'profile/python.log') || !Number.isSafeInteger(battleLog.sourceLastModified) || battleLog.sourceLastModified < 0)) throw new Error('Participant battle log is invalid.');
    const actualHash = validReplay ? createHash('sha256').update(validReplay.bytes).digest('hex') : null;
    const logHash = battleLog ? createHash('sha256').update(battleLog.bytes).digest('hex') : null;
    if(gameId!==null&&(typeof gameId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(gameId)))throw new Error('Replay occurrence identity is invalid.');

    const prior = receipts.get(submissionId);
    if (prior) {
      if (prior.participantId !== participantId || prior.eventCode !== eventCode || prior.sha256 !== actualHash || prior.battleLogSha256 !== logHash ||
          prior.battleLogSourcePath !== (battleLog ? (battleLog.sourcePath ?? 'profile/python.log') : null) || prior.battleLogLastModified !== (battleLog?.sourceLastModified ?? null) || prior.gameId!==gameId) throw new Error('Replay submission ID was already used for different data.');
      return Object.freeze({ ...prior.receipt, duplicate: true });
    }

    const payload = {
      content: evidenceMarker({ eventCode, participantId, submissionId, replayHash: actualHash, battleLogHash: logHash, battleLog, gameId }),
      allowed_mentions: { parse: [], users: [], roles: [], replied_user: false },
    };
    const form = new FormData();
    form.set('payload_json', JSON.stringify(payload));
    let attachmentIndex = 0;
    if (validReplay) form.set(`files[${attachmentIndex++}]`, new Blob([validReplay.bytes], { type: 'application/x-world-of-warships-replay' }), validReplay.filename);
    if (battleLog) form.set(`files[${attachmentIndex++}]`, new Blob([battleLog.bytes], { type: 'text/plain' }), 'python.log');
    const separator = webhook.url.includes('?') ? '&' : '?';
    await verifyDestination();
    const response = await fetchImpl(webhook.url + separator + 'wait=true', {
      method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(120_000),
    });
    const body = await readBoundedJson(response);
    if (!response.ok || typeof body.id !== 'string' || !/^\d{17,24}$/.test(body.id) ||
        typeof body.channel_id !== 'string' || !/^\d{17,24}$/.test(body.channel_id) ||
        (expectedChannelId !== null && body.channel_id !== expectedChannelId) ||
        body.webhook_id !== webhook.webhookId || !Array.isArray(body.attachments) || body.attachments.length !== (Number(Boolean(validReplay)) + Number(Boolean(battleLog))) ||
        (validReplay && !body.attachments.some((item) => item.filename === validReplay.filename)) ||
        (battleLog && !body.attachments.some((item) => item.filename.toLowerCase() === 'python.log'))) {
      throw Object.assign(new Error('Discord rejected the replay upload.'), { status: response.status });
    }
    const receipt = Object.freeze({ submissionId, sha256: actualHash, battleLogSha256: logHash, discordMessageId: body.id, status: 'forwarded', receivedAt: new Date(clock()).toISOString(), duplicate: false });
    receipts.set(submissionId, { eventCode, participantId, sha256: actualHash, battleLogSha256: logHash,
      battleLogSourcePath: battleLog ? (battleLog.sourcePath ?? 'profile/python.log') : null,
      battleLogLastModified: battleLog?.sourceLastModified ?? null, gameId, receipt, expiresAt: clock() + 24 * 60 * 60 * 1000 });
    for (const [key, value] of receipts) if (value.expiresAt <= clock()) receipts.delete(key);
    while (receipts.size > 10000) receipts.delete(receipts.keys().next().value);
    return receipt;
  }

  async function reconcileReplay({ eventCode, participantId, submissionId, gameId = null, createdAt, replay = null, battleLog = null } = {}) {
    if (battleLog != null) throw new Error('Full battle logs are no longer accepted by the replay relay.');
    if (!listChannelMessages || !expectedChannelId) return null;
    const after = timestampSnowflake(createdAt);
    if (!after || !EVENT_CODE.test(eventCode || '') || !PARTICIPANT_ID.test(participantId || '') || !SUBMISSION_ID.test(submissionId || '')) return null;
    const validReplay = replay ? validateReplayUpload({ bytes: replay.bytes, filename: replay.filename, maxBytes: maxReplayBytes }) : null;
    if (battleLog && (battleLog.filename?.toLowerCase() !== 'python.log' || !Buffer.isBuffer(battleLog.bytes) || battleLog.bytes.length < 1 || battleLog.bytes.length > maxBattleLogBytes || !['python.log', 'profile/python.log'].includes(battleLog.sourcePath ?? 'profile/python.log') || !Number.isSafeInteger(battleLog.sourceLastModified) || battleLog.sourceLastModified < 0)) throw new Error('Participant battle log is invalid.');
    if (!validReplay && !battleLog) return null;
    if (gameId !== null && (typeof gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(gameId))) return null;
    const replayHash = validReplay ? createHash('sha256').update(validReplay.bytes).digest('hex') : null;
    const battleLogHash = battleLog ? createHash('sha256').update(battleLog.bytes).digest('hex') : null;
    const content = evidenceMarker({ eventCode, participantId, submissionId, replayHash, battleLogHash, battleLog, gameId });
    const expectedFiles = [ ...(validReplay ? [validReplay.filename] : []), ...(battleLog ? ['python.log'] : []) ];
    const matches = [];
    const afterId = BigInt(after);
    let before = null;
    let historyComplete = false;
    for (let pageIndex = 0; pageIndex < MAX_RECONCILIATION_PAGES; pageIndex++) {
      const messages = await listChannelMessages({ channelId: expectedChannelId, ...(before ? { before } : { after }), limit: 100 });
      if (!Array.isArray(messages)) throw new Error('Discord message history is unavailable for replay reconciliation.');
      const messageIds = messages.map((message) => message?.id);
      if (messageIds.some((id) => !/^\d{17,24}$/.test(id || ''))) break;
      for (const message of messages) {
        if (BigInt(message.id) <= afterId || message.channel_id !== expectedChannelId ||
            message.webhook_id !== webhook.webhookId || message.content !== content || !Array.isArray(message.attachments) ||
            message.attachments.length !== expectedFiles.length) continue;
        if (expectedFiles.every((name) => message.attachments.some((attachment) => attachment.filename === name && Number.isSafeInteger(attachment.size) &&
          attachment.size === (name === 'python.log' ? battleLog.bytes.length : validReplay.bytes.length)))) matches.push(message);
      }
      if (matches.length > 1) break;
      if (messages.length === 0 || messages.length < 100) { historyComplete = true; break; }
      const oldestId = messageIds.reduce((oldest, id) => BigInt(id) < BigInt(oldest) ? id : oldest, messageIds[0]);
      if (BigInt(oldestId) <= afterId) { historyComplete = true; break; }
      before = oldestId;
    }
    if (!historyComplete || matches.length !== 1) return null;
    const message = matches[0];
    const timestamp = typeof message.timestamp === 'string' && Number.isFinite(Date.parse(message.timestamp)) ? message.timestamp : new Date(clock()).toISOString();
    return Object.freeze({ submissionId, sha256: replayHash, battleLogSha256: battleLogHash, discordMessageId: message.id,
      status: 'forwarded', receivedAt: timestamp, duplicate: false });
  }

  async function forwardScreenshot({ eventCode, participantId, uploadId, screenshotKind, filename, bytes, declaredMediaType, privacyAcknowledged, gameId = null, relatedSubmissionId } = {}) {
    if (!EVENT_CODE.test(eventCode || '') || !PARTICIPANT_ID.test(participantId || '') || !SUBMISSION_ID.test(uploadId || '') ||
        !['personal_score', 'team_score', 'detailed_report', 'credits_xp'].includes(screenshotKind) || privacyAcknowledged !== true) {
      throw new Error('Screenshot relay metadata is invalid.');
    }
    const image = validateImageUpload({ bytes, filename, declaredMediaType, maxBytes: 20 * 1024 * 1024 });
    const prior = screenshotReceipts.get(uploadId);
    if (prior) {
      if (prior.eventCode !== eventCode || prior.participantId !== participantId || prior.screenshotKind !== screenshotKind || prior.sha256 !== image.sha256 || prior.relatedSubmissionId !== relatedSubmissionId || prior.gameId !== gameId) {
        throw new Error('Screenshot upload ID was already used for different data.');
      }
      return Object.freeze({ ...prior.receipt, duplicate: true });
    }
    if(gameId!==null&&(typeof gameId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(gameId)))throw new Error('Screenshot occurrence identity is invalid.');
    if(typeof relatedSubmissionId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(relatedSubmissionId))throw new Error('Screenshot must reference its replay submission.');
    const payload = { content: `DWBOT_SCREENSHOT_V3|${eventCode}|${participantId}|${uploadId}|${screenshotKind}|${gameId||'-'}|${relatedSubmissionId}|${image.sha256}`,
      allowed_mentions: { parse: [], users: [], roles: [], replied_user: false } };
    const form = new FormData();
    form.set('payload_json', JSON.stringify(payload));
    form.set('files[0]', new Blob([image.bytes], { type: image.mediaType }), image.filename);
    const separator = webhook.url.includes('?') ? '&' : '?';
    const response = await fetchImpl(webhook.url + separator + 'wait=true', { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(120_000) });
    const body = await readBoundedJson(response);
    if (!response.ok || typeof body.id !== 'string' || !/^\d{17,24}$/.test(body.id) || body.webhook_id !== webhook.webhookId ||
        !Array.isArray(body.attachments) || body.attachments.length !== 1 || body.attachments[0].filename !== image.filename) {
      throw Object.assign(new Error('Discord rejected the screenshot evidence upload.'), { status: response.status });
    }
    const receipt = Object.freeze({ uploadId, screenshotKind, sha256: image.sha256, discordMessageId: body.id,
      status: 'forwarded', receivedAt: new Date(clock()).toISOString(), duplicate: false });
    screenshotReceipts.set(uploadId, { eventCode, participantId, screenshotKind, sha256: image.sha256, relatedSubmissionId, gameId, receipt, expiresAt: clock() + 24 * 60 * 60 * 1000 });
    for (const [key, value] of screenshotReceipts) if (value.expiresAt <= clock()) screenshotReceipts.delete(key);
    while (screenshotReceipts.size > 10000) screenshotReceipts.delete(screenshotReceipts.keys().next().value);
    return receipt;
  }

  return Object.freeze({ forwardReplay, reconcileReplay, forwardScreenshot, webhookId: webhook.webhookId });
}
