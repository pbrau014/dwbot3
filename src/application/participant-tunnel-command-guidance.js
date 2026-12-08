export function buildParticipantTunnelCommandGuidance({ provider, port, tunnelId } = {}) {
  if (!Number.isInteger(port) || port < 42_000 || port > 61_999) return Object.freeze({ status: 'gateway_port_unavailable' });
  if (provider === 'tailscale_funnel') return Object.freeze({
    status: 'available', provider, port, activationMode: 'dwbot_controlled',
    startCommand: `tailscale funnel --bg --https=443 http://127.0.0.1:${port}`,
    stopCommand: 'tailscale funnel --https=443 off',
  });
  if (provider === 'cloudflare_tunnel') {
    if (typeof tunnelId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(tunnelId)) {
      return Object.freeze({ status: tunnelId == null || tunnelId === '' ? 'cloudflare_tunnel_id_required' : 'invalid_cloudflare_tunnel_id' });
    }
    return Object.freeze({
      status: 'available', provider, port, tunnelId, activationMode: 'operator_run',
      startCommand: `cloudflared tunnel run ${tunnelId}`,
      stopCommand: 'Press Ctrl+C in the same terminal running cloudflared.',
    });
  }
  return Object.freeze({ status: 'provider_not_supported_for_command' });
}
