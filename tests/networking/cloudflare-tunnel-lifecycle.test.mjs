import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createCloudflareTunnelLifecycle } from '../../src/runtime/cloudflare-tunnel-lifecycle.js';
import { createProviderProcessSupervisor } from '../../src/runtime/provider-process-supervisor.js';

const TOKEN = 'SYNTHETIC_CLOUDFLARE_TUNNEL_TOKEN';
const PARENT_TOKEN = 'SYNTHETIC_PARENT_TUNNEL_TOKEN_MUST_NOT_BE_INHERITED';
const START_OPTIONS = Object.freeze({
  provider: 'cloudflare_tunnel',
  tunnelId: 'pilot-event',
  port: 43_123,
  cwd: 'C:\\Users\\owner\\AppData\\Local\\DWBOT',
  publicEndpoint: 'https://Results.Example.org/',
  setupComplete: true,
  acknowledgePublicExposure: true,
});

class FakeChild extends EventEmitter {
  constructor(pid) {
    super();
    this.pid = pid;
  }
  kill() {}
}

function createHarness({
  token = TOKEN,
  gatewayStatus = { state: 'ready', binding: '127.0.0.1' },
  availability = { status: 'installed' },
  contextResults = [true, true],
  spawnBehavior,
  endpointNotifier,
} = {}) {
  const calls = [];
  const children = [];
  const endpointChanges = [];
  const contextChecks = [];
  let credentialReads = 0;
  let spawnCount = 0;
  const supervisor = createProviderProcessSupervisor({
    platform: 'win32',
    environment: {
      SystemRoot: 'C:\\Windows',
      LOCALAPPDATA: 'C:\\Users\\owner\\AppData\\Local',
      TUNNEL_TOKEN: PARENT_TOKEN,
    },
    resolveExecutable: async () => 'C:\\Tools\\cloudflared.exe',
    spawnImpl: (executable, args, options) => {
      calls.push({ type: 'spawn', executable, args, env: { ...options.env }, options: { ...options, env: undefined } });
      const child = new FakeChild(51_000 + spawnCount);
      children.push(child);
      const currentAttempt = spawnCount++;
      if (spawnBehavior) spawnBehavior({ child, currentAttempt });
      else queueMicrotask(() => child.emit('spawn'));
      return child;
    },
    execFileImpl: (executable, args, options, callback) => {
      calls.push({ type: 'kill', executable, args, options });
      children.at(-1)?.emit('close', 0, null);
      callback(null, '', '');
    },
    shutdownTimeoutMs: 100,
    startTimeoutMs: 100,
  });
  let availabilityCalls = 0;
  const lifecycle = createCloudflareTunnelLifecycle({
    supervisor,
    credentialSnapshot: {
      async getCredential(name) {
        assert.equal(name, 'cloudflare-tunnel');
        credentialReads += 1;
        return token;
      },
    },
    validateCredentialContext: async (stage) => {
      contextChecks.push(stage);
      return contextResults.shift() ?? true;
    },
    getGatewayStatus: async () => gatewayStatus,
    checkAvailability: async () => {
      availabilityCalls += 1;
      return availability;
    },
    onEndpointChange: endpointNotifier ?? ((change) => endpointChanges.push(change)),
    sleepImpl: async (milliseconds) => {
      calls.push({ type: 'retry_delay', milliseconds });
    },
  });
  return {
    lifecycle, supervisor, calls, children, endpointChanges, contextChecks,
    get credentialReads() { return credentialReads; },
    get availabilityCalls() { return availabilityCalls; },
  };
}

