import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDiscordRestClient } from '../src/discord/discord-rest-client.js';
import { runWithTraceId } from '../src/context/trace-context.js';

const guildId = '12345678901234567';
const channelId = '22345678901234567';
const token = 'synthetic-discord-token-that-is-long-enough-for-local-tests';

test('Discord REST client uses fixed channel and webhook endpoints with Discord API field names', async () => {
  const calls = [];
  const responses = [
    { id: '32345678901234567' },
    [{ id: channelId, name: 'existing', type: 0 }],
    { id: channelId, guild_id: guildId, type: 0 },
    { id: channelId, name: 'created', type: 0 },
    [{ id: '42345678901234567', name: 'DWBOT Participant Replay Relay', token: 'synthetic-webhook-secret', channel_id: channelId }],
    { id: '52345678901234567', name: 'DWBOT Participant Replay Relay', token: 'synthetic-webhook-secret', channel_id: channelId },
  ];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(responses.shift()), { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  assert.equal((await client.getCurrentUser()).id, '32345678901234567');
  assert.equal((await client.listGuildChannels({ guildId }))[0].id, channelId);
  assert.deepEqual(await client.getChannel({ channelId }), { id: channelId, guildId, type: 0 });
  const overwrite = { id: guildId, type: 0, allow: '1024', deny: '2048' };
  await client.createGuildChannel({ guildId, name: 'created', type: 0, parentId: channelId,
    topic: 'DWBOT-WORKSPACE-V1:test', permissionOverwrites: [overwrite] });
  assert.equal((await client.listChannelWebhooks({ channelId }))[0].id, '42345678901234567');
  assert.equal((await client.createIncomingWebhook({ channelId, name: 'DWBOT Participant Replay Relay' })).token, 'synthetic-webhook-secret');
  assert.deepEqual(calls.map((item) => new URL(item.url).pathname), [
    '/api/v10/users/@me', `/api/v10/guilds/${guildId}/channels`, `/api/v10/channels/${channelId}`, `/api/v10/guilds/${guildId}/channels`,
    `/api/v10/channels/${channelId}/webhooks`, `/api/v10/channels/${channelId}/webhooks`,
  ]);
  assert.ok(calls.every((item) => item.init.headers.authorization === 'Bot ' + token));
  const payload = JSON.parse(calls[3].init.body);
  assert.equal(payload.parent_id, channelId);
  assert.deepEqual(payload.permission_overwrites, [overwrite]);
  assert.equal(Object.hasOwn(payload, 'parentId'), false);
  assert.equal(Object.hasOwn(payload, 'permissionOverwrites'), false);
  assert.equal(JSON.parse(calls[5].init.body).name, 'DWBOT Participant Replay Relay');
  client.clear();
});

test('Discord channel and webhook methods reject malformed identifiers before making a request', async () => {
  let requests = 0;
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async () => { requests += 1; return new Response('{}'); } });
  await assert.rejects(client.listGuildChannels({ guildId: 'not-a-snowflake' }), /guild ID/i);
  await assert.rejects(client.getChannel({ channelId: 'bad' }), /channel ID/i);
  await assert.rejects(client.createGuildChannel({ guildId, name: 'bad', type: 2 }), /channel creation settings/i);
  await assert.rejects(client.listChannelWebhooks({ channelId: 'bad' }), /channel ID/i);
  assert.equal(requests, 0);
  client.clear();
});

test('Discord REST client discovers the bot application ID without exposing the bot token', async () => {
  const calls = [];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ id: '12345678901234567' }), { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  assert.equal(await client.getCurrentApplicationId(), '12345678901234567');
  assert.equal(new URL(calls[0].url).pathname, '/api/v10/oauth2/applications/@me');
  assert.equal(calls[0].init.headers.authorization, 'Bot ' + token);
  assert.equal(JSON.stringify(await client.getCurrentApplicationId()).includes(token), false);
  client.clear();
});

