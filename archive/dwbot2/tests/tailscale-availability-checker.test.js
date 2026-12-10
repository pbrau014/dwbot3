import test from 'node:test';
import assert from 'node:assert/strict';

let createTailscaleAvailabilityChecker;
try {
  ({ createTailscaleAvailabilityChecker } = await import('../src/runtime/tailscale-availability-checker.js'));
} catch {
  // The initial missing implementation is the expected RED state.
}

test('Tailscale CLI availability check returns only installed status without exposing its path', async () => {
  assert.equal(typeof createTailscaleAvailabilityChecker, 'function');
  let observed;
  const check = createTailscaleAvailabilityChecker({
    execFileImpl: (executable, args, options, callback) => {
      observed = { executable, args, timeout: options.timeout, maxBuffer: options.maxBuffer };
      callback(null, 'C:\\Program Files\\Tailscale\\tailscale.exe\r\n', '');
    },
    systemRoot: 'C:\\Windows',
  });
  assert.deepEqual(await check(), { status: 'installed' });
  assert.deepEqual(observed, {
    executable: 'C:\\Windows\\System32\\where.exe',
    args: ['tailscale.exe'],
    timeout: 5000,
    maxBuffer: 4096,
  });
});

test('Tailscale CLI availability check distinguishes not found and unavailable without exposing output', async () => {
  assert.equal(typeof createTailscaleAvailabilityChecker, 'function');
  const missing = createTailscaleAvailabilityChecker({
    execFileImpl: (_executable, _args, _options, callback) => callback(Object.assign(new Error('missing'), { code: 1 }), '', ''),
    systemRoot: 'C:\\Windows',
  });
  assert.deepEqual(await missing(), { status: 'not_found' });
  const unavailable = createTailscaleAvailabilityChecker({
    execFileImpl: (_executable, _args, _options, callback) => callback(Object.assign(new Error('private'), { code: 'EACCES', stderr: 'secret' }), '', 'secret'),
    systemRoot: 'C:\\Windows',
  });
  assert.deepEqual(await unavailable(), { status: 'unavailable' });
});

test('Tailscale CLI availability check rejects unrelated command paths', async () => {
  assert.equal(typeof createTailscaleAvailabilityChecker, 'function');
  const check = createTailscaleAvailabilityChecker({
    execFileImpl: (_executable, _args, _options, callback) => callback(null, 'C:\\Temp\\tailscale.exe\r\n', ''),
    systemRoot: 'C:\\Windows',
  });
  assert.deepEqual(await check(), { status: 'unavailable' });
});