test('named Tunnel starts with loopback readiness, explicit consent, and an in-memory token environment', async () => {
  const harness = createHarness();
  const started = await harness.lifecycle.start(START_OPTIONS);

  assert.deepEqual(started, {
    state: 'started',
    endpoint: 'https://results.example.org',
    routeStatus: 'not_verified',
    notificationStatus: 'delivered',
  });
  const spawn = harness.calls.find((call) => call.type === 'spawn');
  assert.equal(spawn.executable, 'C:\\Tools\\cloudflared.exe');
  assert.deepEqual(spawn.args, ['tunnel', 'run', 'pilot-event']);
  assert.equal(spawn.env.TUNNEL_TOKEN, TOKEN);
  assert.equal(spawn.env.TUNNEL_TOKEN, TOKEN);
  assert.equal(spawn.env.LOCALAPPDATA, 'C:\\Users\\owner\\AppData\\Local');
  assert.equal(JSON.stringify(spawn.args).includes(TOKEN), false);
  assert.equal(JSON.stringify(spawn.env).includes(PARENT_TOKEN), false);
  assert.equal(JSON.stringify(harness.lifecycle.getStatus()).includes(TOKEN), false);
  assert.deepEqual(harness.contextChecks, ['before_lookup', 'before_use']);
  assert.deepEqual(harness.endpointChanges, [{
    previousEndpoint: null,
    endpoint: 'https://results.example.org',
  }]);
  assert.deepEqual(harness.lifecycle.getStatus(), {
    state: 'running',
    startedByThisProcess: true,
    operationInProgress: false,
    killSwitch: false,
    endpoint: 'https://results.example.org',
    routeStatus: 'not_verified',
  });
  assert.equal(harness.availabilityCalls, 1);
});

test('credential use fails closed when the current account context is not the snapshot context', async () => {
  const mismatchBeforeLookup = createHarness({ contextResults: [false] });
  assert.deepEqual(await mismatchBeforeLookup.lifecycle.start(START_OPTIONS), { state: 'credential_context_mismatch' });
  assert.equal(mismatchBeforeLookup.credentialReads, 0);
  assert.equal(mismatchBeforeLookup.calls.some((call) => call.type === 'spawn'), false);

  const mismatchBeforeUse = createHarness({ contextResults: [true, false] });
  assert.deepEqual(await mismatchBeforeUse.lifecycle.start(START_OPTIONS), { state: 'credential_context_mismatch' });
  assert.equal(mismatchBeforeUse.credentialReads, 1);
  assert.equal(mismatchBeforeUse.calls.some((call) => call.type === 'spawn'), false);
  assert.equal(JSON.stringify(mismatchBeforeUse.lifecycle.getStatus()).includes(TOKEN), false);
});

test('Cloudflare lifecycle consumes the credential snapshot account-context validator by default', async () => {
  const calls = [];
  const supervisor = {
    async start() { return { state: 'started' }; },
    async stop() { return { state: 'stopped' }; },
    health() { return { state: 'running' }; },
    async activateKillSwitch() {},
  };
  const lifecycle = createCloudflareTunnelLifecycle({
    supervisor,
    credentialSnapshot: {
      async getCredential() { return TOKEN; },
      async validateCredentialContext(stage) { calls.push(stage); return true; },
    },
    getGatewayStatus: async () => ({ state: 'ready', binding: '127.0.0.1' }),
    checkAvailability: async () => ({ status: 'installed' }),
  });
  const result = await lifecycle.start(START_OPTIONS);
  assert.equal(result.state, 'started');
  assert.deepEqual(calls, ['before_lookup', 'before_use']);
  await lifecycle.activateKillSwitch();
});

