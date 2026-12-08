import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createCloudflareDdnsAdapter } from '../../src/runtime/cloudflare-ddns-adapter.js';
import { createExternalVantageHttpAdapter } from '../../src/runtime/external-vantage-http-adapter.js';
import { createPublicDnsResolver } from '../../src/runtime/public-dns-resolver.js';
import { verifyDnsPropagation, verifyExternalVantage, updateDdnsRecord } from '../../src/runtime/https-edge-policy.js';
import { createRouteNetworkDiagnostics } from '../../src/runtime/route-network-diagnostics.js';

test('Cloudflare DDNS adapter requires per-update approval and a matching credential context', async () => {
  let fetchCalls = 0;
  const requests = [];
  const adapter = createCloudflareDdnsAdapter({
    getToken: async () => 'SYNTHETIC_CLOUDFLARE_DNS_TOKEN',
    zoneId: 'a'.repeat(32),
    expectedHostname: 'reader.example.invalid',
    recordIds: { A: ['b'.repeat(32)], AAAA: [] },
    authorizeUpdate: async () => true,
    validateCredentialContext: async (stage) => stage === 'before_lookup' || stage === 'before_use',
    fetchImpl: async (url, options) => {
      fetchCalls += 1;
      requests.push({ url: String(url), options });
      return {
        ok: true,
        headers: { get: () => null },
        async text() { return JSON.stringify({ success: true }); },
      };
    },
  });
  const result = await updateDdnsRecord({
    hostname: 'Reader.Example.Invalid',
    expectedAddresses: ['8.8.8.8'],
    updateRecord: adapter,
  });
  assert.deepEqual(result, {
    status: 'update_submitted',
    propagationStatus: 'NOT VERIFIED',
    reason: 'resolver_evidence_required',
  });
  assert.equal(fetchCalls, 1);
  assert.equal(requests[0].url, `https://api.cloudflare.com/client/v4/zones/${'a'.repeat(32)}/dns_records/${'b'.repeat(32)}`);
  assert.equal(requests[0].options.method, 'PATCH');
  assert.equal(requests[0].options.redirect, 'error');
  assert.equal(requests[0].options.headers.authorization, 'Bearer SYNTHETIC_CLOUDFLARE_DNS_TOKEN');
  assert.equal(requests[0].options.body, JSON.stringify({
    type: 'A', name: 'reader.example.invalid', content: '8.8.8.8', ttl: 1, proxied: false,
  }));
  assert.equal(JSON.stringify(result).includes('SYNTHETIC_CLOUDFLARE_DNS_TOKEN'), false);
  assert.deepEqual(await adapter({
    hostname: 'other.example.invalid',
    addresses: ['8.8.8.8'],
  }), { accepted: false, reason: 'invalid_dns_update' });
  assert.deepEqual(await adapter({
    hostname: 'reader.example.invalid',
    addresses: ['127.0.0.1'],
  }), { accepted: false, reason: 'invalid_dns_update' });
  assert.equal(fetchCalls, 1);

  const denied = createCloudflareDdnsAdapter({
    getToken: async () => 'SYNTHETIC_TOKEN',
    zoneId: 'a'.repeat(32),
    expectedHostname: 'reader.example.invalid',
    recordIds: { A: ['b'.repeat(32)], AAAA: [] },
    fetchImpl: async () => { fetchCalls += 1; throw new Error('must_not_send'); },
  });
  const rejected = await denied({ hostname: 'reader.example.invalid', addresses: ['8.8.8.8'] });
  assert.equal(rejected.accepted, false);
  assert.equal(fetchCalls, 1);
});

test('public DNS adapter is injectable, returns both record families, and respects cancellation', async () => {
  const hostCalls = [];
  const resolver = createPublicDnsResolver({
    resolverFactory: () => ({
      resolve4(host, callback) { hostCalls.push(host); callback(null, ['8.8.8.8']); },
      resolve6(host, callback) { hostCalls.push(host); callback(null, ['2606:4700:4700::1111']); },
      cancel() {},
    }),
  });
  const result = await verifyDnsPropagation({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8', '2606:4700:4700::1111'],
    resolveAddresses: resolver,
  });
  assert.equal(result.status, 'verified');
  assert.deepEqual(hostCalls, ['reader.example.invalid', 'reader.example.invalid']);

  let cancelled = false;
  const controller = new AbortController();
  const pendingResolver = createPublicDnsResolver({
    resolverFactory: () => ({
      resolve4() {},
      resolve6() {},
      cancel() { cancelled = true; },
    }),
  });
  const pending = pendingResolver('reader.example.invalid', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /dns_lookup_aborted/);
  assert.equal(cancelled, true);
});

