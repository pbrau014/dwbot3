import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDirectPortForwardGuidance, normalizePublicHostname } from '../src/application/direct-port-forward-guidance.js';

test('direct forwarding guidance creates a bounded Caddy reverse proxy for the loopback viewer only', () => {
  const guidance = buildDirectPortForwardGuidance({ hostname: 'Scores.Example.org.', lanPort: 45678 });
  assert.equal(guidance.status, 'operator_setup_required');
  assert.equal(guidance.hostname, 'scores.example.org');
  assert.equal(guidance.caddyfile, 'scores.example.org {\n    reverse_proxy 127.0.0.1:45678\n}\n');
  assert.equal(guidance.listener.scheme, 'https');
  assert.deepEqual(guidance.listener.publicPorts, [80, 443]);
  assert.equal(guidance.outboundRequestMade, false);
  assert.equal(guidance.routeReadiness, 'pending_until_owner_and_external_participant_checks_pass');
  assert.ok(guidance.requiredManualSteps.some((step) => /100\.64\.0\.0\/10/.test(step)));
  assert.ok(guidance.requiredManualSteps.some((step) => /Do not forward the DWBOT gateway port directly/.test(step)));
});

test('direct forwarding guidance rejects unsafe hostnames and ports', () => {
  for (const hostname of ['http://example.org', 'localhost', 'router.local', 'user@host.example', '127.0.0.1', '*.example.org', 'bad..example.org']) {
    assert.equal(normalizePublicHostname(hostname), null, hostname);
    assert.equal(buildDirectPortForwardGuidance({ hostname, lanPort: 45678 }).status, 'invalid_hostname_or_port');
  }
  assert.equal(buildDirectPortForwardGuidance({ hostname: 'example.org', lanPort: 443 }).status, 'invalid_hostname_or_port');
});
