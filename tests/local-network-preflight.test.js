import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalNetworkPreflight } from '../src/runtime/local-network-preflight.js';

test('local network preflight returns only private IPv4 reservation details and never claims a public route', async () => {
  const preflight = createLocalNetworkPreflight({
    gatewayPort: 45678,
    networkInterfaces: () => ({
      loopback: [{ family: 'IPv4', address: '127.0.0.1', internal: true, mac: '00:00:00:00:00:00' }],
      WiFi: [
        { family: 'IPv4', address: '192.168.1.24', netmask: '255.255.255.0', internal: false, mac: 'AA:BB:CC:DD:EE:FF' },
        { family: 'IPv6', address: 'fe80::1', internal: false, mac: 'AA:BB:CC:DD:EE:FF' },
      ],
      vpn: [{ family: 4, address: '10.0.0.4', netmask: '255.255.255.0', internal: false, mac: '11:22:33:44:55:66' }],
      linkLocal: [{ family: 4, address: '169.254.2.3', internal: false, mac: '11:22:33:44:55:77' }],
    }),
  });
  assert.deepEqual(await preflight(), {
    status: 'local_details_available',
    interfaces: [
      { name: 'vpn', address: '10.0.0.4', netmask: '255.255.255.0', macAddress: '11:22:33:44:55:66' },
      { name: 'WiFi', address: '192.168.1.24', netmask: '255.255.255.0', macAddress: 'AA:BB:CC:DD:EE:FF' },
    ],
    gatewayPort: 45678,
    gatewayBinding: 'loopback_only',
    directRouteStatus: 'not_ready',
    directRouteReason: 'https_proxy_and_router_setup_required',
    outboundRequestMade: false,
  });
});

test('local network preflight fails closed for bad ports and unavailable interfaces', async () => {
  assert.throws(() => createLocalNetworkPreflight({ gatewayPort: 443 }), /port/i);
  const unavailable = createLocalNetworkPreflight({ gatewayPort: 45678, networkInterfaces: () => { throw new Error('offline'); } });
  assert.deepEqual(await unavailable(), {
    status: 'unavailable', interfaces: [], gatewayPort: 45678, gatewayBinding: 'loopback_only',
    directRouteStatus: 'not_ready', directRouteReason: 'https_proxy_and_router_setup_required', outboundRequestMade: false,
  });
});
