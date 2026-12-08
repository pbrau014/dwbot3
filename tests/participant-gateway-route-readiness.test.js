import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantGatewayRouteReadiness } from '../src/application/participant-gateway-route-readiness.js';

const HEALTH = { service: 'dwbot-participant-read-only-gateway', state: 'ready', gatewayInstanceId: 'instance-123456789012345' };

function response(body = HEALTH, { status = 200, redirected = false } = {}) {
  return { ok: status >= 200 && status < 300, status, redirected,
    headers: { get: (name) => name === 'content-type' ? 'application/json' : null },
    json: async () => body };
}

test('owner-side HTTPS probe verifies this gateway instance but leaves external readiness pending', async () => {
  let calls = 0;
  const service = createParticipantGatewayRouteReadiness({ gatewayUrl: 'https://viewer.example.test', getGatewayStatus: () => ({ state: 'ready', gatewayInstanceId: 'instance-123456789012345' }), fetchImpl: async (url, options) => {
    calls += 1;
    assert.equal(url, 'https://viewer.example.test/healthz');
    assert.equal(options.redirect, 'error');
    return response();
  }, clock: () => new Date('2026-11-13T12:00:00Z') });

  assert.equal(service.getStatus().routeState, 'pending');
  assert.equal(calls, 0);
  const checked = await service.verify();
  assert.equal(checked.state, 'ready');
  assert.equal(checked.ownerRouteState, 'ready');
  assert.equal(checked.routeState, 'pending');
  assert.equal(checked.reason, 'external_check_required');
  assert.equal(checked.routeHost, 'viewer.example.test');
  assert.equal(checked.checkedAt, '2026-11-13T12:00:00.000Z');
  assert.equal(calls, 1);
});

test('starting or stopping a tunnel invalidates an earlier route check without probing', async () => {
  let calls = 0;
  const service = createParticipantGatewayRouteReadiness({ gatewayUrl: 'https://viewer.example.test',
    getGatewayStatus: () => ({ state: 'ready', gatewayInstanceId: 'instance-123456789012345' }),
    fetchImpl: async () => { calls += 1; return response(); } });
  assert.equal((await service.verify()).routeState, 'pending');
  assert.equal(service.invalidate().routeState, 'pending');
  assert.equal(service.getStatus().reason, 'not_checked');
  assert.equal(calls, 1);
});

test('route probe cannot approve a different gateway instance or redirect', async () => {
  const service = createParticipantGatewayRouteReadiness({ gatewayUrl: 'https://viewer.example.test', getGatewayStatus: () => ({ state: 'ready', gatewayInstanceId: 'instance-123456789012345' }), fetchImpl: async () => response({ ...HEALTH, gatewayInstanceId: 'other-instance-123456789' }) });
  assert.equal((await service.verify()).routeState, 'unavailable');

  const redirect = createParticipantGatewayRouteReadiness({ gatewayUrl: 'https://viewer.example.test', getGatewayStatus: () => ({ state: 'ready', gatewayInstanceId: 'instance-123456789012345' }), fetchImpl: async () => response(HEALTH, { redirected: true }) });
  assert.equal((await redirect.verify()).routeState, 'unavailable');
});

test('route verification rejects unsafe or missing URLs without making a request', async () => {
  let calls = 0;
  for (const gatewayUrl of [null, 'http://viewer.example.test', 'https://user:pass@viewer.example.test', 'https://viewer.example.test/path', 'https://viewer.example.test/?token=x', 'https://viewer.example.test:8443']) {
    const service = createParticipantGatewayRouteReadiness({ gatewayUrl, getGatewayStatus: () => ({ state: 'ready', gatewayInstanceId: 'instance-123456789012345' }), fetchImpl: async () => { calls += 1; return response(); } });
    assert.equal((await service.verify()).routeState, 'pending');
  }
  assert.equal(calls, 0);
});

test('failed gateway health probe remains unavailable and can be retried', async () => {
  let attempts = 0;
  const service = createParticipantGatewayRouteReadiness({ gatewayUrl: 'https://viewer.example.test', getGatewayStatus: () => ({ state: 'ready', gatewayInstanceId: 'instance-123456789012345' }), fetchImpl: async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('offline');
    return response();
  } });
  assert.equal((await service.verify()).routeState, 'unavailable');
  assert.equal((await service.verify()).routeState, 'pending');
  assert.equal(attempts, 2);
});

