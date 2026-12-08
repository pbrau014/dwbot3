import { isIP } from 'node:net';
import { X509Certificate } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import tls from 'node:tls';
import { normalizePublicHostname } from '../application/direct-port-forward-guidance.js';

const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

function normalizedAddress(value) {
  if (typeof value !== 'string') return null;
  if (value !== value.trim()) return null;
  const address = value.toLowerCase();
  const mapped = IPV4_MAPPED.exec(address);
  const result = mapped ? mapped[1] : address;
  return isIP(result) ? result : null;
}

function ipv4Number(address) {
  const parts = address.split('.').map(Number);
  return (((parts[0] * 256 + parts[1]) * 256 + parts[2]) * 256 + parts[3]) >>> 0;
}

function inIpv4Range(address, base, maskBits) {
  const mask = maskBits === 0 ? 0 : (0xffffffff << (32 - maskBits)) >>> 0;
  return (ipv4Number(address) & mask) === (ipv4Number(base) & mask);
}

function isNonPublicIpv4(address) {
  return [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
    ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
    ['198.51.100.0', 24], ['203.0.113.0', 24],
    ['224.0.0.0', 4], ['240.0.0.0', 4],
  ].some(([base, bits]) => inIpv4Range(address, base, bits));
}

function ipv6Number(address) {
  let value = address.toLowerCase();
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':');
    const ipv4 = value.slice(lastColon + 1);
    if (isIP(ipv4) !== 4) return null;
    const number = ipv4Number(ipv4);
    value = `${value.slice(0, lastColon + 1)}${(number >>> 16).toString(16)}:${(number & 0xffff).toString(16)}`;
  }
  const sections = value.split('::');
  if (sections.length > 2) return null;
  const left = sections[0] ? sections[0].split(':') : [];
  const right = sections.length === 2 && sections[1] ? sections[1].split(':') : [];
  const missing = sections.length === 2 ? 8 - left.length - right.length : 0;
  if ((sections.length === 2 && missing < 1) || (sections.length === 1 && left.length !== 8)) return null;
  const groups = sections.length === 2
    ? [...left, ...Array(missing).fill('0'), ...right]
    : left;
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.reduce((result, group) => (result << 16n) | BigInt(`0x${group}`), 0n);
}

function ipv6PrefixMatches(addressNumber, prefix, bits) {
  const prefixNumber = ipv6Number(prefix);
  return prefixNumber !== null &&
    (addressNumber >> BigInt(128 - bits)) === (prefixNumber >> BigInt(128 - bits));
}

export function isPublicRouteAddress(address) {
  if (isIP(address) === 4) return !isNonPublicIpv4(address);
  if (isIP(address) !== 6) return false;
  const number = ipv6Number(address);
  return number !== null && (number >> 125n) === 1n &&
    !ipv6PrefixMatches(number, '2001::', 23) &&
    !ipv6PrefixMatches(number, '2001:db8::', 32) &&
    !ipv6PrefixMatches(number, '2002::', 16) &&
    !ipv6PrefixMatches(number, '3fff::', 20);
}

function normalizedPublicAddresses(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const addresses = values.map(normalizedAddress);
  if (addresses.some((address) => address === null || !isPublicRouteAddress(address))) return null;
  return [...new Set(addresses)].sort();
}

export function classifyNatTopology({ wanAddress, observedPublicAddress } = {}) {
  const wan = normalizedAddress(wanAddress);
  const observed = normalizedAddress(observedPublicAddress);
  if (!wan || !observed || isIP(wan) !== 4 || isIP(observed) !== 4) {
    return Object.freeze({ status: 'not_verified', reason: 'valid_ipv4_addresses_required' });
  }
  if (inIpv4Range(wan, '100.64.0.0', 10)) {
    return Object.freeze({ status: 'limited', reason: 'carrier_grade_nat_detected' });
  }
  if (isNonPublicIpv4(wan)) {
    return Object.freeze({ status: 'limited', reason: 'private_or_reserved_wan_address' });
  }
  if (wan !== observed) return Object.freeze({ status: 'limited', reason: 'double_nat_or_upstream_translation_suspected' });
  return Object.freeze({ status: 'address_matches', reason: 'external_reachability_still_unverified' });
}

