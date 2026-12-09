import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createCloudflareTunnelLifecycle } from './cloudflare-tunnel-lifecycle.js';
import { createProviderProcessSupervisor } from './provider-process-supervisor.js';
import { loadProviderCredentialSnapshot } from './windows-credential-store.js';

/** Opt in to a reviewed local executable; never discover an executable through the working directory. */
export function createManagedCloudflareTunnel({
  store, getGatewayStatus, environment = process.env, platform = process.platform,
} = {}) {
  const configured = environment.DWBOT_CLOUDFLARED_EXECUTABLE;
  if (platform !== 'win32' || typeof store?.get !== 'function' ||
      typeof configured !== 'string' || !/^[a-z]:\\/i.test(configured) ||
      path.win32.basename(configured).toLowerCase() !== 'cloudflared.exe' ||
      path.win32.normalize(configured) !== configured) return null;

  async function resolveExecutable(provider) {
    if (provider !== 'cloudflare_tunnel') throw new Error('Unsupported provider.');
    const physical = await realpath(configured);
    const info = await lstat(configured);
    if (!info.isFile() || info.isSymbolicLink() || physical.toLowerCase() !== configured.toLowerCase()) {
      throw new Error('Cloudflare connector executable is not a regular configured local file.');
    }
    return physical;
  }
  const supervisor = createProviderProcessSupervisor({ resolveExecutable, platform, environment });
  let credentials = null;
  let starting = false;
  const credentialSnapshot = Object.freeze({
    async getCredential(provider) { return credentials?.getCredential(provider) ?? null; },
    async validateCredentialContext(phase) {
      if (phase === 'before_lookup') {
        credentials?.clear();
        credentials = await loadProviderCredentialSnapshot({ store: {
          get: (name) => name === 'cloudflare-tunnel-token' ? store.get(name) : null,
        } });
      }
      return credentials?.validateCredentialContext() ?? false;
    },
  });
  const lifecycle = createCloudflareTunnelLifecycle({
    supervisor, credentialSnapshot, getGatewayStatus,
    checkAvailability: async () => {
      try { await resolveExecutable('cloudflare_tunnel'); return { status: 'installed' }; }
      catch { return { status: 'not_found' }; }
    },
  });
  return Object.freeze({
    getStatus() {
      const status = lifecycle.getStatus();
      const health = supervisor.health('cloudflare_tunnel').state;
      return ['cleanup_failed', 'failed'].includes(health)
        ? Object.freeze({ ...status, state: 'cleanup_failed', startedByThisProcess: true, routeStatus: 'not_verified' })
        : status;
    },
    async start(config) {
      if (starting) return { state: 'operation_in_progress' };
      starting = true;
      try { return await lifecycle.start(config); }
      finally { credentials?.clear(); credentials = null; starting = false; }
    },
    stop: lifecycle.stop,
    async cleanup() {
      const outcome = await lifecycle.activateKillSwitch();
      if (outcome?.state !== 'stopped') throw new Error('Cloudflare connector cleanup failed.');
      credentials?.clear(); credentials = null;
      return outcome;
    },
  });
}
