import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantTunnelControl } from '../src/application/participant-tunnel-control.js';

test('Tailscale tunnel starts only after provider and public-exposure confirmation', async () => {
  const calls = [];
  const control = createParticipantTunnelControl({ runCommand: async (...args) => { calls.push(args); return { ok: true }; } });
  assert.deepEqual(await control.start({ provider: 'tailscale_funnel', port: 43123, setupComplete: true }), { state: 'confirmation_required' });
  assert.deepEqual(await control.start({ provider: 'ngrok', port: 43123, setupComplete: true, acknowledgePublicExposure: true }), { state: 'provider_not_supported' });
  assert.deepEqual(await control.start({ provider: 'cloudflare_tunnel', port: 43123, setupComplete: true, acknowledgePublicExposure: true }), { state: 'provider_not_supported' });
  assert.deepEqual(await control.start({ provider: 'tailscale_funnel', port: 43123, setupComplete: false, acknowledgePublicExposure: true }), { state: 'setup_incomplete' });
  assert.deepEqual(await control.start({ provider: 'tailscale_funnel', port: 43123, setupComplete: true, acknowledgePublicExposure: true }), { state: 'start_requested' });
  assert.equal(control.getStatus().startedByThisProcess, true);
  assert.deepEqual(await control.start({ provider: 'tailscale_funnel', port: 43123, setupComplete: true, acknowledgePublicExposure: true }), { state: 'already_started_by_this_process' });
  assert.deepEqual(calls, [['tailscale.exe', ['funnel', '--bg', '--https=443', 'http://127.0.0.1:43123']]]);
});

test('Tailscale stop is an explicit command and command failures do not leak process output', async () => {
  const calls = [];
  let failStop = false;
  const control = createParticipantTunnelControl({ runCommand: async (...args) => {
    calls.push(args);
    if (failStop) throw Object.assign(new Error('secret output'), { stdout: 'private credential' });
    return { ok: true };
  } });
  assert.deepEqual(await control.stop({ provider: 'tailscale_funnel' }), { state: 'not_started_by_this_process' });
  await control.start({ provider: 'tailscale_funnel', port: 43123, setupComplete: true, acknowledgePublicExposure: true });
  failStop = true;
  assert.deepEqual(await control.stop({ provider: 'tailscale_funnel' }), { state: 'stop_failed' });
  assert.equal(control.getStatus().startedByThisProcess, true);
  assert.deepEqual(calls.map((item) => item.slice(0, 2)), [
    ['tailscale.exe', ['funnel', '--bg', '--https=443', 'http://127.0.0.1:43123']],
    ['tailscale.exe', ['funnel', '--https=443', 'off']],
  ]);
});

test('Tailscale control changes ownership state only when the command runner reports success', async () => {
  const results = [{ ok: false, publicUrl: 'https://untrusted.example.ts.net' }, { ok: true }, { ok: false }];
  const calls = [];
  const control = createParticipantTunnelControl({ runCommand: async (...args) => { calls.push(args); return results.shift(); } });
  const start = await control.start({ provider: 'tailscale_funnel', port: 43123, setupComplete: true, acknowledgePublicExposure: true });
  assert.deepEqual(start, { state: 'start_failed' });
  assert.equal(control.getStatus().startedByThisProcess, false);
  assert.deepEqual(await control.stop({ provider: 'tailscale_funnel' }), { state: 'not_started_by_this_process' });

  await control.start({ provider: 'tailscale_funnel', port: 43123, setupComplete: true, acknowledgePublicExposure: true });
  assert.equal(control.getStatus().startedByThisProcess, true);
  const stop = await control.stop({ provider: 'tailscale_funnel' });
  assert.deepEqual(stop, { state: 'stop_failed' });
  assert.equal(control.getStatus().startedByThisProcess, true);
  assert.deepEqual(calls.map((call) => call.slice(0, 2)), [
    ['tailscale.exe', ['funnel', '--bg', '--https=443', 'http://127.0.0.1:43123']],
    ['tailscale.exe', ['funnel', '--bg', '--https=443', 'http://127.0.0.1:43123']],
    ['tailscale.exe', ['funnel', '--https=443', 'off']],
  ]);
});