test('administrator can configure a route during setup and every replacement requires a fresh explicit check', async () => {
  const requested = [];
  const service = createParticipantGatewayRouteReadiness({ gatewayUrl: null,
    getGatewayStatus: () => ({ state: 'ready', gatewayInstanceId: 'instance-123456789012345' }),
    fetchImpl: async (url) => { requested.push(url); return response(); } });
  assert.equal((await service.verify()).reason, 'gateway_url_not_configured');
  assert.equal(requested.length, 0);
  assert.equal(service.setGatewayUrl('https://viewer.example.test').routeState, 'pending');
  assert.equal((await service.verify()).routeState, 'pending');
  assert.equal(service.setGatewayUrl('https://replacement.example.test').reason, 'not_checked');
  assert.equal(requested.length, 1);
  assert.equal((await service.verify()).routeHost, 'replacement.example.test');
  assert.deepEqual(requested, ['https://viewer.example.test/healthz', 'https://replacement.example.test/healthz']);
});

test('route stays pending until its one-use outside-network check is reached and the administrator confirms separate-network use', async () => {
  let now = new Date('2026-11-13T12:00:00.000Z');
  const service = createParticipantGatewayRouteReadiness({ gatewayUrl: 'https://viewer.example.test',
    getGatewayStatus: () => ({ state: 'ready', gatewayInstanceId: 'instance-123456789012345' }),
    fetchImpl: async () => response(), clock: () => now,
    randomBytes: (size) => Buffer.alloc(size, 23) });

  const ownerCheck = await service.verify();
  assert.equal(ownerCheck.ownerRouteState, 'ready');
  assert.equal(ownerCheck.routeState, 'pending');
  assert.equal(ownerCheck.reason, 'external_check_required');

  const external = service.prepareExternalCheck();
  assert.equal(external.checkUrl, 'https://viewer.example.test/external-check/FxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxc');
  assert.equal(external.expiresAt, '2026-11-13T12:10:00.000Z');
  assert.equal(service.recordExternalCheck('not-the-issued-token'), false);
  assert.equal(service.recordExternalCheck('FxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxc'), true);
  assert.equal(service.getStatus().routeState, 'pending');
  assert.equal(service.getStatus().reason, 'separate_network_confirmation_required');
  assert.equal(service.confirmExternalNetwork({ usedSeparateNetwork: false }).routeState, 'pending');

  const confirmed = service.confirmExternalNetwork({ usedSeparateNetwork: true });
  assert.equal(confirmed.routeState, 'ready');
  assert.equal(confirmed.reason, 'external_check_confirmed');
  assert.equal(service.recordExternalCheck('FxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxc'), false);
  assert.equal(service.invalidate().routeState, 'pending');
  assert.equal(service.getStatus().ownerRouteState, 'pending');
});

test('outside-network check link expires and cannot be used before the owner-side probe succeeds', async () => {
  let now = new Date('2026-11-13T12:00:00.000Z');
  const service = createParticipantGatewayRouteReadiness({ gatewayUrl: 'https://viewer.example.test',
    getGatewayStatus: () => ({ state: 'ready', gatewayInstanceId: 'instance-123456789012345' }),
    fetchImpl: async () => response(), clock: () => now,
    randomBytes: (size) => Buffer.alloc(size, 11) });

  assert.throws(() => service.prepareExternalCheck(), { code: 'owner_route_check_required' });
  await service.verify();
  const external = service.prepareExternalCheck();
  const token = new URL(external.checkUrl).pathname.split('/').at(-1);
  now = new Date('2026-11-13T12:10:01.000Z');
  assert.equal(service.recordExternalCheck(token), false);
  assert.equal(service.getStatus().routeState, 'pending');
  assert.equal(service.getStatus().reason, 'external_check_expired');
  assert.equal(service.confirmExternalNetwork({ usedSeparateNetwork: true }).routeState, 'pending');
});

test('a superseded route probe cannot overwrite a replacement address or invalidation', async () => {
  for (const action of ['replace', 'invalidate']) {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const service = createParticipantGatewayRouteReadiness({ gatewayUrl: 'https://old.example.test',
      getGatewayStatus: () => ({ state: 'ready', gatewayInstanceId: HEALTH.gatewayInstanceId }),
      fetchImpl: () => pending });
    const check = service.verify();
    await Promise.resolve();
    const expected = action === 'replace' ? service.setGatewayUrl('https://new.example.test') : service.invalidate();
    release(response());
    assert.deepEqual(await check, expected);
    assert.deepEqual(service.getStatus(), expected);
  }
});

test('the latest route probe wins when an earlier request finishes later', async () => {
  let release;
  let calls = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const service = createParticipantGatewayRouteReadiness({ gatewayUrl: 'https://viewer.example.test',
    getGatewayStatus: () => ({ state: 'ready', gatewayInstanceId: HEALTH.gatewayInstanceId }),
    fetchImpl: () => ++calls === 1 ? pending : Promise.resolve(response({}, { status: 503 })) });
  const older = service.verify();
  await Promise.resolve();
  const latest = await service.verify();
  assert.equal(latest.routeState, 'unavailable');
  release(response());
  assert.deepEqual(await older, latest);
  assert.deepEqual(service.getStatus(), latest);
});