export function validateTrustedProxyHeaders({
  remoteAddress,
  headers = {},
  trustedProxyAddresses = ['127.0.0.1', '::1'],
  expectedHost,
} = {}) {
  const peer = normalizedAddress(remoteAddress);
  const trusted = peer !== null && Array.isArray(trustedProxyAddresses) &&
    trustedProxyAddresses.some((address) => normalizedAddress(address) === peer);
  const sourceHeaders = headers && typeof headers === 'object' && !Array.isArray(headers) ? headers : {};
  const normalizedHeaders = Object.fromEntries(Object.entries(sourceHeaders).map(([name, value]) => [name.toLowerCase(), value]));
  const safeHeaders = Object.fromEntries(Object.entries(sourceHeaders)
    .filter(([name]) => !/^x-forwarded-|^forwarded$/i.test(name)));
  if (!trusted) return Object.freeze({ accepted: false, trusted: false, headers: Object.freeze(safeHeaders) });

  const forwardedProto = normalizedHeaders['x-forwarded-proto'];
  const forwardedHost = normalizedHeaders['x-forwarded-host'];
  const normalizedExpectedHost = normalizePublicHostname(expectedHost);
  const normalizedForwardedHost = normalizePublicHostname(forwardedHost);
  if (forwardedProto !== 'https' || !normalizedExpectedHost || normalizedForwardedHost !== normalizedExpectedHost) {
    return Object.freeze({ accepted: false, trusted: true, headers: Object.freeze(safeHeaders) });
  }
  return Object.freeze({
    accepted: true,
    trusted: true,
    scheme: 'https',
    host: normalizedExpectedHost,
    headers: Object.freeze(safeHeaders),
  });
}

export function inspectTlsCertificate({
  certificatePem,
  hostname,
  now = new Date(),
  clockSkewMs = 120_000,
  verifyCertificateChain,
} = {}) {
  const expectedHostname = normalizePublicHostname(hostname);
  if (typeof certificatePem !== 'string' || !expectedHostname || !(now instanceof Date) ||
      !Number.isFinite(now.getTime()) || !Number.isSafeInteger(clockSkewMs) || clockSkewMs < 0 || clockSkewMs > 300_000) {
    return Object.freeze({ status: 'invalid_input', hostnameStatus: 'not_verified', chainStatus: 'not_verified', validityStatus: 'not_verified' });
  }
  let certificate;
  try { certificate = new X509Certificate(certificatePem); }
  catch { return Object.freeze({ status: 'invalid_certificate', hostnameStatus: 'not_verified', chainStatus: 'not_verified', validityStatus: 'not_verified' }); }

  const notBefore = Date.parse(certificate.validFrom);
  const notAfter = Date.parse(certificate.validTo);
  const hostnameStatus = certificate.checkHost(expectedHostname) ? 'matched' : 'mismatch';
  const validityStatus = now.getTime() + clockSkewMs >= notBefore && now.getTime() - clockSkewMs < notAfter
    ? 'valid' : 'expired_or_not_yet_valid';
  let chainStatus = 'not_verified';
  if (typeof verifyCertificateChain === 'function') {
    // This callback is a trust boundary: callers must supply a verifier that
    // uses Node's trusted TLS verification or an equivalent trusted verifier.
    try { chainStatus = verifyCertificateChain(certificate) === true ? 'verified' : 'invalid'; }
    catch { chainStatus = 'invalid'; }
  }
  const status = hostnameStatus === 'matched' && validityStatus === 'valid' && chainStatus === 'verified'
    ? 'verified' : 'not_verified';
  return Object.freeze({ status, hostnameStatus, chainStatus, validityStatus });
}

