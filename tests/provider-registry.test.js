import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createProviderRegistry, DEFAULT_PROVIDER_DEFINITIONS } from '../src/ocr/provider-registry.js';
import { createDefaultProviderRegistry } from '../src/ocr/default-provider-registry.js';
import { createReaderInput } from '../src/domain/reader-contract.js';

const bytes = Buffer.from('synthetic-original-image-bytes');
const input = createReaderInput({
  artifactId: 'original-1',
  sha256: createHash('sha256').update(bytes).digest('hex'),
  bytes,
  mediaType: 'image/png',
  width: 1280,
  height: 720,
});

const authorization = Object.freeze({
  authorizedBy: 'event-submission-service',
  liveRequestAuthorized: true,
  eventId: 'synthetic-event',
  submissionId: 'synthetic-submission',
  requestKey: 'synthetic-request-1',
  consentNoticeVersion: 'notice-v1',
  consentRecordedAt: '2026-11-08T12:00:00.000Z',
});

function makeLedger(events = []) {
  return {
    async reserve(request) {
      events.push({ type: 'reserve', request });
      return { reserved: true, reservationId: 'synthetic-reservation-1' };
    },
    async recordOutcome(outcome) {
      events.push({ type: 'outcome', outcome });
    },
    async markUncertain(outcome) {
      events.push({ type: 'uncertain', outcome });
    },
  };
}

function makeRegistry({ adapter, ledger, hasCredential = true, logEvent = () => {} } = {}) {
  return createProviderRegistry({
    adapters: [{ id: 'ocr-space', recognize: adapter || (async () => ({ status: 'no_text', usage: null })) }],
    credentialStore: { hasCredential: () => hasCredential, getCredential: () => 'synthetic-key' },
    budgetLedger: ledger,
    logEvent,
    settings: { consentNoticeVersion: 'notice-v1' },
  });
}

test('keeps online OCR enabled by default and exposes the required primary and independent provider choices', () => {
  const registry = createProviderRegistry();
  assert.equal(registry.onlineEnabledByDefault, true);
  assert.equal(DEFAULT_PROVIDER_DEFINITIONS.find((item) => item.primary).id, 'ocr-space');
  assert.ok(DEFAULT_PROVIDER_DEFINITIONS.some((item) => item.independent));
  assert.deepEqual(DEFAULT_PROVIDER_DEFINITIONS.find((item) => item.id === 'ocr-space').engines, ['1', '2', '3']);
  assert.equal(registry.readiness().length, 2);
  assert.equal(registry.readiness().every((item) => item.enabledByDefault), true);
  assert.equal(registry.readiness().every((item) => item.credentialConfigured === false), true);
  assert.equal(registry.readiness().every((item) => item.budgetControlConfigured === false), true);
});

test('dispatches Azure as the independent provider through the shared online registry contract', async () => {
  const events = [];
  const calls = [];
  const endpoint = 'https://azure.example.test';
  const registry = createDefaultProviderRegistry({
    settings: {
      onlineProvidersEnabled: true,
      consentNoticeVersion: 'notice-v1',
      providerSettings: {
        'azure-document-intelligence': {
          endpoint,
          apiVersion: '2024-11-30',
          model: 'prebuilt-read',
          inputMode: 'base64',
          timeoutMs: 10_000,
        },
      },
    },
    credentialStore: {
      hasCredential: (providerId) => providerId === 'azure-document-intelligence',
      getCredential: () => 'synthetic-azure-key',
    },
    budgetLedger: makeLedger(events),
    waitImpl: async () => {},
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      if (init.method === 'POST') {
        return new Response(null, {
          status: 202,
          headers: { 'operation-location': endpoint + '/documentintelligence/documentModels/prebuilt-read/analyzeResults/operation-1?api-version=2024-11-30' },
        });
      }
      return new Response(JSON.stringify({
        status: 'succeeded',
        analyzeResult: { content: 'Synthetic Azure result', pages: [{ pageNumber: 1, words: [{ content: 'result', confidence: 0.96, polygon: [1, 2, 3, 2, 3, 4] }] }] },
      }), { status: 200 });
    },
  });

  const readiness = registry.readiness().find((item) => item.id === 'azure-document-intelligence');
  assert.equal(readiness.independent, true);
  assert.equal(readiness.enabled, true);
  assert.equal(readiness.adapterRegistered, true);
  const result = await registry.recognize('azure-document-intelligence', input, { authorization });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.readerName, 'azure-document-intelligence');
  assert.equal(result.providerRequestId, 'operation-1');
  assert.equal(result.rawText, 'Synthetic Azure result');
  assert.equal(result.confidence[0].words[0].confidence, 0.96);
  assert.equal(calls.length, 2);
  assert.deepEqual(events.map((event) => event.type), ['reserve', 'outcome']);
});

test('denies provider access unless authorization, consent, credential, and durable budget controls all exist', async () => {
  let calls = 0;
  const registry = makeRegistry({ adapter: async () => { calls += 1; return { status: 'no_text' }; } });
  await assert.rejects(() => registry.recognize('ocr-space', input, { authorization }), /budget ledger/i);
  assert.equal(calls, 0);
});

test('does not invoke an online adapter without event-service authorization and matching consent', async () => {
  let calls = 0;
  const registry = makeRegistry({
    adapter: async () => { calls += 1; return { status: 'no_text' }; },
    ledger: makeLedger(),
  });
  await assert.rejects(() => registry.recognize('ocr-space', input, { authorization: {} }), /consent/i);
  assert.equal(calls, 0);
});

