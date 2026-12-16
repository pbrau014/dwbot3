import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplayIntakeCatchup } from '../src/discord/replay-intake-catchup.js';

const applicationId = '12345678901234567', guildId = '22345678901234567';
const channelId = '32345678901234567', start = '42345678901234567';
const older = '42345678901234568', later = '42345678901234569';

async function run(page) {
  let cursor = start;
  const processed = [];
  const catchup = createReplayIntakeCatchup({
    applicationId, guildId,
    opened: { repositories: { discordReplayIntakeCursors: {
      load: () => ({ messageId: cursor }), save: value => { cursor = value.messageId; },
    } } },
    restClient: { listChannelMessages: async () => page },
    replayIntakeHandler: {
      getChannelScope: () => ({ guildId, channelId }),
      handleMessageCreate: async message => processed.push([message.id, message.guild_id]),
    },
  });
  try {
    await catchup.enqueueCatchup();
    return { cursor, processed, status: catchup.getStatus() };
  } finally { await catchup.close(); }
}

test('scoped REST messages without guild ID are replayed before newer messages', async () => {
  const result = await run([{ id: older, channel_id: channelId }, { id: later, channel_id: channelId, guild_id: guildId }]);
  assert.equal(result.cursor, later);
  assert.deepEqual(result.processed, [[older, guildId], [later, guildId]]);
  assert.equal(result.status, 'ready');
});

test('invalid history page cannot skip a message or advance cursor', async () => {
  for (const invalid of [
    { id: older, channel_id: channelId, guild_id: '99999999999999999' },
    { id: 'broken', channel_id: channelId },
    { id: older, channel_id: '99999999999999999' },
  ]) {
    const result = await run([invalid, { id: later, channel_id: channelId, guild_id: guildId }]);
    assert.equal(result.cursor, start);
    assert.deepEqual(result.processed, []);
    assert.equal(result.status, 'blocked');
  }
});
