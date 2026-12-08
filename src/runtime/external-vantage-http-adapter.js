import { isIP } from 'node:net';
import { normalizePublicHostname } from '../application/direct-port-forward-guidance.js';

const MAX_EVIDENCE_BYTES = 8 * 1024;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

function isLoopbackHostname(hostname) {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '::1' ||
    (isIP(normalized) === 4 && normalized.startsWith('127.'));
}

function validateEndpoint(value, allowLoopbackHttpForTests, allowedHostnames) {
  if (typeof value !== 'string' || value.length > 512) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.username || url.password || url.hash || url.search ||
      (url.protocol !== 'https:' &&
       !(allowLoopbackHttpForTests === true && url.protocol === 'http:' && isLoopbackHostname(url.hostname)))) {
    return null;
  }
  const hostname = url.hostname.toLowerCase();
  if (!allowedHostnames.includes(hostname)) return null;
  if (url.protocol === 'https:' && (!normalizePublicHostname(hostname) || isIP(hostname))) return null;
  return url;
}

export function createExternalVantageHttpAdapter({
  endpoint,
  allowedHostnames = [],
  fetchImpl = globalThis.fetch,
  allowLoopbackHttpForTests = false,
  timeoutMs = 2_000,
} = {}) {
  const normalizedAllowedHostnames = Array.isArray(allowedHostnames)
    ? allowedHostnames.map((hostname) => typeof hostname === 'string' ? hostname.toLowerCase() : '')
    : [];
  const target = validateEndpoint(endpoint, allowLoopbackHttpForTests, normalizedAllowedHostnames);
  if (!target || normalizedAllowedHostnames.length === 0 ||
      typeof fetchImpl !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 10_000) {
    throw new TypeError('External vantage adapter configuration is invalid.');
  }

  return async function probeExternalVantage(challenge, { signal } = {}) {
    if (typeof challenge !== 'string' || !CHALLENGE_PATTERN.test(challenge) || signal?.aborted) {
      throw new Error('external_probe_invalid');
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(target, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ challenge }),
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response?.ok) throw new Error('external_probe_rejected');
      const length = Number(response.headers?.get?.('content-length'));
      if (Number.isFinite(length) && length > MAX_EVIDENCE_BYTES) throw new Error('external_probe_evidence_too_large');
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_EVIDENCE_BYTES) throw new Error('external_probe_evidence_too_large');
      const evidence = JSON.parse(text);
      if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
        throw new Error('external_probe_evidence_invalid');
      }
      return evidence;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  };
}
