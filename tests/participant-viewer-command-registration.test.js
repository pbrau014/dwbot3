import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantViewerGateway } from '../src/discord/participant-viewer-gateway.js';

const applicationId = '12345678901234567';
const guildId = '22345678901234567';
const expected = ['my-score', 'status', 'receipt', 'my-submissions', 'my-appeals', 'my-events', 'standings', 'event-status', 'schedule'];

function createGateway(commandNames) {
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
