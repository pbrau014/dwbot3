import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantTunnelControl } from '../../src/application/participant-tunnel-control.js';
import { createTailscaleFunnelCommandRunner } from '../../src/runtime/tailscale-funnel-command-runner.js';
import { createTailscaleAvailabilityChecker } from '../../src/runtime/tailscale-availability-checker.js';
import { createCloudflaredAvailabilityChecker } from '../../src/runtime/cloudflared-availability-checker.js';
import { createConnectionStateMachine } from '../../src/application/direct-communication-foundation.js';

function fakeWhere(stdout, error = null) {
  const calls = [];
  const checker = createTailscaleAvailabilityChecker({
    systemRoot: 'C:\\Windows',
    programFilesRoots: ['C:\\Program Files'],
    execFileImpl: (executable, args, options, callback) => {
      calls.push({ executable, args, options });
      callback(error, stdout);
    },
  });
  return { checker, calls };
}

test('provider preflight accepts only expected installed executable locations and classifies absence', async () => {
  const installed = fakeWhere('C:\\Program Files\\Tailscale\\tailscale.exe\r\n');
  assert.deepEqual(await installed.checker(), { status: 'installed' });
  assert.deepEqual(installed.calls[0], {
    executable: 'C:\\Windows\\System32\\where.exe',
    args: ['tailscale.exe'],
    options: { timeout: 5000, maxBuffer: 4096, windowsHide: true },
  });
  assert.deepEqual(await fakeWhere('C:\\Users\\Public\\tailscale.exe').checker(), { status: 'unavailable' });
  assert.deepEqual(await fakeWhere('', Object.assign(new Error('not found'), { code: 1 })).checker(), { status: 'not_found' });

  const cloudflared = createCloudflaredAvailabilityChecker({
    systemRoot: 'C:\\Windows',
    execFileImpl: (_executable, _args, _options, callback) => callback(null, 'C:\\Tools\\cloudflared.exe\r\n'),
  });
  assert.deepEqual(await cloudflared(), { status: 'installed' });
});

test('Tailscale command runner uses bounded argv execution and rejects unsupported commands', async () => {
  const calls = [];
  const run = createTailscaleFunnelCommandRunner({
    execFileImpl: (executable, args, options, callback) => {
      calls.push({ executable, args, options });
      callback(null, 'Funnel is enabled for https://reader.example.invalid\n');
    },
  });
  const result = await run('tailscale.exe', ['funnel', '--bg', '--https=443', 'http://127.0.0.1:43123']);
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(calls, [{
    executable: 'tailscale.exe',
    args: ['funnel', '--bg', '--https=443', 'http://127.0.0.1:43123'],
    options: { timeout: 180_000, maxBuffer: 16_384, windowsHide: true },
  }]);
  await assert.rejects(run('tailscale.exe', ['funnel', '--bg', '--https=443', 'http://0.0.0.0:43123']), /Unsupported/);
  await assert.rejects(run('other.exe', ['funnel', '--https=443', 'off']), /Unsupported/);
});

test('tunnel control rejects unsupported providers and requires setup plus explicit exposure consent', async () => {
  const calls = [];
  const control = createParticipantTunnelControl({
    runCommand: async (...args) => { calls.push(args); return { ok: true, publicUrl: 'https://reader.example.invalid' }; },
  });
  assert.deepEqual(await control.start({ provider: 'cloudflare_tunnel', port: 43123, setupComplete: true, acknowledgePublicExposure: true }), { state: 'provider_not_supported' });
  assert.deepEqual(await control.start({ provider: 'ngrok', port: 43123, setupComplete: true, acknowledgePublicExposure: true }), { state: 'provider_not_supported' });
  assert.deepEqual(await control.start({ provider: 'tailscale_funnel', port: 43123, setupComplete: true }), { state: 'confirmation_required' });
  assert.deepEqual(await control.start({ provider: 'tailscale_funnel', port: 43123, setupComplete: false, acknowledgePublicExposure: true }), { state: 'setup_incomplete' });
  assert.deepEqual(await control.start({ provider: 'tailscale_funnel', port: 43123, setupComplete: true, acknowledgePublicExposure: true }), { state: 'start_requested' });
  assert.deepEqual(calls, [['tailscale.exe', ['funnel', '--bg', '--https=443', 'http://127.0.0.1:43123']]]);
});

test('endpoint metadata is not accepted unless it meets the provider allowlist', async () => {
  const untrusted = createParticipantTunnelControl({
    runCommand: async () => ({ ok: true, publicUrl: 'https://reader.example.invalid' }),
  });
  const started = await untrusted.start({
    provider: 'tailscale_funnel', port: 43123, setupComplete: true, acknowledgePublicExposure: true,
  });
  assert.deepEqual(started, { state: 'start_requested' });
  assert.equal(Object.hasOwn(started, 'publicUrl'), false);
});

test('provider retry delay has bounded exponential backoff and a kill-switch stop condition', () => {
  let now = 1_000;
  const machine = createConnectionStateMachine({
    initial: 'CONFIGURED',
    clock: () => now,
    random: () => 0.99,
  });
  const delays = Array.from({ length: 8 }, () => machine.nextRetryDelay());
  assert.deepEqual(delays, [1198, 2396, 4792, 9584, 19168, 30000, 30000, 30000]);
  machine.activateKillSwitch();
  assert.equal(machine.nextRetryDelay(), null);
  now += 60_000;
  assert.equal(machine.getStatus().killSwitch, true);
});

test('stop only disables the tunnel owned by this process and command output is redacted', async () => {
  const calls = [];
  const control = createParticipantTunnelControl({
    runCommand: async (...args) => {
      calls.push(args);
      if (args[1][0] === 'funnel' && args[1][1] === '--https=443') {
        throw Object.assign(new Error('provider failed'), { stdout: 'SYNTHETIC_TOKEN' });
      }
      return { ok: true };
    },
  });
  assert.deepEqual(await control.stop({ provider: 'tailscale_funnel' }), { state: 'not_started_by_this_process' });
  await control.start({ provider: 'tailscale_funnel', port: 43123, setupComplete: true, acknowledgePublicExposure: true });
  assert.deepEqual(await control.stop({ provider: 'tailscale_funnel' }), { state: 'stop_failed' });
  assert.equal(JSON.stringify(control.getStatus()).includes('SYNTHETIC_TOKEN'), false);
  assert.deepEqual(calls.map((call) => call[1]), [
    ['funnel', '--bg', '--https=443', 'http://127.0.0.1:43123'],
    ['funnel', '--https=443', 'off'],
  ]);
});

test('provider command failures return a generic error without leaking process output', async () => {
  const run = createTailscaleFunnelCommandRunner({
    execFileImpl: (_executable, _args, _options, callback) => callback(Object.assign(new Error('SYNTHETIC_TOKEN'), {
      stdout: 'SYNTHETIC_TOKEN', stderr: 'SYNTHETIC_TOKEN',
    })),
  });
  await assert.rejects(
    run('tailscale.exe', ['funnel', '--bg', '--https=443', 'http://127.0.0.1:43123']),
    (error) => error.message === 'Tailscale Funnel command failed.' && !error.message.includes('SYNTHETIC_TOKEN'),
  );
});