test('Discord REST client reads computed guild permissions for the authenticated bot', async () => {
  const calls = [];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ permissions: '3088' }), { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  assert.equal(await client.getGuildMemberPermissions({ guildId, userId: '32345678901234567' }), '3088');
  assert.equal(new URL(calls[0].url).pathname, `/api/v10/guilds/${guildId}/permissions/member/32345678901234567`);
  assert.equal(calls[0].init.headers.authorization, 'Bot ' + token);
  await assert.rejects(client.getGuildMemberPermissions({ guildId: 'bad', userId: '32345678901234567' }), /guild and user IDs/i);
  client.clear();
});

test('Discord REST client reads back only commands registered in the selected guild', async () => {
  const calls = [];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify([{ id: '32345678901234567', name: 'my-events', type: 1 }]), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  } });
  const commands = await client.listGuildCommands({ applicationId: '42345678901234567', guildId });
  assert.deepEqual(commands.map(({ name }) => name), ['my-events']);
  assert.equal(new URL(calls[0].url).pathname, `/api/v10/applications/42345678901234567/guilds/${guildId}/commands`);
  await assert.rejects(client.listGuildCommands({ applicationId: 'bad', guildId }), /application and guild IDs/i);
  client.clear();
});

test('Discord REST client registers a private participant score command with bounded options', async () => {
  const calls = [];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(calls.length === 1 ? [] : { id: '62345678901234567', name: 'dwbot-score' }), { status: 200 });
  } });
  await client.registerParticipantScoreCommand({ applicationId: '12345678901234567', guildId });
  const body = JSON.parse(calls[1].init.body);
  assert.equal(body.name, 'my-score');
  assert.deepEqual(body.options.map(({ name, required, min_length, max_length }) => ({ name, required, min_length, max_length })), [
    { name: 'event_code', required: true, min_length: 1, max_length: 40 },
    { name: 'submission_id', required: false, min_length: 1, max_length: 100 },
  ]);
  assert.equal(calls[1].init.headers.authorization, 'Bot ' + token);
  client.clear();
});

test('Discord REST client registers a private participant submissions command with only event scope', async () => {
  const calls = [];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(calls.length === 1 ? [] : { id: '72345678901234567', name: 'my-submissions' }), { status: 200 });
  } });
  await client.registerParticipantSubmissionsCommand({ applicationId: '12345678901234567', guildId });
  const body = JSON.parse(calls[1].init.body);
  assert.equal(body.name, 'my-submissions');
  assert.deepEqual(body.options, [{ name: 'event_code', description: 'The active tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 }]);
  client.clear();
});

test('Discord REST client registers a private own-appeal status command with only event scope', async () => {
  const calls = [];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(calls.length === 1 ? [] : { id: '72345678901234569', name: 'my-appeals' }), { status: 200 });
  } });
  await client.registerParticipantAppealsCommand({ applicationId: '12345678901234567', guildId });
  const body = JSON.parse(calls[1].init.body);
  assert.equal(body.name, 'my-appeals');
  assert.deepEqual(body.options, [{ name: 'event_code', description: 'The tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 }]);
  client.clear();
});

test('Discord REST client registers the private my-events command without user supplied identity fields', async () => {
  const calls = [];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(calls.length === 1 ? [] : { id: '72345678901234568', name: 'my-events' }), { status: 200 });
  } });
  await client.registerParticipantEventsCommand({ applicationId: '12345678901234567', guildId });
  assert.equal(JSON.parse(calls[1].init.body).name, 'my-events');
  assert.equal(JSON.parse(calls[1].init.body).options, undefined);
  client.clear();
});

