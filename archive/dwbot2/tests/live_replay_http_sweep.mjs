import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createParticipantReplayDelivery, createReplayEvidenceAuthorizer } from '../src/application/participant-replay-delivery.js';
import { createParticipantReadOnlyGateway } from '../src/application/participant-read-only-gateway.js';
import { encodeReplaySubmissionPackage } from '../src/domain/replay-submission-package.js';
import { createParticipantReplayDeliveryRepository } from '../src/persistence/participant-replay-delivery-repository.js';
import { createDiscordReplayRelay } from '../src/feed/discord-replay-relay.js';
import { createDiscordRestClient } from '../src/discord/discord-rest-client.js';
import { startParticipantReadOnlyGatewayServer } from '../src/runtime/participant-read-only-gateway-server.js';
import { createWindowsCredentialStore } from '../src/runtime/windows-credential-store.js';

const API = 'https://discord.com/api/v10';
const guildId = process.env.DWBOT_DISCORD_GUILD_ID || '1559037347939749960';
const results = [];
const syntheticMessages = new Set();
let token = null;
let channelId = null;
let webhookId = null;
let server = null;
let database = null;
let tempDirectory = null;
let historyClient = null;

async function api(method, route, body = undefined) {
  const response = await fetch(API + route, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { authorization: `Bot ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return null;
  const text = await response.text();
  if (!response.ok) throw Object.assign(new Error(`Discord ${method} request returned HTTP ${response.status}.`), { status: response.status });
  try { return JSON.parse(text); } catch { throw new Error('Discord returned an invalid response.'); }
}

try {
  token = await createWindowsCredentialStore().get('discord-bot-token');
} catch {
  results.push({ check: 'protected_bot_credential', status: 'BLOCKED', reason: 'Windows Credential Manager access is unavailable to this process.' });
}

if (!token) {
  if (!results.length) results.push({ check: 'protected_bot_credential', status: 'BLOCKED', reason: 'No bot credential is saved in Windows Credential Manager.' });
  process.exitCode = 2;
} else {
  try {
    const me = await api('GET', '/users/@me');
    if (!me?.id) throw new Error('Discord did not return the authenticated bot identity.');
    const guild = await api('GET', `/guilds/${guildId}`);
    const ownerId = typeof guild.owner_id === 'string' && /^\d{17,24}$/.test(guild.owner_id) ? guild.owner_id : null;
    if (!ownerId) throw new Error('Discord did not provide a valid owner identity for an isolated test channel.');
    const channel = await api('POST', `/guilds/${guildId}/channels`, {
      name: `dwbot-replay-http-${Date.now()}`,
      type: 0,
      topic: 'Temporary private DWBOT replay delivery test. Synthetic content only; removed after the test.',
      permission_overwrites: [
        { id: guildId, type: 0, allow: '0', deny: '1024' },
        { id: ownerId, type: 1, allow: '68608', deny: '0' },
        { id: me.id, type: 1, allow: '125952', deny: '0' },
      ],
    });
    channelId = channel?.id || null;
    if (!/^\d{17,24}$/.test(channelId || '')) throw new Error('Discord did not create the isolated private test channel.');
    const webhook = await api('POST', `/channels/${channelId}/webhooks`, { name: 'DWBOT Temporary Replay Test' });
    webhookId = webhook?.id || null;
    if (!/^\d{17,24}$/.test(webhookId || '') || webhook.channel_id !== channelId || typeof webhook.token !== 'string') {
      throw new Error('Discord did not create a webhook bound to the isolated test channel.');
    }

    tempDirectory = mkdtempSync(path.join(os.tmpdir(), 'dwbot-live-replay-'));
    database = new DatabaseSync(path.join(tempDirectory, 'receipts.sqlite'));
    database.exec(readFileSync(new URL('../src/persistence/migrations/0070_participant_replay_delivery.sql', import.meta.url), 'utf8'));
    const projection = { buildPreview: () => ({ event: { eventCode: 'SYN-LIVE' }, view: { evidenceRequirements: {
      scope: 'tournament_wide', items: [{ id: 'replay', status: 'optional' }, { id: 'python_log', status: 'required' }],
    } } }) };
    historyClient = createDiscordRestClient({ botToken: token });
    let simulateLostResponse = true;
    const relay = createDiscordReplayRelay({
      webhookUrl: `https://discord.com/api/webhooks/${webhookId}/${webhook.token}`,
      expectedChannelId: channelId,
      listChannelMessages: (query) => historyClient.listChannelMessages(query),
      fetchImpl: async (url, options) => {
        const response = await fetch(url, options);
        if (options.method === 'POST' && simulateLostResponse && response.ok) {
          simulateLostResponse = false;
          await response.body?.cancel().catch(() => {});
          throw new Error('Synthetic response loss after Discord accepted the upload.');
        }
        return response;
      },
    });
    const delivery = createParticipantReplayDelivery({
      repository: createParticipantReplayDeliveryRepository(database),
      replayRelay: relay,
      authorizeEvidence: createReplayEvidenceAuthorizer({ projection, eventGames: { getOccurrenceEvidencePolicy: () => null } }),
    });
    const gateway = createParticipantReadOnlyGateway({
      eventsRepository: { getEventDetails: ({ eventId }) => eventId === 'synthetic-event-1' ? {
        event: { eventId, eventCode: 'SYN-LIVE', status: 'active' },
        participants: [{ participantId: 'synthetic-participant-1', eventRole: 'participant', displayName: 'Synthetic Participant' }],
      } : null },
      projection,
      auditRepository: { append() {} },
      acceptReplaySubmission: delivery,
      getRouteStatus: () => ({ state: 'ready', routeState: 'ready' }),
    });
    server = await startParticipantReadOnlyGatewayServer({ gateway });
    const invite = await gateway.issueInvite({ actor: { role: 'administrator', identity: 'synthetic-test-admin' }, eventId: 'synthetic-event-1', participantId: 'synthetic-participant-1' });
    const exchange = await fetch(`${server.baseUrl}/v1/viewer-sessions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ eventCode: invite.eventCode, code: invite.code }),
    });
    if (exchange.status !== 201) throw new Error('Synthetic participant session exchange failed.');
    const session = await exchange.json();
    const submissionId = `synthetic-live-${Date.now()}`;
    const packageBytes = encodeReplaySubmissionPackage({
      battleLog: { filename: 'python.log', bytes: Buffer.from('Synthetic live replay-delivery check. No participant information.\n'), sourceLastModified: 1 },
    });
    const send = () => fetch(`${server.baseUrl}/v1/events/SYN-LIVE/replay-submissions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${session.token}`,
        'content-type': 'application/vnd.dwbot.replay-package',
        'x-dwbot-idempotency-key': submissionId,
      },
      body: packageBytes,
    });
    const first = await send();
    const firstReceipt = await first.json();
    if (first.status !== 409 || firstReceipt.error !== 'replay_delivery_unconfirmed') {
      throw new Error('The synthetic lost-response case did not preserve an uncertain delivery claim.');
    }
    const reconciled = await send();
    const receipt = await reconciled.json();
    if (reconciled.status !== 202 || receipt.status !== 'forwarded' || receipt.duplicate !== true || !/^\d{17,24}$/.test(receipt.discordMessageId || '')) {
      throw new Error('Retry did not reconcile the Discord message and save its durable receipt.');
    }
    syntheticMessages.add(receipt.discordMessageId);
    const repeated = await send();
    const repeatedReceipt = await repeated.json();
    if (repeated.status !== 202 || repeatedReceipt.discordMessageId !== receipt.discordMessageId || repeatedReceipt.duplicate !== true) throw new Error('The saved receipt was not replayed on the next retry.');
    const messages = await api('GET', `/channels/${channelId}/messages?limit=20`);
    const delivered = messages.filter((message) => message.id === receipt.discordMessageId &&
      message.content.startsWith('DWBOT_EVIDENCE_V5|SYN-LIVE|synthetic-participant-1|') &&
      message.attachments?.some((file) => file.filename === 'python.log'));
    if (delivered.length !== 1) throw new Error('Discord readback did not verify exactly one synthetic evidence delivery.');
    results.push({ check: 'participant_http_to_discord_uncertain_outcome_reconciliation', status: 'PASS' });
  } catch (error) {
    results.push({ check: 'participant_http_to_discord_uncertain_outcome_reconciliation', status: 'FAIL',
      reason: String(error?.message || 'Unknown failure').slice(0, 180), httpStatus: Number.isInteger(error?.status) ? error.status : null });
  } finally {
    if (server) {
      try { await server.close(); } catch { results.push({ check: 'local_gateway_cleanup', status: 'FAIL' }); }
    }
    for (const messageId of syntheticMessages) {
      try { await api('DELETE', `/channels/${channelId}/messages/${messageId}`); }
      catch { results.push({ check: 'synthetic_message_cleanup', status: 'FAIL' }); }
    }
    if (webhookId) {
      try { await api('DELETE', `/webhooks/${webhookId}`); }
      catch { results.push({ check: 'temporary_webhook_cleanup', status: 'FAIL' }); }
    }
    if (channelId) {
      try { await api('DELETE', `/channels/${channelId}`); }
      catch { results.push({ check: 'temporary_channel_cleanup', status: 'FAIL' }); }
      const probe = await api('GET', `/channels/${channelId}`).catch((error) => error.status === 404 ? null : 'unavailable');
      results.push({ check: 'temporary_channel_cleanup_verified', status: probe === null ? 'PASS' : 'FAIL' });
    }
    try { database?.close(); } catch { results.push({ check: 'temporary_database_cleanup', status: 'FAIL' }); }
    if (tempDirectory) {
      try { rmSync(tempDirectory, { recursive: true, force: true }); }
      catch { results.push({ check: 'temporary_database_cleanup', status: 'FAIL' }); }
    }
    historyClient?.clear();
    token = null;
  }
}

const failed = results.filter((item) => item.status === 'FAIL').length;
const blocked = results.filter((item) => item.status === 'BLOCKED').length;
console.log(JSON.stringify({ checks: results, passed: results.filter((item) => item.status === 'PASS').length, failed, blocked }));
if (failed) process.exitCode = 1;
