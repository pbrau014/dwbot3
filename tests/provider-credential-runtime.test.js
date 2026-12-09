import test from 'node:test';
import assert from 'node:assert/strict';
import { createProviderCredentialRuntime } from '../src/runtime/provider-credential-runtime.js';

test('loads only allowlisted provider credentials into a temporary in-memory runtime view', async () => {
  const reads = [];
  const runtime = await createProviderCredentialRuntime({
    store: { async get(name) {
      reads.push(name);
      return name === 'ocr-space-api-key' ? 'synthetic-ocr-key' : null;
    } },
  });
  assert.deepEqual(reads.sort(), ['azure-document-intelligence-key', 'cloudflare-tunnel-token', 'ocr-space-api-key']);
  assert.equal(runtime.status, 'partially_configured');
  assert.equal(runtime.credentialStore.hasCredential('ocr-space'), true);
  assert.equal(runtime.credentialStore.hasCredential('azure-document-intelligence'), false);
  assert.equal(runtime.credentialStore.hasCredential('cloudflare-tunnel'), false);
  assert.equal(runtime.credentialStore.hasCredential('unknown-provider'), false);
  assert.equal(JSON.stringify({ status: runtime.status }).includes('synthetic-ocr-key'), false);
  runtime.clear();
  assert.equal(runtime.credentialStore.hasCredential('ocr-space'), false);
});

test('keeps local runtime available when protected credential storage cannot be read', async () => {
  const runtime = await createProviderCredentialRuntime({
    store: { async get() { throw new Error('synthetic credential-store failure'); } },
  });
  assert.equal(runtime.status, 'unavailable');
  assert.equal(runtime.credentialStore.hasCredential('ocr-space'), false);
  assert.equal(runtime.credentialStore.hasCredential('azure-document-intelligence'), false);
  assert.equal(JSON.stringify({ status: runtime.status }).includes('synthetic credential-store failure'), false);
});

test('reports setup-required when no provider credentials are present', async () => {
  const runtime = await createProviderCredentialRuntime({ store: { async get() { return null; } } });
  assert.equal(runtime.status, 'first_run_setup_required');
});