for (const [commandName, methodName] of [
  ['report-values', 'registerParticipantReportValuesCommand'],
  ['correct-result', 'registerParticipantCorrectionCommand'],
  ['support-request', 'registerParticipantSupportCommand'],
  ['submit-result', 'registerParticipantResultCommand'],
  ['submit-screenshot', 'registerParticipantScreenshotCommand'],
]) {
  test(`Discord REST client registers /${commandName} with bounded, explicit fields`, async () => {
    const calls = [];
    const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(calls.length === 1 ? [] : { id: '82345678901234569', name: commandName }), { status: 200 });
    } });
    await client[methodName]({ applicationId: '12345678901234567', guildId });
    const body = JSON.parse(calls[1].init.body);
    assert.equal(body.name, commandName);
    assert.ok(body.options.length > 0);
    assert.equal(body.options.some((option) => option.name === 'participant_id'), false);
    assert.equal(body.options.some((option) => option.max_length > 4000), false);
    let optionalOptionSeen = false;
    for (const option of body.options) {
      if (option.required === false) optionalOptionSeen = true;
      else assert.equal(optionalOptionSeen, false, `required ${commandName} options must precede optional options`);
    }
    if (commandName === 'submit-result') {
      assert.deepEqual(body.options.map(({ name, type, required }) => ({ name, type, required })), [
        { name: 'event_code', type: 3, required: true },
        { name: 'game_id', type: 3, required: false },
        { name: 'replay', type: 11, required: false },
      ]);
    }
    if (commandName === 'submit-screenshot') {
      const byName = Object.fromEntries(body.options.map((option) => [option.name, option]));
      assert.equal(byName.image.type, 11);
      assert.equal(byName.image.required, true);
      assert.equal(byName.private_evidence_acknowledged.type, 5);
      assert.equal(byName.private_evidence_acknowledged.required, true);
      assert.deepEqual(byName.screenshot_kind.choices.map((item) => item.value), ['personal_score','team_score','detailed_report','credits_xp']);
    }
    client.clear();
  });
}

test('Discord REST client registers the participant standings command with only event scope', async () => {
  const calls = [];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(calls.length === 1 ? [] : { id: '82345678901234567', name: 'standings' }), { status: 200 });
  } });
  await client.registerParticipantStandingsCommand({ applicationId: '12345678901234567', guildId });
  const body = JSON.parse(calls[1].init.body);
  assert.equal(body.name, 'standings');
  assert.deepEqual(body.options, [{ name: 'event_code', description: 'The active tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 },
    { name: 'page', description: 'Standings page (20 participants per page).', type: 4, required: false, min_value: 1, max_value: 10000 }]);
  client.clear();
});

test('Discord participant command responses are ephemeral and never ping users or roles', async () => {
  const calls = [];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response('{}', { status: 200 });
  } });
  await client.deferViewerInteraction({ interactionId: '12345678901234567', interactionToken: 'synthetic-interaction-token-long-enough' });
  assert.equal(JSON.parse(calls[0].init.body).type, 5);
  assert.equal(JSON.parse(calls[0].init.body).data.flags, 64);
  await client.editViewerInteractionReply({ applicationId: '22345678901234567', interactionToken: 'synthetic-interaction-token-long-enough', content: '@everyone private synthetic reply' });
  assert.deepEqual(JSON.parse(calls[1].init.body).allowed_mentions, { parse: [], users: [], roles: [] });
  client.clear();
});

for (const [commandName, methodName] of [['event-status', 'registerParticipantEventStatusCommand'], ['schedule', 'registerParticipantScheduleCommand'], ['status', 'registerParticipantStatusCommand']]) {
  test(`Discord REST client registers the participant ${commandName} command with only event scope`, async () => {
    const calls = [];
    const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(calls.length === 1 ? [] : { id: '92345678901234567', name: commandName }), { status: 200 });
    } });
    await client[methodName]({ applicationId: '12345678901234567', guildId });
    const body = JSON.parse(calls[1].init.body);
    assert.equal(body.name, commandName);
    const expectedOptions = [{ name: 'event_code', description: 'The active tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 }];
    if (commandName === 'schedule') expectedOptions.push({ name: 'page', description: 'Schedule page (10 items per page).', type: 4, required: false, min_value: 1, max_value: 10000 });
    assert.deepEqual(body.options, expectedOptions);
    client.clear();
  });
}

test('Discord REST client registers /receipt without extra participant lookup inputs', async () => {
  const calls = [];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (_url, init) => {
    calls.push(init);
    return new Response(JSON.stringify(calls.length === 1 ? [] : { id: '92345678901234568', name: 'receipt' }), { status: 200 });
  } });
  await client.registerParticipantReceiptCommand({ applicationId: '12345678901234567', guildId });
  assert.deepEqual(JSON.parse(calls[1].body), {
    name: 'receipt', description: 'Privately show your latest submission receipt and available file checksums.', type: 1,
  });
  client.clear();
});