test('external-vantage HTTP adapter uses a one-use challenge and only test-enabled loopback HTTP', async () => {
  const observedAt = new Date(Date.now() - 1_000).toISOString();
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      challenge: input.challenge,
      observedAt,
      proof: 'SYNTHETIC_LOOPBACK_PROOF',
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const challenge = 'A'.repeat(40);
    const probe = createExternalVantageHttpAdapter({
      endpoint: `http://127.0.0.1:${server.address().port}/challenge`,
      allowedHostnames: ['127.0.0.1'],
      allowLoopbackHttpForTests: true,
    });
    const result = await verifyExternalVantage({
      challenge,
      probeExternalVantage: probe,
      verifyIndependentEvidence: (evidence, expected) =>
        evidence.challenge === expected && evidence.proof === 'SYNTHETIC_LOOPBACK_PROOF',
      organizerConfirmed: true,
    });
    assert.deepEqual(result, {
      status: 'VERIFIED',
      reason: 'independent_external_confirmation_current',
    });
    assert.equal(JSON.stringify(result).includes('SYNTHETIC_LOOPBACK_PROOF'), false);
    assert.throws(() => createExternalVantageHttpAdapter({
      endpoint: `http://127.0.0.1:${server.address().port}/challenge`,
      allowedHostnames: ['127.0.0.1'],
    }), /configuration is invalid/);
    assert.throws(() => createExternalVantageHttpAdapter({
      endpoint: 'https://probe.example.invalid/challenge',
      allowedHostnames: ['untrusted.example.invalid'],
    }), /configuration is invalid/);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('external-vantage adapter bounds evidence and rejects redirects and malformed challenge values', async () => {
  let fetchCalls = 0;
  const adapter = createExternalVantageHttpAdapter({
    endpoint: 'https://probe.example.invalid/challenge',
    allowedHostnames: ['probe.example.invalid'],
    fetchImpl: async (_url, options) => {
      fetchCalls += 1;
      assert.equal(options.redirect, 'error');
      return {
        ok: true,
        headers: { get: () => String(9 * 1024) },
        async text() { return '{}'; },
      };
    },
  });
  await assert.rejects(adapter('invalid'), /external_probe_invalid/);
  assert.equal(fetchCalls, 0);
  await assert.rejects(adapter('A'.repeat(40)), /external_probe_evidence_too_large/);
  assert.equal(fetchCalls, 1);
});

test('route diagnostics composes injected DNS, DDNS, and independently verified vantage adapters', async () => {
  const challenge = 'B'.repeat(40);
  const evidence = {
    challenge,
    observedAt: new Date(Date.now() - 1_000).toISOString(),
    proof: 'SYNTHETIC_PROOF',
  };
  const diagnostics = createRouteNetworkDiagnostics({
    resolveAddresses: async () => ['8.8.8.8'],
    updateRecord: async () => ({ accepted: true }),
    probeExternalVantage: async () => evidence,
    verifyIndependentEvidence: (candidate, expectedChallenge) =>
      candidate === evidence && expectedChallenge === challenge,
  });
  assert.equal((await diagnostics.verifyDnsPropagation({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8'],
  })).status, 'verified');
  assert.deepEqual(await diagnostics.updateDdnsRecord({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8'],
  }), {
    status: 'update_submitted',
    propagationStatus: 'VERIFIED',
    reason: 'expected_addresses_observed',
  });
  assert.deepEqual(await diagnostics.verifyExternalVantage({
    challenge,
    organizerConfirmed: true,
  }), {
    status: 'VERIFIED',
    reason: 'independent_external_confirmation_current',
  });
});
