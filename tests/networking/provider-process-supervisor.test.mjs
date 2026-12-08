import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createProviderProcessSupervisor } from '../../src/runtime/provider-process-supervisor.js';

class FakeChild extends EventEmitter {
  constructor(pid) {
    super();
    this.pid = pid;
  }
  kill() {}
}

function createSupervisor() {
  const calls = [];
  let child;
  const supervisor = createProviderProcessSupervisor({
    platform: 'win32',
    environment: {
      SystemRoot: 'C:\\Windows',
      LOCALAPPDATA: 'C:\\Users\\owner\\AppData\\Local',
      CLOUDFLARE_TUNNEL_TOKEN: 'SYNTHETIC_SECRET_MUST_NOT_BE_INHERITED',
    },
    resolveExecutable: async (providerId) => providerId === 'cloudflare_tunnel'
      ? 'C:\\Tools\\cloudflared.exe' : 'C:\\Program Files\\Tailscale\\tailscale.exe',
    spawnImpl: (executable, args, options) => {
      calls.push({ type: 'spawn', executable, args, options });
      child = new FakeChild(51_234);
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
    execFileImpl: (executable, args, options, callback) => {
      calls.push({ type: 'kill', executable, args, options });
      child.emit('close', 0, null);
      callback(null, '', '');
    },
    shutdownTimeoutMs: 100,
  });
  return { supervisor, calls };
}

test('provider supervisor launches only fixed provider binaries with argv and a sanitized environment', async () => {
  const { supervisor, calls } = createSupervisor();
  const started = await supervisor.start({
    providerId: 'cloudflare_tunnel',
    args: ['tunnel', 'run', 'synthetic-tunnel'],
    cwd: 'C:\\Users\\owner\\AppData\\Local\\DWBOT',
  });
  assert.deepEqual(started, { state: 'started' });
  assert.equal(supervisor.health('cloudflare_tunnel').state, 'running');
  assert.deepEqual(calls[0], {
    type: 'spawn',
    executable: 'C:\\Tools\\cloudflared.exe',
    args: ['tunnel', 'run', 'synthetic-tunnel'],
    options: {
      cwd: 'C:\\Users\\owner\\AppData\\Local\\DWBOT',
      detached: false,
      env: {
        SystemRoot: 'C:\\Windows',
        LOCALAPPDATA: 'C:\\Users\\owner\\AppData\\Local',
      },
      shell: false,
      stdio: 'ignore',
      windowsHide: true,
    },
  });
  assert.equal(JSON.stringify(calls).includes('SYNTHETIC_SECRET_MUST_NOT_BE_INHERITED'), false);
  assert.deepEqual(await supervisor.stop('cloudflare_tunnel'), { state: 'stopped' });
  assert.equal(calls[1].executable, 'C:\\Windows\\System32\\taskkill.exe');
  assert.deepEqual(calls[1].args, ['/PID', '51234', '/T', '/F']);
  assert.deepEqual(supervisor.health('cloudflare_tunnel'), { state: 'stopped' });
});

test('provider supervisor rejects unknown providers, unsafe arguments, and non-absolute working directories', async () => {
  const { supervisor, calls } = createSupervisor();
  assert.deepEqual(await supervisor.start({
    providerId: 'ngrok', args: ['start'], cwd: 'C:\\DWBOT',
  }), { state: 'provider_not_supported' });
  assert.deepEqual(await supervisor.start({
    providerId: 'cloudflare_tunnel', args: ['tunnel', '--token', 'SYNTHETIC'], cwd: 'C:\\DWBOT',
  }), { state: 'invalid_process_configuration' });
  assert.deepEqual(await supervisor.start({
    providerId: 'cloudflare_tunnel', args: ['tunnel', 'run'], cwd: 'relative-path',
  }), { state: 'invalid_process_configuration' });
  assert.equal(calls.length, 0);
});

test('kill switch stops owned provider processes and permanently blocks restart/start', async () => {
  const { supervisor, calls } = createSupervisor();
  await supervisor.start({
    providerId: 'tailscale_funnel',
    args: ['funnel', '--bg', '--https=443', 'http://127.0.0.1:42100'],
    cwd: 'C:\\Users\\owner\\AppData\\Local\\DWBOT',
  });
  assert.deepEqual(await supervisor.activateKillSwitch(), { state: 'stopped', processCount: 0 });
  assert.deepEqual(supervisor.getStatus(), { killSwitch: true, providers: {} });
  assert.deepEqual(await supervisor.start({
    providerId: 'tailscale_funnel',
    args: ['funnel', '--bg', '--https=443', 'http://127.0.0.1:42100'],
    cwd: 'C:\\Users\\owner\\AppData\\Local\\DWBOT',
  }), { state: 'kill_switch_active' });
  assert.deepEqual(await supervisor.restart({
    providerId: 'tailscale_funnel', args: ['funnel'], cwd: 'C:\\DWBOT',
  }), { state: 'kill_switch_active' });
  assert.equal(calls.filter((call) => call.type === 'kill').length, 1);
});