test('Discord REST client waits for Discord rate limits and retries command registration within a bound', async () => {
  const calls = [];
  const delays = [];
  let createAttempts = 0;
  const client = createDiscordRestClient({ botToken: token, sleepImpl: async (ms) => { delays.push(ms); },
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init.method });
      if (init.method === 'GET') return new Response('[]', { status: 200 });
      createAttempts += 1;
      if (createAttempts === 1) return new Response(JSON.stringify({ retry_after: 0.025 }), {
        status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0.025' },
      });
      return new Response(JSON.stringify({ id: '92345678901234568', name: 'my-score' }), { status: 200 });
    } });
  const result = await client.registerParticipantScoreCommand({ applicationId: '12345678901234567', guildId });
  assert.equal(result.name, 'my-score');
  assert.equal(createAttempts, 2);
  assert.deepEqual(delays, [25]);
  assert.deepEqual(calls.map((item) => item.method), ['GET', 'POST', 'POST']);
  client.clear();
});

test('Discord REST client stops retrying after the configured 429 bound', async () => {
  const calls = [];
  const delays = [];
  const client = createDiscordRestClient({ botToken: token, maxRateLimitRetries: 2,
    sleepImpl: async (ms) => { delays.push(ms); },
    fetchImpl: async (_url, init) => {
      calls.push(init.method);
      if (init.method === 'GET') return new Response('[]', { status: 200 });
      return new Response(JSON.stringify({ retry_after: 0 }), { status: 429, headers: { 'content-type': 'application/json' } });
    } });
  await assert.rejects(client.registerParticipantScoreCommand({ applicationId: '12345678901234567', guildId }), (error) => {
    assert.equal(error.code, 'discord_http_429');
    assert.equal(error.retryable, true);
    return true;
  });
  assert.deepEqual(calls, ['GET', 'POST', 'POST', 'POST']);
  assert.deepEqual(delays, [1000, 1000]);
  client.clear();
});

test('Discord REST client honors long Retry-After values as seconds', async () => {
  const delays = [];
  let attempts = 0;
  const client = createDiscordRestClient({ botToken: token, sleepImpl: async (ms) => { delays.push(ms); },
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return new Response(JSON.stringify({ retry_after: 120 }), {
        status: 429, headers: { 'content-type': 'application/json', 'retry-after': '120' },
      });
      return new Response(JSON.stringify({ id: '32345678901234567' }), { status: 200 });
    } });
  await client.getCurrentUser();
  assert.equal(attempts, 2);
  assert.deepEqual(delays, [120_000]);
  client.clear();
});

test('Discord REST client retries transient server errors for safe reads', async () => {
  const delays = [];
  let attempts = 0;
  const client = createDiscordRestClient({ botToken: token, sleepImpl: async (ms) => { delays.push(ms); },
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return new Response('temporary gateway failure', { status: 503 });
      return new Response(JSON.stringify({ id: '32345678901234567' }), { status: 200 });
    } });
  assert.equal((await client.getCurrentUser()).id, '32345678901234567');
  assert.equal(attempts, 2);
  assert.deepEqual(delays, [250]);
  client.clear();
});

test('Discord REST client retries nonce-protected messages but not ambiguous resource creation', async () => {
  const delays = [];
  let messageAttempts = 0;
  const messageClient = createDiscordRestClient({ botToken: token, sleepImpl: async (ms) => { delays.push(ms); },
    fetchImpl: async () => {
      messageAttempts += 1;
      if (messageAttempts === 1) return new Response('temporary gateway failure', { status: 502 });
      return new Response(JSON.stringify({ id: '32345678901234567' }), { status: 200 });
    } });
  const published = await messageClient.publishMessage({ channelId, content: 'synthetic test', idempotencyKey: 'synthetic-5xx-retry' });
  assert.equal(published.created, true);
  assert.equal(messageAttempts, 2);
  assert.deepEqual(delays, [250]);
  messageClient.clear();

  let webhookAttempts = 0;
  const webhookClient = createDiscordRestClient({ botToken: token, sleepImpl: async () => {},
    fetchImpl: async () => { webhookAttempts += 1; return new Response('temporary gateway failure', { status: 502 }); } });
  await assert.rejects(webhookClient.createIncomingWebhook({ channelId, name: 'Synthetic' }), (error) => {
    assert.equal(error.status, 502);
    assert.equal(error.retryable, true);
    return true;
  });
  assert.equal(webhookAttempts, 1);
  webhookClient.clear();
});

