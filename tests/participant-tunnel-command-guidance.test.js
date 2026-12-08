import test from 'node:test';
import assert from 'node:assert/strict';
import { buildParticipantTunnelCommandGuidance } from '../src/application/participant-tunnel-command-guidance.js';

test('Tailscale guidance targets only the isolated loopback gateway and includes a stop command', () => {
  assert.deepEqual(buildParticipantTunnelCommandGuidance({ provider: 'tailscale_funnel', port: 43123 }), {
    status: 'available', provider: 'tailscale_funnel', port: 43123, activationMode: 'dwbot_controlled',
    startCommand: 'tailscale funnel --bg --https=443 http://127.0.0.1:43123',
    stopCommand: 'tailscale funnel --https=443 off',
  });
});

test('tunnel guidance refuses unselected providers and unsafe ports', () => {
  assert.equal(buildParticipantTunnelCommandGuidance({ provider: 'ngrok', port: 43123 }).status, 'provider_not_supported_for_command');
  assert.equal(buildParticipantTunnelCommandGuidance({ provider: 'tailscale_funnel', port: 0 }).status, 'gateway_port_unavailable');
});

test('Cloudflare named Tunnel guidance requires a safe tunnel name and stays operator-run', () => {
  assert.deepEqual(buildParticipantTunnelCommandGuidance({ provider: 'cloudflare_tunnel', port: 43123, tunnelId: 'yolo-event' }), {
    status: 'available', provider: 'cloudflare_tunnel', port: 43123, tunnelId: 'yolo-event', activationMode: 'operator_run',
    startCommand: 'cloudflared tunnel run yolo-event',
    stopCommand: 'Press Ctrl+C in the same terminal running cloudflared.',
  });
  assert.equal(buildParticipantTunnelCommandGuidance({ provider: 'cloudflare_tunnel', port: 43123 }).status, 'cloudflare_tunnel_id_required');
  for (const tunnelId of ['../../other', 'name;whoami', 'name with spaces', '-token']) {
    assert.equal(buildParticipantTunnelCommandGuidance({ provider: 'cloudflare_tunnel', port: 43123, tunnelId }).status, 'invalid_cloudflare_tunnel_id');
  }
});
