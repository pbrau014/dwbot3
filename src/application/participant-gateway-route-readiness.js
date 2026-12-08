import { createHash, randomBytes as cryptoRandomBytes } from 'node:crypto';

const HEALTH_PATH = '/healthz';
const MAX_HEALTH_BYTES = 2_048;
const SERVICE_NAME = 'dwbot-participant-read-only-gateway';
const EXTERNAL_CHECK_TTL_MS = 10 * 60 * 1000;

function normalizeGatewayUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.port) return null;
  return url;
}

async function readHealth(response) {
  const type = response.headers?.get?.('content-type');
  if (!type || !/^application\/json(?:\s*;|$)/i.test(type)) return null;
  const length = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(length) && length > MAX_HEALTH_BYTES) return null;
  let body;
  try {
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_HEALTH_BYTES) { await reader.cancel(); return null; }
        chunks.push(Buffer.from(value));
      }
      body = Buffer.concat(chunks).toString('utf8');
    } else {
      body = typeof response.text === 'function' ? await response.text() : JSON.stringify(await response.json());
    }
    if (typeof body !== 'string' || Buffer.byteLength(body, 'utf8') > MAX_HEALTH_BYTES) return null;
    return JSON.parse(body);
  } catch { return null; }
}

function hash(value) { return createHash('sha256').update(value).digest('hex'); }

export function createParticipantGatewayRouteReadiness({ gatewayUrl = null, getGatewayStatus, fetchImpl = globalThis.fetch, clock = () => new Date(), randomBytes = cryptoRandomBytes, timeoutMs = 5_000 } = {}) {
  if (typeof getGatewayStatus !== 'function' || typeof fetchImpl !== 'function' || typeof clock !== 'function' || typeof randomBytes !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 30_000) {
    throw new Error('Participant gateway route readiness configuration is invalid.');
  }
  let url = normalizeGatewayUrl(gatewayUrl);
  let probeRevision = 0;
  let externalChallenge = null;
  let externalCheckObservedAt = null;
  let current = Object.freeze({ state: 'ready', ownerRouteState: 'pending', routeState: 'pending', reason: url ? 'not_checked' : 'gateway_url_not_configured', routeHost: url?.host || null, checkedAt: null, externalCheckObservedAt: null });

  function clearExternalCheck() {
    externalChallenge = null;
    externalCheckObservedAt = null;
  }

  function nowMs() {
    try {
      const value = clock();
      const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    } catch {}
    return Date.now();
  }

  function setPending(reason, ownerRouteState = 'pending', checkedAt = null) {
    current = Object.freeze({ state: 'ready', ownerRouteState, routeState: 'pending', reason,
      routeHost: url?.host || null, checkedAt, externalCheckObservedAt });
    return current;
  }

  function getStatus() { return current; }

  function setGatewayUrl(value) {
    probeRevision += 1;
    url = normalizeGatewayUrl(value);
    clearExternalCheck();
    return setPending(url ? 'not_checked' : 'gateway_url_not_configured');
  }

  function invalidate() {
    probeRevision += 1;
    clearExternalCheck();
    return setPending(url ? 'not_checked' : 'gateway_url_not_configured');
  }

  async function verify() {
    const revision = ++probeRevision;
    if (!url) return current;
    const checkedUrl = url;
    clearExternalCheck();
    let local;
    try { local = await getGatewayStatus(); } catch { local = null; }
    if (revision !== probeRevision) return current;
    if (local?.state !== 'ready' || typeof local.gatewayInstanceId !== 'string' || !/^[A-Za-z0-9_-]{20,80}$/.test(local.gatewayInstanceId)) {
      current = Object.freeze({ state: 'ready', ownerRouteState: 'pending', routeState: 'pending', reason: 'local_gateway_unavailable', routeHost: url.host, checkedAt: null, externalCheckObservedAt: null });
      return current;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let outcome;
    try {
      const response = await fetchImpl(new URL(HEALTH_PATH, checkedUrl).toString(), {
        method: 'GET', headers: { accept: 'application/json' }, cache: 'no-store', redirect: 'error', signal: controller.signal,
      });
      const health = response?.ok === true && response?.redirected !== true ? await readHealth(response) : null;
      if (health?.service === SERVICE_NAME && health?.state === 'ready' && health?.gatewayInstanceId === local.gatewayInstanceId) {
        outcome = { ownerRouteState: 'ready', routeState: 'pending', reason: 'external_check_required' };
      } else {
        outcome = { ownerRouteState: 'unavailable', routeState: 'unavailable', reason: 'health_check_mismatch' };
      }
    } catch {
      outcome = { ownerRouteState: 'unavailable', routeState: 'unavailable', reason: controller.signal.aborted ? 'probe_timeout' : 'health_check_failed' };
    } finally {
      clearTimeout(timeout);
    }
    // A route change, tunnel stop, or newer probe owns the current status now.
    if (revision !== probeRevision) return current;
    let checkedAt;
    try { checkedAt = new Date(clock()).toISOString(); } catch { checkedAt = new Date().toISOString(); }
    current = Object.freeze({ state: 'ready', ...outcome, routeHost: url.host, checkedAt, externalCheckObservedAt: null });
    return current;
  }

  function prepareExternalCheck() {
    if (!url || current.ownerRouteState !== 'ready') {
      throw Object.assign(new Error('The organizer-side HTTPS route check must pass before an external check link can be created.'), { code: 'owner_route_check_required' });
    }
    const token = randomBytes(32).toString('base64url');
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) {
      throw new Error('Secure external route check randomness is unavailable.');
    }
    const expiresAtMs = nowMs() + EXTERNAL_CHECK_TTL_MS;
    const expiresAt = new Date(expiresAtMs).toISOString();
    clearExternalCheck();
    externalChallenge = { digest: hash(token), expiresAtMs };
    current = Object.freeze({ state: 'ready', ownerRouteState: 'ready', routeState: 'pending', reason: 'external_check_required',
      routeHost: url.host, checkedAt: current.checkedAt, externalCheckObservedAt: null, externalCheckExpiresAt: expiresAt });
    return Object.freeze({ checkUrl: new URL(`/external-check/${token}`, url).toString(), expiresAt });
  }

  function recordExternalCheck(token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(token) || !externalChallenge) return false;
    if (externalChallenge.expiresAtMs <= nowMs()) {
      externalChallenge = null;
      current = Object.freeze({ ...current, routeState: 'pending', reason: 'external_check_expired', externalCheckExpiresAt: null });
      return false;
    }
    if (hash(token) !== externalChallenge.digest) return false;
    externalChallenge = null;
    externalCheckObservedAt = new Date(nowMs()).toISOString();
    current = Object.freeze({ ...current, routeState: 'pending', reason: 'separate_network_confirmation_required',
      externalCheckObservedAt, externalCheckExpiresAt: null });
    return true;
  }

  function confirmExternalNetwork({ usedSeparateNetwork } = {}) {
    if (usedSeparateNetwork !== true || !externalCheckObservedAt || current.ownerRouteState !== 'ready') return current;
    current = Object.freeze({ ...current, routeState: 'ready', reason: 'external_check_confirmed' });
    return current;
  }

  return Object.freeze({ getStatus, setGatewayUrl, invalidate, verify, prepareExternalCheck, recordExternalCheck, confirmExternalNetwork });
}
