import { isIP } from 'node:net';
import { buildParticipantTunnelCommandGuidance } from '../application/participant-tunnel-command-guidance.js';
import { createCloudflaredAvailabilityChecker } from './cloudflared-availability-checker.js';

const PROVIDER_ID = 'cloudflare_tunnel';
const CREDENTIAL_ID = 'cloudflare-tunnel';
const TOKEN_ENVIRONMENT_KEY = 'TUNNEL_TOKEN';
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PROCESS_STATES = new Set(['starting', 'running']);

function sanitizePublicEndpoint(value) {
  if (typeof value !== 'string' || value.length > 512) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const hostname = url.hostname.toLowerCase();
  const labels = hostname.split('.');
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      url.pathname !== '/' || url.search || url.hash || labels.length < 2 ||
      hostname.length > 253 || isIP(hostname) ||
      labels.some((label) => !DNS_LABEL_PATTERN.test(label)) ||
      ['localhost', 'local', 'invalid', 'test'].includes(labels.at(-1))) return null;
  return `https://${hostname}`;
}

function result(state, extra = {}) {
  return Object.freeze({ state, ...extra });
}

/**
 * Controls only the local named-Tunnel connector; route readiness remains unverified until separately checked.
 * The context validator must return true only while this process is in the Windows account context that loaded
 * the supplied credential snapshot. It receives no identity or credential values and must not return either.
 * Runtime integration is pending: no current caller supplies a verified Windows context validator.
 */
