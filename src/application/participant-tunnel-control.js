export function createParticipantTunnelControl({ runCommand, cloudflareLifecycle = null } = {}) {
  if (typeof runCommand !== 'function') throw new Error('A local tunnel command runner is required.');
  let pending = false;
  let cloudflarePending = false;
  let closed = false;
  let activeOperation = null;
  let cleanupPromise = null;
  let startedByThisProcess = false;
  const publicUrlPattern = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$/i;

  function track(operation) {
    activeOperation = operation;
    return operation.finally(() => { if (activeOperation === operation) activeOperation = null; });
  }

  async function invoke(args, successState) {
    if (pending) return Object.freeze({ state: 'operation_in_progress' });
    pending = true;
    try {
      const outcome = await runCommand('tailscale.exe', args);
      if (outcome?.ok !== true) return Object.freeze({ state: successState === 'start_requested' ? 'start_failed' : 'stop_failed' });
      if (successState === 'start_requested') startedByThisProcess = true;
      if (successState === 'stop_requested') startedByThisProcess = false;
      return Object.freeze({ state: successState, ...(successState === 'start_requested' && publicUrlPattern.test(outcome?.publicUrl || '') ? { publicUrl: outcome.publicUrl } : {}) });
    } catch {
      return Object.freeze({ state: successState === 'start_requested' ? 'start_failed' : 'stop_failed' });
    } finally { pending = false; }
  }

  return Object.freeze({
    getStatus() {
      const cloudflare = cloudflareLifecycle?.getStatus();
      return Object.freeze({
        startedByThisProcess: startedByThisProcess || cloudflare?.startedByThisProcess === true,
        operationInProgress: pending || cloudflarePending || cloudflare?.operationInProgress === true,
        activeProvider: startedByThisProcess ? 'tailscale_funnel' : cloudflare?.startedByThisProcess ? 'cloudflare_tunnel' : null,
        cloudflareManagedAvailable: cloudflareLifecycle !== null && !closed,
      });
    },
    async start({ provider, port, setupComplete, acknowledgePublicExposure, tunnelId, publicEndpoint, cwd } = {}) {
      if (closed) return Object.freeze({ state: 'kill_switch_active' });
      if (pending || cloudflarePending) return Object.freeze({ state: 'operation_in_progress' });
      if (provider === 'cloudflare_tunnel' && cloudflareLifecycle) {
        if (startedByThisProcess) return Object.freeze({ state: 'another_provider_active' });
        cloudflarePending = true;
        try {
          const result = await track(Promise.resolve().then(() => cloudflareLifecycle.start({ provider, port, setupComplete, acknowledgePublicExposure, tunnelId, publicEndpoint, cwd })));
          return result.state === 'started'
            ? Object.freeze({ state: 'start_requested', publicUrl: result.endpoint }) : result;
        } finally { cloudflarePending = false; }
      }
      if (provider !== 'tailscale_funnel') return Object.freeze({ state: 'provider_not_supported' });
      if (!Number.isInteger(port) || port < 42_000 || port > 61_999) return Object.freeze({ state: 'gateway_port_unavailable' });
      if (setupComplete !== true) return Object.freeze({ state: 'setup_incomplete' });
      if (acknowledgePublicExposure !== true) return Object.freeze({ state: 'confirmation_required' });
      if (cloudflareLifecycle?.getStatus().startedByThisProcess) return Object.freeze({ state: 'another_provider_active' });
      if (startedByThisProcess) return Object.freeze({ state: 'already_started_by_this_process' });
      return track(invoke(['funnel', '--bg', '--https=443', `http://127.0.0.1:${port}`], 'start_requested'));
    },
    async stop({ provider } = {}) {
      if (closed) return Object.freeze({ state: 'kill_switch_active' });
      if (pending || cloudflarePending) return Object.freeze({ state: 'operation_in_progress' });
      if (provider === 'cloudflare_tunnel' && cloudflareLifecycle) {
        cloudflarePending = true;
        try {
          const result = await track(Promise.resolve().then(() => cloudflareLifecycle.stop({ provider })));
          return result.state === 'stopped' ? Object.freeze({ state: 'stop_requested' }) : result;
        } finally { cloudflarePending = false; }
      }
      if (provider !== 'tailscale_funnel') return Object.freeze({ state: 'provider_not_supported' });
      if (!startedByThisProcess) return Object.freeze({ state: 'not_started_by_this_process' });
      return track(invoke(['funnel', '--https=443', 'off'], 'stop_requested'));
    },
    async cleanup() {
      if (cleanupPromise) return cleanupPromise;
      closed = true;
      cleanupPromise = (async () => {
        const results = await Promise.allSettled([Promise.resolve().then(() => cloudflareLifecycle?.cleanup()), activeOperation]);
        let failed = results.some((result) => result.status === 'rejected');
        if (startedByThisProcess) {
          const outcome = await invoke(['funnel', '--https=443', 'off'], 'stop_requested');
          failed ||= outcome.state !== 'stop_requested';
        }
        if (failed) throw new Error('Owned tunnel cleanup failed.');
      })();
      return cleanupPromise;
    },
  });
}
