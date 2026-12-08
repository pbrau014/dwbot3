export function createParticipantTunnelControl({ runCommand } = {}) {
  if (typeof runCommand !== 'function') throw new Error('A local tunnel command runner is required.');
  let pending = false;
  let startedByThisProcess = false;
  const publicUrlPattern = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$/i;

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
    getStatus() { return Object.freeze({ startedByThisProcess, operationInProgress: pending }); },
    async start({ provider, port, setupComplete, acknowledgePublicExposure } = {}) {
      if (provider !== 'tailscale_funnel') return Object.freeze({ state: 'provider_not_supported' });
      if (!Number.isInteger(port) || port < 42_000 || port > 61_999) return Object.freeze({ state: 'gateway_port_unavailable' });
      if (setupComplete !== true) return Object.freeze({ state: 'setup_incomplete' });
      if (acknowledgePublicExposure !== true) return Object.freeze({ state: 'confirmation_required' });
      if (startedByThisProcess) return Object.freeze({ state: 'already_started_by_this_process' });
      return invoke(['funnel', '--bg', '--https=443', `http://127.0.0.1:${port}`], 'start_requested');
    },
    async stop({ provider } = {}) {
      if (provider !== 'tailscale_funnel') return Object.freeze({ state: 'provider_not_supported' });
      if (!startedByThisProcess) return Object.freeze({ state: 'not_started_by_this_process' });
      return invoke(['funnel', '--https=443', 'off'], 'stop_requested');
    },
  });
}