test('endpoint notifications contain only validated changes and require consent for updates', async () => {
  const harness = createHarness();
  await harness.lifecycle.start(START_OPTIONS);

  assert.deepEqual(await harness.lifecycle.updatePublicEndpoint({
    publicEndpoint: 'https://new.example.org',
    acknowledgePublicExposure: false,
  }), { state: 'confirmation_required' });
  assert.deepEqual(await harness.lifecycle.updatePublicEndpoint({
    publicEndpoint: 'http://new.example.org/path',
    acknowledgePublicExposure: true,
  }), { state: 'invalid_public_endpoint' });
  assert.deepEqual(await harness.lifecycle.updatePublicEndpoint({
    publicEndpoint: 'https://results.example.org',
    acknowledgePublicExposure: true,
  }), { state: 'unchanged', endpoint: 'https://results.example.org', notificationStatus: 'not_needed' });
  assert.equal(harness.endpointChanges.length, 1);

  assert.deepEqual(await harness.lifecycle.updatePublicEndpoint({
    publicEndpoint: 'https://New.Example.org/',
    acknowledgePublicExposure: true,
  }), {
    state: 'endpoint_changed',
    endpoint: 'https://new.example.org',
    routeStatus: 'not_verified',
    notificationStatus: 'delivered',
  });
  assert.deepEqual(harness.endpointChanges[1], {
    previousEndpoint: 'https://results.example.org',
    endpoint: 'https://new.example.org',
  });
  assert.equal(JSON.stringify(harness.endpointChanges).includes('password'), false);
  assert.equal(JSON.stringify(harness.endpointChanges).includes(TOKEN), false);
});

test('notification failures are reported generically without changing connector or route status', async () => {
  const synchronousFailure = createHarness({
    endpointNotifier() {
      throw new Error('SYNTHETIC_CALLBACK_DETAIL_MUST_NOT_LEAK');
    },
  });
  const started = await synchronousFailure.lifecycle.start(START_OPTIONS);
  assert.deepEqual(started, {
    state: 'started',
    endpoint: 'https://results.example.org',
    routeStatus: 'not_verified',
    notificationStatus: 'failed',
  });
  assert.deepEqual(synchronousFailure.lifecycle.getStatus(), {
    state: 'running',
    startedByThisProcess: true,
    operationInProgress: false,
    killSwitch: false,
    endpoint: 'https://results.example.org',
    routeStatus: 'not_verified',
  });
  assert.equal(JSON.stringify(started).includes('SYNTHETIC_CALLBACK_DETAIL'), false);

  let notificationCount = 0;
  const asynchronousFailure = createHarness({
    endpointNotifier() {
      notificationCount += 1;
      if (notificationCount === 1) return Promise.resolve();
      return Promise.reject(new Error('SYNTHETIC_ASYNC_CALLBACK_DETAIL_MUST_NOT_LEAK'));
    },
  });
  await asynchronousFailure.lifecycle.start(START_OPTIONS);
  const changed = await asynchronousFailure.lifecycle.updatePublicEndpoint({
    publicEndpoint: 'https://changed.example.org',
    acknowledgePublicExposure: true,
  });
  assert.deepEqual(changed, {
    state: 'endpoint_changed',
    endpoint: 'https://changed.example.org',
    routeStatus: 'not_verified',
    notificationStatus: 'failed',
  });
  assert.deepEqual(asynchronousFailure.lifecycle.getStatus(), {
    state: 'running',
    startedByThisProcess: true,
    operationInProgress: false,
    killSwitch: false,
    endpoint: 'https://changed.example.org',
    routeStatus: 'not_verified',
  });
  assert.equal(JSON.stringify(changed).includes('SYNTHETIC_ASYNC_CALLBACK_DETAIL'), false);
});

test('public exposure requires affirmative consent and a ready loopback-only gateway', async () => {
  const noConsent = createHarness();
  assert.deepEqual(await noConsent.lifecycle.start({
    ...START_OPTIONS,
    acknowledgePublicExposure: false,
  }), { state: 'confirmation_required' });
  assert.equal(noConsent.calls.some((call) => call.type === 'spawn'), false);

  const nonLoopback = createHarness({ gatewayStatus: { state: 'ready', binding: '0.0.0.0' } });
  assert.deepEqual(await nonLoopback.lifecycle.start(START_OPTIONS), { state: 'loopback_gateway_required' });
  assert.equal(nonLoopback.calls.some((call) => call.type === 'spawn'), false);
});

