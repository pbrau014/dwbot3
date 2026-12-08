import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { buildDirectPortForwardGuidance } from '../../src/application/direct-port-forward-guidance.js';
import { startParticipantReadOnlyGatewayServer } from '../../src/runtime/participant-read-only-gateway-server.js';
import {
  assessExternalVantage,
  classifyNatTopology,
  inspectTlsCertificate,
  probeTrustedTlsEndpoint,
  validateTrustedProxyHeaders,
  verifyExternalVantage,
  verifyDnsPropagation,
  updateDdnsRecord,
} from '../../src/runtime/https-edge-policy.js';

test('Caddy guidance terminates HTTPS and proxies only to the loopback participant gateway', () => {
  const guidance = buildDirectPortForwardGuidance({ hostname: 'reader.example.invalid', lanPort: 45678 });
  assert.equal(guidance.status, 'operator_setup_required');
  assert.equal(guidance.caddyfile, 'reader.example.invalid {\n    reverse_proxy 127.0.0.1:45678\n}\n');
  assert.deepEqual(guidance.listener, {
    scheme: 'https', publicPorts: [80, 443], upstream: 'http://127.0.0.1:45678',
  });
  assert.equal(guidance.outboundRequestMade, false);
});

test('participant gateway rejects a public bind before creating a listener', async () => {
  await assert.rejects(startParticipantReadOnlyGatewayServer({
    gateway: { dispatch() {}, getStatus() {} },
    host: '0.0.0.0',
  }), /loopback address/);
});

test('forwarded headers are stripped from untrusted peers and only trusted HTTPS host metadata is accepted', () => {
  const spoofed = validateTrustedProxyHeaders({
    remoteAddress: '203.0.113.25',
    expectedHost: 'reader.example.invalid',
    headers: {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'reader.example.invalid',
      'x-forwarded-for': '127.0.0.1',
      accept: 'application/json',
    },
  });
  assert.equal(spoofed.accepted, false);
  assert.equal(spoofed.headers['x-forwarded-for'], undefined);
  assert.equal(spoofed.headers.accept, 'application/json');

  const trusted = validateTrustedProxyHeaders({
    remoteAddress: '::ffff:127.0.0.1',
    expectedHost: 'reader.example.invalid',
    headers: {
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'reader.example.invalid',
      'X-Forwarded-For': '198.51.100.55',
      authorization: 'Bearer SYNTHETIC_ONLY',
    },
  });
  assert.equal(trusted.accepted, true);
  assert.equal(trusted.scheme, 'https');
  assert.equal(trusted.headers['x-forwarded-for'], undefined);
  assert.equal(trusted.headers.authorization, 'Bearer SYNTHETIC_ONLY');

  const insecure = validateTrustedProxyHeaders({
    remoteAddress: '127.0.0.1',
    expectedHost: 'reader.example.invalid',
    headers: { 'x-forwarded-proto': 'http', 'x-forwarded-host': 'reader.example.invalid' },
  });
  assert.equal(insecure.accepted, false);
  assert.equal(validateTrustedProxyHeaders({
    remoteAddress: 'invalid',
    trustedProxyAddresses: ['invalid'],
    expectedHost: 'reader.example.invalid',
    headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'reader.example.invalid' },
  }).accepted, false);
});

test('certificate checks report malformed material and never claim an unverified chain is trusted', () => {
  assert.equal(inspectTlsCertificate({
    certificatePem: 'NOT A CERTIFICATE',
    hostname: 'reader.example.invalid',
  }).status, 'invalid_certificate');
  const unverifiedChain = inspectTlsCertificate({
    certificatePem: 'NOT A CERTIFICATE',
    hostname: 'reader.example.invalid',
    verifyCertificateChain: () => true,
  });
  assert.equal(unverifiedChain.chainStatus, 'not_verified');
  assert.equal(inspectTlsCertificate({
    certificatePem: 'NOT A CERTIFICATE',
    hostname: 'reader.example.invalid',
    verifyCertificateChain: () => { throw new Error('synthetic verifier failure'); },
  }).status, 'invalid_certificate');
});

