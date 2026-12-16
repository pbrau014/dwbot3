import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplayIntakeCatchup } from '../src/discord/replay-intake-catchup.js';

test('invalid Discord history blocks live cursor advancement', async () => {
  const applicationId = '12345678901234567', guildId = '22345678901234567';
  const channelId = '32345678901234567', start = '42345678901234567';
  let cursor = start;
  const writes = [];
  const catchup = createReplayIntakeCatchup({
    applicationId, guildId,
    opened: { repositories: { discordReplayIntakeCursors: {
      load: () => ({ messageId: cursor }),
      save: value => { writes.push(value.messageId); cursor = value.messageId; },
    } } },
    restClient: { listChannelMessages: async () => null },
    replayIntakeHandler: { getChannelScope: () => ({ guildId, channelId }), handleMessageCreate: async () => {} },
    setTimeoutImpl: () => { throw new Error('nonretryable response must not schedule retry'); },
  });
  try {
    await catchup.enqueueCatchup();
    assert.equal(catchup.getStatus(), 'blocked');
    await catchup.enqueueMessage({ id: '42345678901234568', guild_id: guildId, channel_id: channelId });
    assert.equal(cursor, start);
    assert.deepEqual(writes, []);
  } finally { await catchup.close(); }
});
