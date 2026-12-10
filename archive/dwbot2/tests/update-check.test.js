import test from 'node:test';
import assert from 'node:assert/strict';
import { createUpdateCheckService } from '../src/runtime/update-check.js';

test('update check reports a newer stable release and uses only the fixed DWBOT release page', async () => {
  let request;
  const service = createUpdateCheckService({ currentVersion: '0.1.2', clock: () => Date.parse('2026-12-01T12:00:00.000Z'),
    fetchImpl: async (url, options) => { request = { url, options }; return { ok: true, json: async () => ({ tag_name: 'v0.2.0', html_url: 'https://attacker.invalid', body: 'untrusted' }) }; } });
  const result = await service.check();
  assert.equal(result.state, 'update_available');
  assert.equal(result.latestVersion, '0.2.0');
  assert.equal(result.releasesUrl, 'https://github.com/pbrau014/dwbot2/releases');
  assert.equal(request.url, 'https://api.github.com/repos/pbrau014/dwbot2/releases/latest');
  assert.equal(request.options.method, 'GET');
  assert.equal(request.options.redirect, 'error');
  assert.equal(result.checkedAt, '2026-12-01T12:00:00.000Z');
});

test('update check handles equal, older, malformed, and prerelease tags without false update prompts', async () => {
  for (const tag_name of ['0.1.2', 'v0.1.1', 'v0.2.0-rc.1', 'attacker-value']) {
    const service = createUpdateCheckService({ currentVersion: '0.1.2', fetchImpl: async () => ({ ok: true, json: async () => ({ tag_name }) }) });
    assert.equal((await service.check()).state, tag_name === '0.1.2' || tag_name === 'v0.1.1' ? 'current' : 'unavailable');
  }
});

test('update check coalesces concurrent requests, caches for six hours, and fails quietly offline', async () => {
  let calls = 0;
  let time = 1000;
  const service = createUpdateCheckService({ currentVersion: '0.1.2', clock: () => time,
    fetchImpl: async () => { calls += 1; await new Promise((resolve) => setTimeout(resolve, 5)); return { ok: true, json: async () => ({ tag_name: 'v0.1.2' }) }; } });
  const [first, second] = await Promise.all([service.check(), service.check()]);
  assert.equal(calls, 1);
  assert.equal(first, second);
  await service.check();
  assert.equal(calls, 1);
  time += 6 * 60 * 60 * 1000 + 1;
  const offline = createUpdateCheckService({ currentVersion: '0.1.2', clock: () => time, fetchImpl: async () => { throw new Error('network unavailable'); } });
  assert.equal((await offline.check()).state, 'unavailable');
});
