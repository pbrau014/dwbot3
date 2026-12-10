import os from 'node:os';

function ipv4Parts(value) {
  if (typeof value !== 'string') return null;
  const parts = value.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return null;
  return parts.map(Number);
}

function isPrivateLanAddress(address) {
  const parts = ipv4Parts(address);
  if (!parts) return false;
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function isIpv4(family) {
  return family === 4 || String(family).toLowerCase() === 'ipv4';
}

export function createLocalNetworkPreflight({
  networkInterfaces = os.networkInterfaces,
  gatewayPort,
} = {}) {
  if (typeof networkInterfaces !== 'function' || !Number.isInteger(gatewayPort) || gatewayPort < 42_000 || gatewayPort > 61_999) {
    throw new Error('Local network preflight requires a supported gateway port and interface reader.');
  }

  return async () => {
    let interfaces;
    try { interfaces = networkInterfaces(); }
    catch { interfaces = null; }

    const candidates = [];
    if (interfaces && typeof interfaces === 'object') {
      for (const [name, addresses] of Object.entries(interfaces)) {
        if (!Array.isArray(addresses)) continue;
        for (const item of addresses) {
          if (!item || item.internal === true || !isIpv4(item.family) || !isPrivateLanAddress(item.address)) continue;
          const macAddress = typeof item.mac === 'string' && /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(item.mac)
            ? item.mac.toUpperCase()
            : null;
          candidates.push({
            name: name.slice(0, 100),
            address: item.address,
            netmask: ipv4Parts(item.netmask) ? item.netmask : null,
            macAddress,
          });
        }
      }
    }
    candidates.sort((left, right) => left.name.localeCompare(right.name) || left.address.localeCompare(right.address));

    return Object.freeze({
      status: candidates.length ? 'local_details_available' : interfaces ? 'no_private_ipv4_found' : 'unavailable',
      interfaces: Object.freeze(candidates.map((item) => Object.freeze(item))),
      gatewayPort,
      gatewayBinding: 'loopback_only',
      directRouteStatus: 'not_ready',
      directRouteReason: 'https_proxy_and_router_setup_required',
      outboundRequestMade: false,
    });
  };
}