test('trusted TLS endpoint probe opts into Node verification, is bounded, and supports an injected offline connector', async () => {
  let connectOptions;
  const socket = new EventEmitter();
  socket.authorized = true;
  socket.destroy = () => { socket.destroyedByProbe = true; };
  const verified = await probeTrustedTlsEndpoint({
    hostname: 'reader.example.invalid',
    lookup: (_hostname, _options, callback) => callback(null, [{ address: '8.8.8.8', family: 4 }]),
    connect: (options) => {
      connectOptions = options;
      options.lookup('reader.example.invalid', {}, (error, address, family) => {
        assert.ifError(error);
        assert.equal(address, '8.8.8.8');
        assert.equal(family, 4);
      });
      queueMicrotask(() => socket.emit('secureConnect'));
      return socket;
    },
  });
  assert.deepEqual(verified, {
    status: 'tls_verified',
    hostnameStatus: 'matched',
    chainStatus: 'verified',
    reason: 'trusted_tls_handshake_succeeded',
  });
  assert.equal(connectOptions.host, 'reader.example.invalid');
  assert.equal(connectOptions.servername, 'reader.example.invalid');
  assert.equal(connectOptions.rejectUnauthorized, true);
  assert.equal(Object.hasOwn(connectOptions, 'ca'), false);
  assert.equal(socket.destroyedByProbe, true);

  let allPublicRecords;
  const allAddressesSocket = new EventEmitter();
  allAddressesSocket.authorized = true;
  allAddressesSocket.destroy = () => {};
  const allAddressesResult = await probeTrustedTlsEndpoint({
    hostname: 'reader.example.invalid',
    lookup: (_hostname, _options, callback) => callback(null, [
      { address: '8.8.8.8', family: 4 },
      { address: '2606:4700:4700::1111', family: 6 },
    ]),
    connect: (options) => {
      options.lookup('reader.example.invalid', { all: true }, (error, addresses) => {
        assert.ifError(error);
        allPublicRecords = addresses;
      });
      queueMicrotask(() => allAddressesSocket.emit('secureConnect'));
      return allAddressesSocket;
    },
  });
  assert.equal(allAddressesResult.status, 'tls_verified');
  assert.deepEqual(allPublicRecords, [
    { address: '8.8.8.8', family: 4 },
    { address: '2606:4700:4700::1111', family: 6 },
  ]);

  let privateSocket;
  const privateAddress = await probeTrustedTlsEndpoint({
    hostname: 'reader.example.invalid',
    lookup: (_hostname, _options, callback) => callback(null, [{ address: '127.0.0.1', family: 4 }]),
    connect: (options) => {
      privateSocket = new EventEmitter();
      privateSocket.destroy = () => { privateSocket.destroyedByProbe = true; };
      options.lookup('reader.example.invalid', {}, (error) => {
        assert.ok(error);
        queueMicrotask(() => privateSocket.emit('error', error));
      });
      return privateSocket;
    },
  });
  assert.deepEqual(privateAddress, {
    status: 'not_verified',
    hostnameStatus: 'not_verified',
    chainStatus: 'not_verified',
    reason: 'tls_verification_failed',
  });
  assert.equal(privateSocket.destroyedByProbe, true);

  let invalidHostnameConnected = false;
  const invalidHostname = await probeTrustedTlsEndpoint({
    hostname: '127.0.0.1',
    connect: () => { invalidHostnameConnected = true; },
  });
  assert.equal(invalidHostname.status, 'not_verified');
  assert.equal(invalidHostnameConnected, false);

  let timeoutSocket;
  const timedOut = await probeTrustedTlsEndpoint({
    hostname: 'reader.example.invalid',
    timeoutMs: 10,
    connect: () => {
      timeoutSocket = new EventEmitter();
      timeoutSocket.destroy = () => { timeoutSocket.destroyedByProbe = true; };
      return timeoutSocket;
    },
  });
  assert.equal(timedOut.status, 'not_verified');
  assert.equal(timedOut.reason, 'tls_probe_timeout');
  assert.equal(timeoutSocket.destroyedByProbe, true);
});