export async function probeTrustedTlsEndpoint({
  hostname,
  port = 443,
  timeoutMs = 3_000,
  connect = tls.connect,
  lookup = dnsLookup,
} = {}) {
  // This is an owner-side TLS check only; it is not evidence of outside-LAN
  // reachability or route readiness.
  const host = normalizePublicHostname(hostname);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65_535 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000 ||
      typeof connect !== 'function' || typeof lookup !== 'function') {
    return Object.freeze({
      status: 'not_verified',
      hostnameStatus: 'not_verified',
      chainStatus: 'not_verified',
      reason: 'invalid_or_unavailable_tls_probe',
    });
  }

  let socket;
  try {
    const publicOnlyLookup = (requestedHost, lookupOptions, callback) => {
      if (typeof callback !== 'function') return;
      if (typeof requestedHost !== 'string' || requestedHost.toLowerCase() !== host) {
        callback(new Error('tls_lookup_rejected'));
        return;
      }
      let settled = false;
      const finishLookup = (...args) => {
        if (settled) return;
        settled = true;
        callback(...args);
      };
      try {
        lookup(host, { all: true, verbatim: true }, (error, records) => {
          if (error || !Array.isArray(records) || records.length < 1 || records.length > 32) {
            finishLookup(new Error('tls_lookup_failed'));
            return;
          }
          const safeRecords = records.map((record) => {
            const address = normalizedAddress(record?.address);
            const family = isIP(address || '');
            return address && family === record?.family && isPublicRouteAddress(address)
              ? { address, family }
              : null;
          });
          if (safeRecords.some((record) => record === null)) {
            finishLookup(new Error('tls_address_not_public'));
            return;
          }
          if (lookupOptions?.all === true) finishLookup(null, safeRecords);
          else finishLookup(null, safeRecords[0].address, safeRecords[0].family);
        });
      } catch {
        finishLookup(new Error('tls_lookup_failed'));
      }
    };
    // Node's default CA set and checkServerIdentity are retained: no `ca`
    // override and no disabled hostname or certificate verification.
    socket = connect({
      host,
      port,
      servername: host,
      rejectUnauthorized: true,
      lookup: publicOnlyLookup,
    });
  } catch {
    return Object.freeze({
      status: 'not_verified',
      hostnameStatus: 'not_verified',
      chainStatus: 'not_verified',
      reason: 'tls_connection_failed',
    });
  }
  if (!socket || typeof socket.once !== 'function' || typeof socket.destroy !== 'function') {
    try { socket?.destroy?.(); } catch { /* Do not surface connector details. */ }
    return Object.freeze({
      status: 'not_verified',
      hostnameStatus: 'not_verified',
      chainStatus: 'not_verified',
      reason: 'tls_connection_failed',
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const finish = (authorized, reason) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch { /* Do not surface socket details. */ }
      resolve(Object.freeze(authorized
        ? {
          status: 'tls_verified',
          hostnameStatus: 'matched',
          chainStatus: 'verified',
          reason: 'trusted_tls_handshake_succeeded',
        }
        : {
          status: 'not_verified',
          hostnameStatus: 'not_verified',
          chainStatus: 'not_verified',
          reason,
        }));
    };
    timer = setTimeout(() => finish(false, 'tls_probe_timeout'), timeoutMs);
    try {
      socket.once('secureConnect', () => {
        let authorized = false;
        try { authorized = socket.authorized === true; } catch { /* Fail closed. */ }
        finish(authorized, 'tls_verification_failed');
      });
      socket.once('error', () => finish(false, 'tls_verification_failed'));
      socket.once('close', () => finish(false, 'tls_connection_closed'));
    } catch {
      finish(false, 'tls_connection_failed');
    }
  });
}

export async function verifyDnsPropagation({
  hostname,
  expectedAddresses,
  resolveAddresses,
  maxAttempts = 3,
  retryDelayMs = 500,
  timeoutMs = 2_000,
  sleep = (delay) => new Promise((resolve) => setTimeout(resolve, delay)),
} = {}) {
  const host = normalizePublicHostname(hostname);
  const expected = normalizedPublicAddresses(expectedAddresses);
  if (!host || !expected ||
      typeof resolveAddresses !== 'function' ||
      typeof sleep !== 'function' || !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5 ||
      !Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 5_000 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000) {
    return Object.freeze({ status: 'not_verified', attempts: 0, reason: 'invalid_or_unavailable_dns_check' });
  }
  const runBounded = async (operation) => {
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => operation(controller.signal)),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('probe_timeout'));
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const addresses = await runBounded((signal) => resolveAddresses(host, { signal }));
      if (!Array.isArray(addresses)) {
        return Object.freeze({ status: 'not_verified', attempts: attempt, reason: 'invalid_dns_response' });
      }
      const normalized = addresses.map(normalizedAddress);
      if (normalized.some((address) => address === null || !isPublicRouteAddress(address))) {
        return Object.freeze({ status: 'not_verified', attempts: attempt, reason: 'invalid_dns_response' });
      }
      const observed = [...new Set(normalized)].sort();
      if (expected.length === observed.length &&
          expected.every((address, index) => address === observed[index])) {
        return Object.freeze({ status: 'verified', attempts: attempt, reason: 'expected_addresses_observed' });
      }
    } catch { /* Retry with a fresh bounded resolver call. */ }
    if (attempt < maxAttempts) {
      try {
        await runBounded((signal) => sleep(retryDelayMs, { signal }));
      } catch {
        return Object.freeze({ status: 'not_verified', attempts: attempt, reason: 'dns_retry_delay_failed' });
      }
    }
  }
  return Object.freeze({ status: 'not_verified', attempts: maxAttempts, reason: 'dns_propagation_not_confirmed' });
}

