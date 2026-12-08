import { isIP } from 'node:net';
import { normalizePublicHostname } from '../application/direct-port-forward-guidance.js';
import { isPublicRouteAddress } from './https-edge-policy.js';

const API_ORIGIN = 'https://api.cloudflare.com/client/v4';
const CLOUDFLARE_ID_PATTERN = /^[a-f0-9]{32}$/i;
const MAX_PROVIDER_RESPONSE_BYTES = 8 * 1024;

function validAddress(address, type) {
  return typeof address === 'string' && address === address.trim() &&
    isIP(address) === (type === 'A' ? 4 : 6) && isPublicRouteAddress(address);
}

export function createCloudflareDdnsAdapter({
  getToken,
  zoneId,
  expectedHostname,
  recordIds,
  authorizeUpdate = async () => false,
  validateCredentialContext = async () => false,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5_000,
} = {}) {
  const configuredHostname = normalizePublicHostname(expectedHostname);
  if (typeof getToken !== 'function' || !CLOUDFLARE_ID_PATTERN.test(zoneId || '') ||
      !configuredHostname ||
      !recordIds || typeof recordIds !== 'object' || Array.isArray(recordIds) ||
      typeof authorizeUpdate !== 'function' || typeof validateCredentialContext !== 'function' ||
      typeof fetchImpl !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15_000) {
    throw new TypeError('Cloudflare DDNS adapter configuration is invalid.');
  }

  const safeRecordIds = Object.freeze({
    A: Object.freeze(Array.isArray(recordIds.A) ? [...recordIds.A] : []),
    AAAA: Object.freeze(Array.isArray(recordIds.AAAA) ? [...recordIds.AAAA] : []),
  });
  if ([...safeRecordIds.A, ...safeRecordIds.AAAA].some((id) => !CLOUDFLARE_ID_PATTERN.test(id))) {
    throw new TypeError('Cloudflare DNS record identifiers are invalid.');
  }

  return async function updateRecord({ hostname, addresses, signal } = {}) {
    const host = normalizePublicHostname(hostname);
    if (!host || host !== configuredHostname || !Array.isArray(addresses) ||
        addresses.length < 1 || addresses.length > 4 ||
        addresses.some((address) => isIP(address) === 0 || !isPublicRouteAddress(address)) ||
        new Set(addresses).size !== addresses.length) {
      return Object.freeze({ accepted: false, reason: 'invalid_dns_update' });
    }
    let authorized = false;
    let contextValid = false;
    try {
      authorized = await authorizeUpdate(Object.freeze({ hostname: host, addresses: [...addresses] })) === true;
      contextValid = await validateCredentialContext('before_lookup') === true;
    } catch {}
    if (!authorized || !contextValid || signal?.aborted) {
      return Object.freeze({ accepted: false, reason: 'update_not_authorized' });
    }

    let token;
    try { token = await getToken(); } catch {}
    if (typeof token !== 'string' || token.length < 1 || token.length > 1200 ||
        token.trim() !== token || /\s/.test(token) || /[\0-\x1f\x7f]/.test(token)) {
      token = null;
      return Object.freeze({ accepted: false, reason: 'credential_unavailable' });
    }
    try {
      contextValid = await validateCredentialContext('before_use') === true;
      if (!contextValid || signal?.aborted) {
        return Object.freeze({ accepted: false, reason: 'credential_context_mismatch' });
      }
      const grouped = { A: [], AAAA: [] };
      for (const address of addresses) {
        const type = isIP(address) === 4 ? 'A' : 'AAAA';
        if (!validAddress(address, type)) return Object.freeze({ accepted: false, reason: 'invalid_dns_update' });
        grouped[type].push(address);
      }
      if (grouped.A.length !== safeRecordIds.A.length ||
          grouped.AAAA.length !== safeRecordIds.AAAA.length) {
        return Object.freeze({ accepted: false, reason: 'record_configuration_mismatch' });
      }
      const updates = [
        ...grouped.A.map((content, index) => ({ type: 'A', content, recordId: safeRecordIds.A[index] })),
        ...grouped.AAAA.map((content, index) => ({ type: 'AAAA', content, recordId: safeRecordIds.AAAA[index] })),
      ];
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const results = await Promise.all(updates.map(async ({ type, content, recordId }) => {
          const response = await fetchImpl(
            `${API_ORIGIN}/zones/${zoneId}/dns_records/${recordId}`,
            {
              method: 'PATCH',
              headers: {
                accept: 'application/json',
                authorization: `Bearer ${token}`,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ type, name: host, content, ttl: 1, proxied: false }),
              redirect: 'error',
              signal: controller.signal,
            },
          );
          if (!response?.ok) return false;
          const contentLength = Number(response.headers?.get?.('content-length'));
          if (Number.isFinite(contentLength) && contentLength > MAX_PROVIDER_RESPONSE_BYTES) return false;
          let text;
          try { text = await response.text(); } catch { return false; }
          if (Buffer.byteLength(text, 'utf8') > MAX_PROVIDER_RESPONSE_BYTES) return false;
          let payload;
          try { payload = JSON.parse(text); } catch { return false; }
          return payload?.success === true;
        }));
        return Object.freeze({
          accepted: results.length > 0 && results.every(Boolean),
          reason: results.every(Boolean) ? 'provider_accepted' : 'provider_rejected',
        });
      } catch {
        return Object.freeze({ accepted: false, reason: 'provider_request_failed' });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        token = null;
      }
    } finally {
      token = null;
    }
  };
}