test('blocks OCR.Space Engine 3 before reserving budget until the configured capability is confirmed', async () => {
  const events = [];
  let calls = 0;
  const registry = createProviderRegistry({
    adapters: [{ id: 'ocr-space', async recognize() { calls += 1; return { status: 'no_text' }; } }],
    credentialStore: { hasCredential: () => true, getCredential: () => 'synthetic-key' },
    budgetLedger: makeLedger(events),
    settings: {
      consentNoticeVersion: 'notice-v1',
      providerSettings: { 'ocr-space': { engine: '3', inputMode: 'base64', engine3Capability: 'UNCONFIRMED_BY_ACCOUNT' } },
    },
  });
  await assert.rejects(() => registry.recognize('ocr-space', input, { authorization }), /Engine 3 requires explicit account\/API capability confirmation/i);
  assert.deepEqual(events, []);
  assert.equal(calls, 0);
});

test('rejects an input whose bytes do not match the canonical hash before reserving or calling a provider', async () => {
  const events = [];
  let calls = 0;
  const registry = makeRegistry({
    adapter: async () => { calls += 1; return { status: 'no_text' }; },
    ledger: makeLedger(events),
  });
  await assert.rejects(() => registry.recognize('ocr-space', { ...input, sha256: '0'.repeat(64) }, { authorization }), /hash/i);
  assert.deepEqual(events, []);
  assert.equal(calls, 0);
});

test('reserves budget before the synthetic adapter and records its outcome', async () => {
  const events = [];
  let received;
  const registry = makeRegistry({
    adapter: async (readerInput) => {
      received = readerInput;
      events.push({ type: 'adapter' });
      return { status: 'no_text', usage: { provider: 'ocr-space' } };
    },
    ledger: makeLedger(events),
  });
  const result = await registry.recognize('ocr-space', input, { authorization });
  assert.equal(result.status, 'no_text');
  assert.equal(received.artifactId, input.artifactId);
  assert.equal(received.sha256, input.sha256);
  assert.deepEqual(events.map((event) => event.type), ['reserve', 'adapter', 'outcome']);
  assert.equal(events[0].request.inputSha256, input.sha256);
});

test('marks charge outcome uncertain and withholds provider details after a synthetic adapter error', async () => {
  const events = [];
  const registry = makeRegistry({
    adapter: async () => { throw Object.assign(new Error('secret response detail'), { code: 'provider_timeout' }); },
    ledger: makeLedger(events),
  });
  await assert.rejects(
    () => registry.recognize('ocr-space', input, { authorization }),
    (error) => error.code === 'provider_timeout' && !error.message.includes('secret response detail'),
  );
  assert.deepEqual(events.map((event) => event.type), ['reserve', 'uncertain']);
});

test('reports setup-required instead of revealing secrets when credentials are absent', async () => {
  const events = [];
  const registry = makeRegistry({ ledger: makeLedger(events), hasCredential: false });
  await assert.rejects(() => registry.recognize('ocr-space', input, { authorization }), /credential/i);
  assert.deepEqual(events, []);
  assert.equal(registry.readiness().find((item) => item.id === 'ocr-space').credentialConfigured, false);
});

test('logs bounded provider outcomes without raw response, image, credential, endpoint, or participant data', async () => {
  const log = [];
  const registry = makeRegistry({
    adapter: async () => ({
      status: 'no_text',
      rawText: 'private OCR text sentinel',
      rawResponse: { apiKey: 'synthetic-secret', imageBytes: bytes.toString('base64'), raw: 'private response' },
      usage: { provider: 'ocr-space', providerReportedProcessingTimeMs: 42 },
    }),
    ledger: makeLedger(),
    logEvent: (record) => log.push(record),
  });

  await registry.recognize('ocr-space', input, { authorization });

  assert.deepEqual(log.map((record) => [record.event, record.status]), [
    ['provider_request_started', 'started'],
    ['provider_request_finished', 'no_text'],
  ]);
  const serialized = JSON.stringify(log);
  for (const privateValue of ['synthetic-secret', 'private OCR text sentinel', 'private response', bytes.toString('base64'),
    input.sha256, authorization.submissionId, authorization.eventId, 'https://']) {
    assert.equal(serialized.includes(privateValue), false);
  }
  assert.ok(log.every((record) => Number.isSafeInteger(Date.parse(record.timestamp))));
  assert.ok(log.every((record) => Object.keys(record).every((key) => ['timestamp', 'event', 'provider', 'status', 'errorCode', 'durationMs'].includes(key))));
});

test('maps arbitrary adapter error text to a fixed safe code in provider operational logs', async () => {
  const log = [];
  const registry = makeRegistry({
    adapter: async () => { throw Object.assign(new Error('api key and raw image leaked here'), { code: 'api_key_value_must_not_escape' }); },
    ledger: makeLedger(),
    logEvent: (record) => log.push(record),
  });
  await assert.rejects(() => registry.recognize('ocr-space', input, { authorization }), /sensitive error details were withheld/i);
  assert.equal(log.at(-1).errorCode, 'provider_request_failed');
  assert.equal(JSON.stringify(log).includes('api_key_value_must_not_escape'), false);
  assert.equal(JSON.stringify(log).includes('api key and raw image'), false);
});

test('logging sink failures never change provider execution or budget accounting', async () => {
  const events = [];
  const registry = makeRegistry({
    adapter: async () => ({ status: 'succeeded' }),
    ledger: makeLedger(events),
    logEvent: () => { throw new Error('synthetic log sink failure'); },
  });
  const result = await registry.recognize('ocr-space', input, { authorization });
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(events.map((event) => event.type), ['reserve', 'outcome']);
});
