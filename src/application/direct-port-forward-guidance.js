import { isIP } from 'node:net';

const DOMAIN_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/i;

export function normalizePublicHostname(value) {
  if (typeof value !== 'string') return null;
  const hostname = value.trim().toLowerCase().replace(/\.$/, '');
  if (!hostname || hostname.length > 253 || isIP(hostname) || hostname.includes('..') || hostname.includes(':') || hostname.includes('/') ||
      hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) return null;
  const labels = hostname.split('.');
  if (labels.length < 2 || labels.some((label) => !DOMAIN_LABEL.test(label))) return null;
  return hostname;
}

export function buildDirectPortForwardGuidance({ hostname, lanPort } = {}) {
  const host = normalizePublicHostname(hostname);
  if (!host || !Number.isInteger(lanPort) || lanPort < 42_000 || lanPort > 61_999) {
    return Object.freeze({ status: 'invalid_hostname_or_port' });
  }
  const caddyfile = `${host} {\n    reverse_proxy 127.0.0.1:${lanPort}\n}\n`;
  const steps = [
    'Use a public DNS hostname that you control and point its A record at the router public IPv4 address. Add an AAAA record only when the owner computer has a working public IPv6 route; remove stale records.',
    'Install Caddy from its official Windows instructions. DWBOT does not install or start it. Save and review the displayed Caddyfile. When run, Caddy will contact a public certificate authority to request and renew a publicly trusted HTTPS certificate for this hostname; review the hostname disclosure and current CA terms before continuing.',
    'Allow inbound TCP ports 80 and 443 for the Caddy executable in Windows Defender Firewall on the active network profile. Keep the DWBOT admin port and the participant gateway port private; do not create firewall rules for those ports.',
    'In the router, reserve the selected adapter MAC address to its displayed private IPv4 address. Then forward TCP 80 and TCP 443 from the internet to that same computer on ports 80 and 443. Do not forward the DWBOT gateway port directly.',
    'Check the router WAN address against the public address shown by a separate browser. A private WAN address, 100.64.0.0/10 address, double NAT, or mismatch means direct forwarding may not work; ask the ISP/network owner or select a managed tunnel.',
    'Keep Caddy running, then enter this hostname in DWBOT and use the separate owner-side route check. Test again from an external participant network. The local check alone does not prove remote reachability.',
  ];
  return Object.freeze({
    status: 'operator_setup_required',
    hostname: host,
    caddyfile,
    listener: Object.freeze({ scheme: 'https', publicPorts: [80, 443], upstream: `http://127.0.0.1:${lanPort}` }),
    automaticHttps: true,
    requiredManualSteps: Object.freeze(steps),
    officialCaddyUrl: 'https://caddyserver.com/docs/install',
    officialReverseProxyUrl: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy',
    officialAutomaticHttpsUrl: 'https://caddyserver.com/docs/automatic-https',
    neverForwardPorts: Object.freeze(['DWBOT local admin port', String(lanPort)]),
    routeReadiness: 'pending_until_owner_and_external_participant_checks_pass',
    outboundRequestMade: false,
  });
}
