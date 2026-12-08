import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiscordAuthorizationFlowGuard } from '../src/ui/discord-authorization-flow-guard.js';

test('Discord authorization results are discarded after the selected server or channel changes', () => {
  const guard = createDiscordAuthorizationFlowGuard();
  const first = guard.begin({ guildId: '12345678901234567', existingChannelId: '' });
  guard.invalidate();
  assert.equal(guard.isCurrent(first, { guildId: '12345678901234567', existingChannelId: '' }), false);

  const second = guard.begin({ guildId: '22345678901234567', existingChannelId: '' });
  assert.equal(guard.isCurrent(second, { guildId: '22345678901234567', existingChannelId: '' }), true);
  assert.equal(guard.isCurrent(second, { guildId: '32345678901234567', existingChannelId: '' }), false);
});