export function createCloudflareTunnelLifecycle({
  supervisor,
  credentialSnapshot,
  validateCredentialContext = (...args) => credentialSnapshot?.validateCredentialContext?.(...args) ?? false,
  getGatewayStatus,
  checkAvailability = createCloudflaredAvailabilityChecker(),
  onEndpointChange,
  sleepImpl = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  retryDelayMs = 200,
  maxStartAttempts = 2,
  endpointNotificationTimeoutMs = 2_000,
} = {}) {
  if (!supervisor || typeof supervisor.start !== 'function' || typeof supervisor.stop !== 'function' ||
      typeof supervisor.health !== 'function' || typeof supervisor.activateKillSwitch !== 'function' ||
      typeof credentialSnapshot?.getCredential !== 'function' || typeof getGatewayStatus !== 'function' ||
      typeof validateCredentialContext !== 'function' || typeof checkAvailability !== 'function' ||
      (onEndpointChange !== undefined && typeof onEndpointChange !== 'function') || typeof sleepImpl !== 'function' ||
      !Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 1_000 ||
      !Number.isSafeInteger(maxStartAttempts) || maxStartAttempts < 1 || maxStartAttempts > 2 ||
      !Number.isSafeInteger(endpointNotificationTimeoutMs) || endpointNotificationTimeoutMs < 100 ||
      endpointNotificationTimeoutMs > 30_000) {
    throw new TypeError('Cloudflare Tunnel lifecycle configuration is invalid.');
  }

  let pending = false;
  let startedByThisProcess = false;
  let killSwitchActive = false;
  let endpoint = null;
  let lastState = 'stopped';

  async function notifyEndpointChange(previousEndpoint, nextEndpoint) {
    if (previousEndpoint === nextEndpoint) return 'not_needed';
    if (typeof onEndpointChange !== 'function') return 'not_configured';
    let timer;
    const callbackResult = Promise.resolve()
      .then(() => onEndpointChange(Object.freeze({ previousEndpoint, endpoint: nextEndpoint })))
      .then(() => 'delivered', () => 'failed');
    const timeoutResult = new Promise((resolve) => {
      timer = setTimeout(() => resolve('failed'), endpointNotificationTimeoutMs);
    });
    try { return await Promise.race([callbackResult, timeoutResult]); }
    finally { clearTimeout(timer); }
  }

  function getStatus() {
    if (startedByThisProcess) {
      let processState = 'stopped';
      try { processState = supervisor.health(PROVIDER_ID)?.state || 'stopped'; } catch {}
      if (!PROCESS_STATES.has(processState)) {
        startedByThisProcess = false;
        endpoint = null;
        lastState = processState === 'failed' || processState === 'cleanup_failed' ? 'provider_failed' : 'stopped';
      }
    }
    return Object.freeze({
      state: pending ? 'operation_in_progress' : startedByThisProcess ? 'running' : lastState,
      startedByThisProcess,
      operationInProgress: pending,
      killSwitch: killSwitchActive,
      endpoint: startedByThisProcess ? endpoint : null,
      routeStatus: startedByThisProcess ? 'not_verified' : 'not_started',
    });
  }

  async function start({
    provider = PROVIDER_ID,
    tunnelId,
    port,
    cwd,
    publicEndpoint,
    setupComplete,
    acknowledgePublicExposure,
  } = {}) {
    if (provider !== PROVIDER_ID) return result('provider_not_supported');
    if (pending) return result('operation_in_progress');
    if (killSwitchActive) return result('kill_switch_active');
    if (startedByThisProcess) return result('already_started_by_this_process', { endpoint });

    pending = true;
    lastState = 'starting';
    try {
      const guidance = buildParticipantTunnelCommandGuidance({ provider: PROVIDER_ID, port, tunnelId });
      if (guidance.status !== 'available') return result(guidance.status);
      if (setupComplete !== true) return result('setup_incomplete');
      if (acknowledgePublicExposure !== true) return result('confirmation_required');
      const safeEndpoint = sanitizePublicEndpoint(publicEndpoint);
      if (!safeEndpoint) return result('invalid_public_endpoint');

      let gatewayStatus;
      try { gatewayStatus = await getGatewayStatus(); } catch {}
      if (gatewayStatus?.state !== 'ready' || gatewayStatus?.binding !== '127.0.0.1') {
        return result('loopback_gateway_required');
      }

      let availability;
      try { availability = await checkAvailability(); } catch {}
      if (availability?.status !== 'installed') return result('cloudflared_unavailable');

      let contextValid = false;
      try { contextValid = await validateCredentialContext('before_lookup') === true; } catch {}
      if (!contextValid) return result('credential_context_mismatch');

      let token;
      try { token = await credentialSnapshot.getCredential(CREDENTIAL_ID); } catch {}
      if (typeof token !== 'string' || token.length < 1 || token.length > 1200 ||
          token.trim() !== token || /\s/.test(token) || /[\0-\x1f\x7f]/.test(token)) {
        token = null;
        return result('credential_unavailable');
      }
      try { contextValid = await validateCredentialContext('before_use') === true; } catch { contextValid = false; }
      if (!contextValid) {
        token = null;
        return result('credential_context_mismatch');
      }

      const args = ['tunnel', 'run', tunnelId];
      let started = false;
      try {
        for (let attempt = 1; attempt <= maxStartAttempts; attempt += 1) {
          let outcome;
          try {
            outcome = await supervisor.start({
              providerId: PROVIDER_ID,
              args,
              cwd,
              providerEnvironment: { [TOKEN_ENVIRONMENT_KEY]: token },
            });
          } catch {}
          if (outcome?.state === 'started') {
            if (killSwitchActive) {
              lastState = 'kill_switch_active';
              return result('kill_switch_active');
            }
            started = true;
            break;
          }
          if (outcome?.state === 'kill_switch_active') {
            lastState = 'kill_switch_active';
            return result('kill_switch_active');
          }
          if (outcome?.state !== 'provider_start_failed' || attempt >= maxStartAttempts) break;
          let processState = 'unknown';
          try { processState = supervisor.health(PROVIDER_ID)?.state || 'unknown'; } catch {}
          if (processState !== 'stopped') break;
          if (retryDelayMs > 0) await sleepImpl(retryDelayMs);
        }
      } finally {
        // The supervisor copies this value only into the child environment; it never enters argv or status.
        token = null;
      }

      if (!started) {
        lastState = killSwitchActive ? 'kill_switch_active' : 'start_failed';
        return result(lastState);
      }
      startedByThisProcess = true;
      const previousEndpoint = endpoint;
      endpoint = safeEndpoint;
      lastState = 'running';
      const notificationStatus = await notifyEndpointChange(previousEndpoint, endpoint);
      return result('started', { endpoint, routeStatus: 'not_verified', notificationStatus });
    } finally {
      pending = false;
      if (!startedByThisProcess && lastState === 'starting') lastState = 'stopped';
    }
  }

  async function stop({ provider = PROVIDER_ID } = {}) {
    if (provider !== PROVIDER_ID) return result('provider_not_supported');
    if (pending) return result('operation_in_progress');
    if (!startedByThisProcess) return result('not_started_by_this_process');
    pending = true;
    try {
      let outcome;
      try { outcome = await supervisor.stop(PROVIDER_ID); } catch {}
      if (outcome?.state !== 'stopped') return result('stop_failed');
      startedByThisProcess = false;
      endpoint = null;
      lastState = 'stopped';
      return result('stopped');
    } finally {
      pending = false;
    }
  }

  async function updatePublicEndpoint({ publicEndpoint, acknowledgePublicExposure } = {}) {
    if (pending) return result('operation_in_progress');
    getStatus();
    if (!startedByThisProcess) return result('not_started_by_this_process');
    if (acknowledgePublicExposure !== true) return result('confirmation_required');
    const safeEndpoint = sanitizePublicEndpoint(publicEndpoint);
    if (!safeEndpoint) return result('invalid_public_endpoint');
    if (safeEndpoint === endpoint) return result('unchanged', { endpoint, notificationStatus: 'not_needed' });
    const previousEndpoint = endpoint;
    endpoint = safeEndpoint;
    const notificationStatus = await notifyEndpointChange(previousEndpoint, endpoint);
    return result('endpoint_changed', { endpoint, routeStatus: 'not_verified', notificationStatus });
  }

  async function activateKillSwitch() {
    killSwitchActive = true;
    pending = true;
    try {
      await supervisor.activateKillSwitch();
      startedByThisProcess = false;
      endpoint = null;
      lastState = 'stopped';
      return result('stopped', { processCount: 0 });
    } catch {
      lastState = 'cleanup_failed';
      return result('cleanup_failed');
    } finally {
      pending = false;
    }
  }

  return Object.freeze({ getStatus, start, stop, updatePublicEndpoint, activateKillSwitch, cleanup: activateKillSwitch });
}