test('Discord REST client registers the participant reader signed-update command with event scope only', async () => {
  const calls = [];
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: init.method, body: init.body });
    return new Response(JSON.stringify(init.method === 'GET' ? [] : { id: '62345678901234567', name: 'reader-update' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  } });
  const result = await client.registerParticipantReaderUpdateCommand({ applicationId: '12345678901234567', guildId });
  assert.equal(result.name, 'reader-update');
  assert.equal(calls.length, 2);
  const command = JSON.parse(calls[1].body);
  assert.equal(command.description, 'Get a private signed update to import in the DWBOT Participant Reader.');
  assert.deepEqual(command.options.map((option) => option.name), ['event_code']);
  client.clear();
});

test('Discord REST client requests a bounded, validated channel history page', async () => {
  const calls = [];
  const after = '32345678901234567';
  const id = '42345678901234567';
  const client = createDiscordRestClient({ botToken: token, fetchImpl: async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify([{ id, channel_id: channelId, guild_id: guildId }]), { status: 200 });
  } });
  assert.deepEqual(await client.listChannelMessages({ channelId, after, limit: 25 }), [
    { id, channel_id: channelId, guild_id: guildId },
  ]);
  const url = new URL(calls[0]);
  assert.equal(url.pathname, `/api/v10/channels/${channelId}/messages`);
  assert.equal(url.searchParams.get('after'), after);
  assert.equal(url.searchParams.get('limit'), '25');
  await client.listChannelMessages({ channelId, before: id, limit: 10 });
  assert.equal(new URL(calls[1]).searchParams.get('before'), id);
  await assert.rejects(client.listChannelMessages({ channelId, after, before: id }), /invalid/);
  await assert.rejects(client.listChannelMessages({ channelId, limit: 101 }), /invalid/);
  client.clear();
});

test('Discord REST telemetry records latency, retries, low rate-limit state, and the active trace without secrets', async () => {
  const logs = [];
  const responses = [
    new Response(JSON.stringify({ retry_after: 0.01 }), { status: 429, headers: { 'retry-after': '0', 'x-ratelimit-remaining': '0' } }),
    new Response(JSON.stringify({ id: '32345678901234567' }), { status: 200, headers: { 'x-ratelimit-remaining': '2' } }),
  ];
  const client = createDiscordRestClient({
    botToken: token, sleepImpl: async () => {},
    fetchImpl: async () => responses.shift(),
    logger: (event, details) => logs.push({ event, details }),
  });
  const result = await runWithTraceId('trace_rest_test_1', () => client.getCurrentUser());
  assert.equal(result.id, '32345678901234567');
  const responsesLogged = logs.filter((entry) => entry.event === 'discord_rest_response');
  assert.equal(responsesLogged.length, 2);
  assert.equal(responsesLogged[0].details.status, 429);
  assert.equal(responsesLogged[1].details.status, 200);
  assert.equal(responsesLogged[1].details.retryCount, 1);
  assert.equal(responsesLogged[1].details.route, '/users/@me');
  assert.equal(responsesLogged[1].details.traceId, 'trace_rest_test_1');
  assert.ok(Number.isInteger(responsesLogged[1].details.latencyMs));
  assert.ok(logs.some((entry) => entry.event === 'discord_rest_rate_limit_low'));
  assert.doesNotMatch(JSON.stringify(logs), new RegExp(token));
  assert.doesNotMatch(JSON.stringify(logs), /32345678901234567/);
  client.clear();
});


