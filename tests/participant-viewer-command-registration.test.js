import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantViewerGateway } from '../src/discord/participant-viewer-gateway.js';

const applicationId = '12345678901234567';
const guildId = '22345678901234567';
const expected = ['my-score', 'status', 'receipt', 'my-submissions', 'my-appeals', 'my-events', 'standings', 'event-status', 'schedule'];

function createGateway(commandNames, enableReplay = false) {
  const registrationCalls = [];
  let socketCreated = false;
  class FakeWebSocket {
    readyState = 0;
    addEventListener() {}
    send() {}
    close() { this.readyState = 3; }
    constructor() { socketCreated = true; }
  }
  const restClient = {
    async registerTournamentCommand(input) { registrationCalls.push([input.name, input]); return { name: input.name }; },
    async listGuildCommands(input) { registrationCalls.push(['listGuildCommands', input]); return commandNames.map((name) => ({ name, type: 1 })); },
  };
  for (const name of expected) {
    const method = name === 'my-score' ? 'registerParticipantScoreCommand'
      : name === 'status' ? 'registerParticipantStatusCommand'
        : name === 'receipt' ? 'registerParticipantReceiptCommand'
      : name === 'my-submissions' ? 'registerParticipantSubmissionsCommand'
        : name === 'my-appeals' ? 'registerParticipantAppealsCommand'
          : name === 'my-events' ? 'registerParticipantEventsCommand'
            : name === 'standings' ? 'registerParticipantStandingsCommand'
              : name === 'event-status' ? 'registerParticipantEventStatusCommand'
                : 'registerParticipantScheduleCommand';
    restClient[method] = async (input) => { registrationCalls.push([name, input]); return { name }; };
  }
  const participantStatusService = Object.fromEntries([
    'getMySubmissionStatus', 'getMyLatestSubmissionReceipt', 'getMyAppeals', 'getMyEvents', 'getStandings', 'getEventStatus', 'getLiveStatus', 'getSchedule',
  ].map((method) => [method, async () => ({})]));
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId, guildId,
    opened: { repositories: { events: {} } }, restClient, participantStatusService,
    WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200, headers: { 'content-type': 'application/json' } }),
    getPostMatchWatcher: enableReplay ? () => ({}) : undefined,
    registerCommand: true,
  });
  return { gateway, registrationCalls, socketWasCreated: () => socketCreated };
}

test('guild command registration fails closed if Discord readback omits a supported command', async () => {
  const { gateway, registrationCalls, socketWasCreated } = createGateway(expected.filter((name) => name !== 'schedule'));
  await assert.rejects(gateway.start(), (error) => {
    assert.equal(error.code, 'discord_command_registration_incomplete');
    assert.deepEqual(error.missingCommands, ['schedule']);
    return true;
  });
  assert.equal(registrationCalls.at(-1)[0], 'listGuildCommands');
  assert.deepEqual(registrationCalls.at(-1)[1], { applicationId, guildId });
  assert.equal(socketWasCreated(), false, 'Gateway must not become ready before command inventory verification');
  await gateway.close();
});

test('guild command registration verifies all supported commands before connecting', async () => {
  const { gateway, registrationCalls, socketWasCreated } = createGateway(expected);
  await gateway.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(registrationCalls.at(-1)[0], 'listGuildCommands');
  assert.deepEqual(registrationCalls.at(-1)[1], { applicationId, guildId });
  assert.equal(socketWasCreated(), true);
  await gateway.close();
});

for (const missing of ['submit-replay', 'match-status', null]) {
  test('replay command registration readback with ' + (missing || 'nothing') + ' missing', async () => {
    const commands = ['submit-replay', 'match-status'];
    const inventory = [...expected, ...commands].filter(name => name !== missing);
    const { gateway, registrationCalls, socketWasCreated } = createGateway(inventory, true);
    try {
      if (missing) {
        await assert.rejects(gateway.start(), { code: 'discord_command_registration_incomplete', missingCommands: [missing] });
      } else {
        await gateway.start();
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.equal(socketWasCreated(), !missing);
      for (const name of commands) {
        assert.deepEqual(registrationCalls.filter(([called]) => called === name),
          [[name, { applicationId, guildId, name }]]);
      }
    } finally {
      await gateway.close();
    }
  });
}
