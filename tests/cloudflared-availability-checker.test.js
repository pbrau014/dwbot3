import test from 'node:test';
import assert from 'node:assert/strict';

async function getChecker() {
  const loaded = await import('../src/runtime/cloudflared-availability-checker.js').catch(() => null);
  assert.equal(typeof loaded?.createCloudflaredAvailabilityChecker, 'function', 'a local cloudflared availability checker is exported');
  return loaded.createCloudflaredAvailabilityChecker;
}

test('cloudflared availability check uses fixed Windows lookup and never returns the path', async () => {
  const createCloudflaredAvailabilityChecker = await getChecker();
  let invocation;
  const check = createCloudflaredAvailabilityChecker({
    systemRoot: 'C:\\Windows',
    execFileImpl: (executable, args, options, callback) => {
      invocation = { executable, args, options };
      callback(null, 'C:\\Tools\\cloudflared.exe\r\n');
    },
  });

  assert.deepEqual(await check(), { status: 'installed' });
  assert.equal(invocation.executable, 'C:\\Windows\\System32\\where.exe');
  assert.deepEqual(invocation.args, ['cloudflared.exe']);
  assert.equal(invocation.options.shell, undefined);
  assert.equal(invocation.options.windowsHide, true);
  assert.equal(JSON.stringify(await check()).includes('C:\\Tools'), false);
});

test('cloudflared availability check reports missing and rejects malformed lookup output', async () => {
  const createCloudflaredAvailabilityChecker = await getChecker();
  const missing = createCloudflaredAvailabilityChecker({
    execFileImpl: (_exe, _args, _options, callback) => callback(Object.assign(new Error('missing'), { code: 1 }), ''),
  });
  const malformed = createCloudflaredAvailabilityChecker({
    execFileImpl: (_exe, _args, _options, callback) => callback(null, 'cloudflared.exe'),
  });

  assert.deepEqual(await missing(), { status: 'not_found' });
  assert.deepEqual(await malformed(), { status: 'unavailable' });
});