test('durable Discord receipt recovery is read-only and verifies message content and identity',async()=>{
 const content='Synthetic publication',idempotencyKey='pub1:7',botId='32345678901234567',messageId='42345678901234567';
 const marker='DWBOT publication '+createHash('sha256').update(idempotencyKey,'utf8').digest('hex').slice(0,24);
 const valid={id:messageId,channel_id:channelId,author:{id:botId},content,embeds:[{footer:{text:marker}}]};
 const scenarios=[
  {name:'matching',messages:[valid],expected:messageId},
  {name:'wrong content',messages:[{...valid,content:'Different'}],code:'discord_publication_receipt_mismatch'},
  {name:'wrong known ID',messages:[{...valid,id:'52345678901234567'}],known:messageId,code:'discord_publication_receipt_mismatch'},
  {name:'duplicate marker',messages:[valid,{...valid,id:'52345678901234567'}],code:'discord_publication_receipt_ambiguous'},
  {name:'wrong author',messages:[{...valid,author:{id:'62345678901234567'}}],code:'discord_publication_receipt_unconfirmed'},
  {name:'missing known message',messages:[],known:messageId,code:'discord_publication_receipt_unconfirmed'},
 ];
 for(const q of scenarios){
  const methods=[];
  const client=createDiscordRestClient({botToken:token,fetchImpl:async(url,init)=>{
   methods.push(init.method);
   const body=String(url).endsWith('/users/@me')?{id:botId}:q.messages;
   return new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
  }});
  const args={channelId,messageId:q.known??null,content,idempotencyKey,durableReceipt:true,recoverReceipt:true};
  try {
   if(q.code) await assert.rejects(client.publishMessage(args),e=>e.code===q.code,q.name);
   else assert.deepEqual(await client.publishMessage(args),{messageId:q.expected,created:false},q.name);
   assert.deepEqual(methods,['GET','GET'],q.name);
  }finally{client.clear();}
 }
});

test('durable Discord mutation acknowledgements require exact content, author, channel and marker',async()=>{
 const content='Synthetic publication',idempotencyKey='pub1:8',botId='32345678901234567',messageId='42345678901234567';
 const marker='DWBOT publication '+createHash('sha256').update(idempotencyKey,'utf8').digest('hex').slice(0,24);
 const valid={id:messageId,channel_id:channelId,author:{id:botId},content,embeds:[{footer:{text:marker}}]};
 const cases=[
  {name:'create',response:valid,created:true},
  {name:'edit',response:valid,edit:true,created:false},
  {name:'wrong channel',response:{...valid,channel_id:'52345678901234567'},reject:true},
  {name:'wrong author',response:{...valid,author:{id:'52345678901234567'}},reject:true},
  {name:'wrong content',response:{...valid,content:'Different'},edit:true,reject:true},
  {name:'missing marker',response:{...valid,embeds:[]},reject:true},
 ];
 for(const scenario of cases){
  const calls=[];
  const client=createDiscordRestClient({botToken:token,fetchImpl:async(url,init)=>{
   calls.push(init.method);
   return new Response(JSON.stringify(init.method==='GET'?{id:botId}:scenario.response),{status:200});
  }});
  const args={channelId,messageId:scenario.edit?messageId:null,content,idempotencyKey,durableReceipt:true};
  try{
   if(scenario.reject)await assert.rejects(client.publishMessage(args),{code:'discord_publication_receipt_mismatch'},scenario.name);
   else assert.deepEqual(await client.publishMessage(args),{messageId,created:scenario.created},scenario.name);
   assert.deepEqual(calls,['GET',scenario.edit?'PATCH':'POST'],scenario.name);
  }finally{client.clear();}
 }
});

test('durable Discord mutations never replace a missing edit or repeat an ambiguous server error',async()=>{
 const botId='32345678901234567',messageId='42345678901234567';
 for(const scenario of [{method:'PATCH',status:404},{method:'PATCH',status:500},{method:'POST',status:500}]){
  const calls=[];
  const client=createDiscordRestClient({botToken:token,sleepImpl:async()=>{},fetchImpl:async(url,init)=>{
   calls.push(init.method);
   return new Response(JSON.stringify(init.method==='GET'?{id:botId}:{}),{status:init.method==='GET'?200:scenario.status});
  }});
  try{
   await assert.rejects(client.publishMessage({channelId,messageId:scenario.method==='PATCH'?messageId:null,
    content:'Synthetic publication',idempotencyKey:'pub1:9',durableReceipt:true}),{code:'discord_http_'+scenario.status});
   assert.deepEqual(calls,['GET',scenario.method]);
  }finally{client.clear();}
 }
});