test('local success and matching addresses do not claim independent external reachability', () => {
  assert.deepEqual(assessExternalVantage({
    independentlyConfirmed: false,
    observedAt: new Date().toISOString(),
  }), { status: 'NOT VERIFIED', reason: 'independent_external_confirmation_required' });
  assert.deepEqual(assessExternalVantage({
    independentlyConfirmed: true,
    observedAt: new Date().toISOString(),
  }), { status: 'NOT VERIFIED', reason: 'independent_external_confirmation_required' });
  const evidence = {
    challengeResponse: 'SYNTHETIC_PROOF_ONLY',
    observedAt: new Date().toISOString(),
  };
  const verified = assessExternalVantage({
    independentEvidence: evidence,
    verifyIndependentEvidence: (candidate) => candidate === evidence,
    organizerConfirmed: true,
  });
  assert.deepEqual(verified, {
    status: 'VERIFIED',
    reason: 'independent_external_confirmation_current',
  });
  assert.equal(JSON.stringify(verified).includes('SYNTHETIC_PROOF_ONLY'), false);
  assert.deepEqual(assessExternalVantage({
    independentEvidence: evidence,
    verifyIndependentEvidence: () => true,
  }), { status: 'NOT VERIFIED', reason: 'independent_external_confirmation_required' });
  assert.deepEqual(classifyNatTopology({
    wanAddress: '8.8.8.8',
    observedPublicAddress: '8.8.8.8',
  }), { status: 'address_matches', reason: 'external_reachability_still_unverified' });
});

test('Double NAT and CGNAT are detected without assuming direct forwarding will work', () => {
  assert.equal(classifyNatTopology({
    wanAddress: '100.64.10.1',
    observedPublicAddress: '203.0.113.10',
  }).reason, 'carrier_grade_nat_detected');
  assert.equal(classifyNatTopology({
    wanAddress: '192.168.1.10',
    observedPublicAddress: '8.8.8.8',
  }).reason, 'private_or_reserved_wan_address');
  assert.equal(classifyNatTopology({
    wanAddress: '8.8.8.8',
    observedPublicAddress: '1.1.1.1',
  }).reason, 'double_nat_or_upstream_translation_suspected');
});

test('DDNS propagation retries are bounded and injected resolver results only', async () => {
  let calls = 0;
  const delays = [];
  const result = await verifyDnsPropagation({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8'],
    maxAttempts: 3,
    retryDelayMs: 200,
    resolveAddresses: async () => (++calls === 1 ? ['8.8.4.4'] : ['8.8.8.8']),
    sleep: async (delay) => delays.push(delay),
  });
  assert.deepEqual(result, { status: 'verified', attempts: 2, reason: 'expected_addresses_observed' });
  assert.deepEqual(delays, [200]);

  calls = 0;
  const failed = await verifyDnsPropagation({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8'],
    maxAttempts: 2,
    retryDelayMs: 0,
    resolveAddresses: async () => { calls += 1; return ['8.8.4.4']; },
    sleep: async () => {},
  });
  assert.equal(failed.status, 'not_verified');
  assert.equal(failed.attempts, 2);
  assert.equal(calls, 2);
});

test('DDNS verification rejects malformed addresses and times out an injected resolver without exposing its data', async () => {
  const malformedHostname = await verifyDnsPropagation({
    hostname: 'reader..example.invalid',
    expectedAddresses: ['8.8.8.8'],
    resolveAddresses: async () => ['8.8.8.8'],
  });
  assert.equal(malformedHostname.status, 'not_verified');
  assert.equal(malformedHostname.attempts, 0);

  const malformedExpected = await verifyDnsPropagation({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8', 'not-an-ip'],
    resolveAddresses: async () => ['8.8.8.8'],
  });
  assert.deepEqual(malformedExpected, {
    status: 'not_verified',
    attempts: 0,
    reason: 'invalid_or_unavailable_dns_check',
  });
  const nonPublicExpected = await verifyDnsPropagation({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['127.0.0.1'],
    resolveAddresses: async () => ['127.0.0.1'],
  });
  assert.deepEqual(nonPublicExpected, {
    status: 'not_verified',
    attempts: 0,
    reason: 'invalid_or_unavailable_dns_check',
  });
  const nonPublicIpv6Expected = await verifyDnsPropagation({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['::1'],
    resolveAddresses: async () => ['::1'],
  });
  assert.equal(nonPublicIpv6Expected.attempts, 0);
  const malformedResponse = await verifyDnsPropagation({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8'],
    resolveAddresses: async () => ['8.8.8.8/24'],
  });
  assert.deepEqual(malformedResponse, {
    status: 'not_verified',
    attempts: 1,
    reason: 'invalid_dns_response',
  });

  let observedSignal;
  const timedOut = await verifyDnsPropagation({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8'],
    maxAttempts: 2,
    retryDelayMs: 0,
    timeoutMs: 10,
    resolveAddresses: async (_hostname, { signal }) => {
      observedSignal = signal;
      return new Promise(() => {});
    },
    sleep: async () => {},
  });
  assert.deepEqual(timedOut, {
    status: 'not_verified',
    attempts: 2,
    reason: 'dns_propagation_not_confirmed',
  });
  assert.equal(observedSignal.aborted, true);
  assert.equal(JSON.stringify(timedOut).includes('8.8.8.8'), false);
});