export async function updateDdnsRecord({
  hostname,
  expectedAddresses,
  updateRecord,
  resolveAddresses,
  maxAttempts = 3,
  retryDelayMs = 500,
  timeoutMs = 2_000,
  sleep,
} = {}) {
  const host = normalizePublicHostname(hostname);
  const addresses = normalizedPublicAddresses(expectedAddresses);
  if (!host || !addresses || typeof updateRecord !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5 ||
      !Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 5_000 ||
      (sleep !== undefined && typeof sleep !== 'function')) {
    return Object.freeze({
      status: 'not_verified',
      propagationStatus: 'NOT VERIFIED',
      reason: 'invalid_or_unavailable_ddns_update',
    });
  }

  const controller = new AbortController();
  let timer;
  let timedOut = false;
  let accepted = false;
  try {
    const updateResult = await Promise.race([
      Promise.resolve().then(() => updateRecord({
        hostname: host,
        addresses,
        signal: controller.signal,
      })),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new Error('ddns_update_timeout'));
        }, timeoutMs);
      }),
    ]);
    accepted = updateResult === true ||
      (updateResult !== null && typeof updateResult === 'object' && updateResult.accepted === true);
  } catch {
    return Object.freeze({
      status: 'not_verified',
      propagationStatus: 'NOT VERIFIED',
      reason: timedOut ? 'ddns_update_timeout' : 'ddns_update_failed',
    });
  } finally {
    clearTimeout(timer);
  }

  if (!accepted) {
    return Object.freeze({
      status: 'not_verified',
      propagationStatus: 'NOT VERIFIED',
      reason: 'ddns_update_not_confirmed',
    });
  }
  if (typeof resolveAddresses !== 'function') {
    return Object.freeze({
      status: 'update_submitted',
      propagationStatus: 'NOT VERIFIED',
      reason: 'resolver_evidence_required',
    });
  }

  const propagation = await verifyDnsPropagation({
    hostname: host,
    expectedAddresses: addresses,
    resolveAddresses,
    maxAttempts,
    retryDelayMs,
    timeoutMs,
    sleep,
  });
  const propagated = propagation.status === 'verified';
  return Object.freeze({
    status: 'update_submitted',
    propagationStatus: propagated ? 'VERIFIED' : 'NOT VERIFIED',
    reason: propagated ? 'expected_addresses_observed' : propagation.reason,
  });
}

export function assessExternalVantage({
  independentEvidence,
  verifyIndependentEvidence,
  organizerConfirmed,
  now = new Date(),
  maxAgeMs = 10 * 60 * 1000,
} = {}) {
  // A caller-supplied boolean or timestamp is not evidence that a request
  // reached the route from outside the owner's network. Only a trusted
  // verifier may attest a fresh, single-use challenge response and its
  // independent vantage; organizer confirmation is a separate required gate.
  if (organizerConfirmed !== true || !independentEvidence ||
      typeof verifyIndependentEvidence !== 'function' || !(now instanceof Date) ||
      !Number.isFinite(now.getTime()) || !Number.isSafeInteger(maxAgeMs) ||
      maxAgeMs < 1_000 || maxAgeMs > 60 * 60 * 1000) {
    return Object.freeze({ status: 'NOT VERIFIED', reason: 'independent_external_confirmation_required' });
  }
  let verified = false;
  try {
    verified = verifyIndependentEvidence(independentEvidence) === true;
  } catch {
    verified = false;
  }
  let evidenceObservedAt;
  try {
    if (independentEvidence && typeof independentEvidence === 'object' && !Array.isArray(independentEvidence)) {
      evidenceObservedAt = independentEvidence.observedAt;
    }
  } catch {
    evidenceObservedAt = undefined;
  }
  if (!verified || typeof evidenceObservedAt !== 'string' || !Number.isFinite(Date.parse(evidenceObservedAt))) {
    return Object.freeze({ status: 'NOT VERIFIED', reason: 'independent_external_confirmation_required' });
  }
  const age = now.getTime() - Date.parse(evidenceObservedAt);
  return age >= 0 && age <= maxAgeMs
    ? Object.freeze({ status: 'VERIFIED', reason: 'independent_external_confirmation_current' })
    : Object.freeze({ status: 'NOT VERIFIED', reason: 'external_confirmation_stale_or_future_dated' });
}

export async function verifyExternalVantage({
  challenge,
  probeExternalVantage,
  verifyIndependentEvidence,
  organizerConfirmed,
  now = new Date(),
  maxAgeMs = 10 * 60 * 1000,
  timeoutMs = 2_000,
} = {}) {
  if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(challenge) ||
      typeof probeExternalVantage !== 'function' || typeof verifyIndependentEvidence !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000) {
    return Object.freeze({ status: 'NOT VERIFIED', reason: 'independent_external_confirmation_required' });
  }
  const controller = new AbortController();
  let timer;
  let timedOut = false;
  try {
    const evidence = await Promise.race([
      Promise.resolve().then(() => probeExternalVantage(challenge, { signal: controller.signal })),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new Error('external_probe_timeout'));
        }, timeoutMs);
      }),
    ]);
    return assessExternalVantage({
      independentEvidence: evidence,
      verifyIndependentEvidence: (candidate) => verifyIndependentEvidence(candidate, challenge),
      organizerConfirmed,
      now,
      maxAgeMs,
    });
  } catch {
    return Object.freeze({
      status: 'NOT VERIFIED',
      reason: timedOut ? 'external_probe_timeout' : 'external_probe_failed',
    });
  } finally {
    clearTimeout(timer);
  }
}
