import test from 'node:test';
import assert from 'node:assert/strict';
import { discordSnowflakeTimestamp } from '../src/discord/snowflake-time.js';

test('Discord snowflake timestamps use the Discord epoch in UTC', () => {
  assert.equal(discordSnowflakeTimestamp('175928847299117063'), '2016-04-30T11:18:25.796Z');
});

test('synthetic, malformed, and out-of-range IDs do not produce timestamps', () => {
  for (const id of [null, '', 'interaction-1', '1234567890123456', '999999999999999999999999']) {
    assert.equal(discordSnowflakeTimestamp(id), null);
  }
});