test('public DDNS updates use an injected provider and never imply propagation without resolver evidence', async () => {
  let updateCalls = 0;
  const submitted = await updateDdnsRecord({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8'],
    updateRecord: async ({ hostname, addresses }) => {
      updateCalls += 1;
      assert.equal(hostname, 'reader.example.invalid');
      assert.deepEqual(addresses, ['8.8.8.8']);
      return { accepted: true, token: 'SYNTHETIC_SECRET_MUST_NOT_ESCAPE' };
    },
  });
  assert.deepEqual(submitted, {
    status: 'update_submitted',
    propagationStatus: 'NOT VERIFIED',
    reason: 'resolver_evidence_required',
  });
  assert.equal(JSON.stringify(submitted).includes('SYNTHETIC_SECRET'), false);

  const confirmed = await updateDdnsRecord({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8'],
    updateRecord: async () => ({ accepted: true, token: 'SYNTHETIC_SECRET_MUST_NOT_ESCAPE' }),
    resolveAddresses: async () => ['8.8.8.8'],
  });
  assert.deepEqual(confirmed, {
    status: 'update_submitted',
    propagationStatus: 'VERIFIED',
    reason: 'expected_addresses_observed',
  });

  const rejectedPrivateAddress = await updateDdnsRecord({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['127.0.0.1'],
    updateRecord: async () => { updateCalls += 1; return true; },
  });
  assert.equal(rejectedPrivateAddress.status, 'not_verified');
  assert.equal(updateCalls, 1);

  const privateResolution = await updateDdnsRecord({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8'],
    updateRecord: async () => true,
    resolveAddresses: async () => ['192.0.2.10'],
  });
  assert.deepEqual(privateResolution, {
    status: 'update_submitted',
    propagationStatus: 'NOT VERIFIED',
    reason: 'invalid_dns_response',
  });

  let observedSignal;
  const timedOut = await updateDdnsRecord({
    hostname: 'reader.example.invalid',
    expectedAddresses: ['8.8.8.8'],
    timeoutMs: 20,
    updateRecord: async ({ signal }) => {
      observedSignal = signal;
      return new Promise(() => {});
    },
  });
  assert.deepEqual(timedOut, {
    status: 'not_verified',
    propagationStatus: 'NOT VERIFIED',
    reason: 'ddns_update_timeout',
  });
  assert.equal(observedSignal.aborted, true);
});

test('external-vantage verification requires a challenge-bound trusted verifier and times out injected probes', async () => {
  const challenge = 'SYNTHETIC_CHALLENGE_0123456789abcdef';
  const evidence = {
    challengeResponse: 'SYNTHETIC_EXTERNAL_PROOF_ONLY',
    observedAt: new Date().toISOString(),
  };
  const verified = await verifyExternalVantage({
    challenge,
    probeExternalVantage: async (receivedChallenge) => {
      assert.equal(receivedChallenge, challenge);
      return evidence;
    },
    verifyIndependentEvidence: (candidate, receivedChallenge) =>
      candidate === evidence && receivedChallenge === challenge,
    organizerConfirmed: true,
  });
  assert.deepEqual(verified, {
    status: 'VERIFIED',
    reason: 'independent_external_confirmation_current',
  });
  assert.equal(JSON.stringify(verified).includes('SYNTHETIC_EXTERNAL_PROOF_ONLY'), false);

  const unconfirmed = await verifyExternalVantage({
    challenge,
    probeExternalVantage: async () => evidence,
    verifyIndependentEvidence: () => true,
  });
  assert.deepEqual(unconfirmed, {
    status: 'NOT VERIFIED',
    reason: 'independent_external_confirmation_required',
  });

  let observedSignal;
  const timedOut = await verifyExternalVantage({
    challenge,
    organizerConfirmed: true,
    timeoutMs: 10,
    probeExternalVantage: async (_challenge, { signal }) => {
      observedSignal = signal;
      return new Promise(() => {});
    },
    verifyIndependentEvidence: () => true,
  });
  assert.deepEqual(timedOut, { status: 'NOT VERIFIED', reason: 'external_probe_timeout' });
  assert.equal(observedSignal.aborted, true);
});