test('invalid endpoint, missing executable, and missing credential fail closed without leaking details', async () => {
  const invalidEndpoint = createHarness();
  assert.deepEqual(await invalidEndpoint.lifecycle.start({
    ...START_OPTIONS,
    publicEndpoint: 'https://user:password@localhost/private',
  }), { state: 'invalid_public_endpoint' });

  const unavailable = createHarness({ availability: { status: 'not_found' } });
  assert.deepEqual(await unavailable.lifecycle.start(START_OPTIONS), { state: 'cloudflared_unavailable' });
  assert.equal(unavailable.calls.some((call) => call.type === 'spawn'), false);

  const missingCredential = createHarness({ token: null });
  assert.deepEqual(await missingCredential.lifecycle.start(START_OPTIONS), { state: 'credential_unavailable' });
  assert.equal(missingCredential.calls.some((call) => call.type === 'spawn'), false);
});

test('start retries are bounded and the kill switch cleans up and prevents later starts', async () => {
  const harness = createHarness({
    spawnBehavior: ({ child, currentAttempt }) => {
      queueMicrotask(() => child.emit(currentAttempt === 0 ? 'error' : 'spawn', new Error('synthetic process failure')));
    },
  });
  assert.deepEqual(await harness.lifecycle.start(START_OPTIONS), {
    state: 'started',
    endpoint: 'https://results.example.org',
    routeStatus: 'not_verified',
    notificationStatus: 'delivered',
  });
  assert.equal(harness.calls.filter((call) => call.type === 'spawn').length, 2);
  assert.equal(harness.calls.filter((call) => call.type === 'retry_delay').length, 1);
  assert.deepEqual(await harness.lifecycle.activateKillSwitch(), { state: 'stopped', processCount: 0 });
  assert.deepEqual(harness.lifecycle.getStatus(), {
    state: 'stopped',
    startedByThisProcess: false,
    operationInProgress: false,
    killSwitch: true,
    endpoint: null,
    routeStatus: 'not_started',
  });
  assert.deepEqual(await harness.lifecycle.start(START_OPTIONS), { state: 'kill_switch_active' });
  assert.equal(JSON.stringify(harness.lifecycle.getStatus()).includes(TOKEN), false);
});

test('supervisor rejects non-allowlisted custom environment entries and bounds a stuck provider start', async () => {
  let launches = 0;
  const supervisor = createProviderProcessSupervisor({
    platform: 'win32',
    resolveExecutable: async () => 'C:\\Tools\\cloudflared.exe',
    spawnImpl: () => {
      launches += 1;
      return new FakeChild(61_001);
    },
    execFileImpl: (_executable, _args, _options, callback) => callback(null, '', ''),
    shutdownTimeoutMs: 100,
    startTimeoutMs: 100,
  });
  const configuration = {
    providerId: 'cloudflare_tunnel',
    args: ['tunnel', 'run', 'pilot-event'],
    cwd: 'C:\\DWBOT',
  };
  assert.deepEqual(await supervisor.start({
    ...configuration,
    providerEnvironment: { TUNNEL_TOKEN: TOKEN, UNSAFE_VALUE: 'not allowed' },
  }), { state: 'invalid_process_configuration' });
  assert.equal(launches, 0);

  const stuck = createProviderProcessSupervisor({
    platform: 'win32',
    resolveExecutable: async () => 'C:\\Tools\\cloudflared.exe',
    spawnImpl: () => {
      launches += 1;
      return new FakeChild(61_002);
    },
    execFileImpl: (_executable, _args, _options, callback) => callback(null, '', ''),
    shutdownTimeoutMs: 100,
    startTimeoutMs: 100,
    setTimeoutImpl: (callback) => {
      queueMicrotask(callback);
      return Object.freeze({ fakeTimer: true });
    },
    clearTimeoutImpl: () => {},
  });
  assert.deepEqual(await stuck.start({
    ...configuration,
    providerEnvironment: { TUNNEL_TOKEN: TOKEN },
  }), { state: 'provider_start_failed' });
  assert.equal(launches, 1);
  assert.deepEqual(stuck.health('cloudflare_tunnel'), { state: 'cleanup_failed' });
});
