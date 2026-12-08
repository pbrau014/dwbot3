import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createOcrOrchestrator } from '../src/application/ocr-orchestrator.js';
import { createReaderInput } from '../src/domain/reader-contract.js';

test('keeps reader order and concurrency as explicit development-time selections', async () => {
  let inputIds = [];
  let receivedIds = [];
  const orchestration = createOcrOrchestrator({
    readerRunService: {
      async runReader(args) {
        receivedIds.push(args.inputArtifactId);
        return { readerName: args.readerName, inputArtifactId: args.inputArtifactId };
      },
    },
    settings: {},
    dataDirectory: 'C:/local-data',
    engineLoader: async () => ({ createWorker: async () => ({ recognize: async () => ({ data: { text: 'x' } }), terminate: async () => {} }) }),
  });

  await assert.rejects(() => orchestration.runSubmission({
    submissionId: 's1', originalArtifactId: 'original1', readerIds: ['tesseract-native'],
  }), /explicitly/i);
  await assert.rejects(() => orchestration.runSubmission({
    submissionId: 's1', originalArtifactId: 'original1',
    readerIds: ['tesseract-native', 'openocr'],
  }), /explicitly/i);

  const results = await orchestration.runSubmission({
    submissionId: 's1', originalArtifactId: 'original1',
    readerIds: ['tesseract-native', 'openocr'], dispatchMode: 'ordered',
  });
  assert.deepEqual(results.map((result) => result.readerName), ['tesseract-native', 'openocr']);
  assert.deepEqual(receivedIds, ['original1', 'original1']);
  inputIds = results.map((result) => result.inputArtifactId);
  assert.deepEqual(inputIds, ['original1', 'original1']);
});

test('supports both explicitly ordered and concurrent dispatch without choosing a default', async () => {
  const readerIds = ['tesseract-native', 'openocr'];
  let orderedActive = 0;
  let orderedMaximum = 0;
  const orderedStarts = [];
  const ordered = createOcrOrchestrator({
    readerRunService: {
      async runReader({ readerName }) {
        orderedStarts.push(readerName);
        orderedActive += 1;
        orderedMaximum = Math.max(orderedMaximum, orderedActive);
        await new Promise((resolve) => setTimeout(resolve, 5));
        orderedActive -= 1;
        return { runId: readerName, status: 'succeeded' };
      },
    },
    settings: {},
  });
  await ordered.runSubmission({
    submissionId: 'synthetic-ordered', originalArtifactId: 'synthetic-original', readerIds,
    dispatchMode: 'ordered',
  });
  assert.deepEqual(orderedStarts, readerIds);
  assert.equal(orderedMaximum, 1);

  const concurrentStarts = [];
  let concurrentActive = 0;
  let concurrentMaximum = 0;
  let releaseConcurrent;
  const concurrentGate = new Promise((resolve) => { releaseConcurrent = resolve; });
  const concurrent = createOcrOrchestrator({
    readerRunService: {
      async runReader({ readerName }) {
        concurrentStarts.push(readerName);
        concurrentActive += 1;
        concurrentMaximum = Math.max(concurrentMaximum, concurrentActive);
        await concurrentGate;
        concurrentActive -= 1;
        return { runId: readerName, status: 'succeeded' };
      },
    },
    settings: {},
  });
  const concurrentRun = concurrent.runSubmission({
    submissionId: 'synthetic-concurrent', originalArtifactId: 'synthetic-original', readerIds,
    dispatchMode: 'concurrent',
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const startedBeforeRelease = [...concurrentStarts];
  const maximumBeforeRelease = concurrentMaximum;
  releaseConcurrent();
  await concurrentRun;
  assert.deepEqual(startedBeforeRelease, readerIds);
  assert.equal(maximumBeforeRelease, 2);
});

test('exposes all named readers separately and keeps online OCR default enabled', () => {
  const orchestration = createOcrOrchestrator({
    readerRunService: { runReader: async () => ({}) },
    settings: {},
    dataDirectory: 'C:/local-data',
    engineLoader: async () => ({ createWorker: async () => ({ recognize: async () => ({ data: { text: '' } }), terminate: async () => {} }) }),
  });
  const states = orchestration.readiness();
  for (const id of ['ocr-space', 'azure-document-intelligence', 'tesseract-js', 'tesseract-native', 'paddleocr', 'openocr']) {
    assert.equal(states.some((item) => item.id === id), true);
  }
  assert.equal(orchestration.onlineProvidersEnabledByDefault, true);
  assert.equal(states.find((item) => item.id === 'ocr-space').enabled, true);
});

test('runs candidate extraction after a persisted reader result without choosing reconciled values', async () => {
  const processed = [];
  const orchestration = createOcrOrchestrator({
    readerRunService: {
      async runReader() { return { runId: 'synthetic-run', status: 'succeeded', result: { rawText: 'Player: Synthetic' } }; },
    },
    fieldCandidateService: {
      async processReaderRun(runId) {
        processed.push(runId);
        return { fields: { player: { state: 'review_required' } }, candidates: [] };
      },
    },
    settings: {},
  });
  const [outcome] = await orchestration.runSubmission({
    submissionId: 'synthetic-submission', originalArtifactId: 'synthetic-original',
    readerIds: ['tesseract-native'], dispatchMode: 'ordered',
  });
  assert.deepEqual(processed, ['synthetic-run']);
  assert.equal(outcome.fieldCandidateReview.fields.player.state, 'review_required');
});

test('ignores caller-supplied provider authorization and refuses OCR when the event service is absent', async () => {
  let providerCalls = 0;
  const bytes = Buffer.from('synthetic canonical image');
  const input = createReaderInput({
    artifactId: 'original', sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes, mediaType: 'image/png', width: 1280, height: 720,
  });
  const orchestration = createOcrOrchestrator({
    readerRunService: { runReader: async ({ execute }) => execute(input) },
    credentialStore: { hasCredential: () => true, getCredential: () => 'synthetic-key' },
    budgetLedger: {
      reserve: async () => ({ reserved: true, reservationId: 'reservation' }),
      recordOutcome: async () => {},
      markUncertain: async () => {},
    },
    settings: { consentNoticeVersion: 'notice-v1', providerSettings: { 'ocr-space': { engine: '2', inputMode: 'base64' } } },
    fetchImpl: async () => { providerCalls += 1; throw new Error('must not be reached'); },
  });
  await assert.rejects(() => orchestration.runSubmission({
    submissionId: 'synthetic-submission', originalArtifactId: 'original',
    readerIds: ['ocr-space'], dispatchMode: 'ordered',
    providerAuthorizations: { 'ocr-space': { liveRequestAuthorized: true, consentNoticeVersion: 'notice-v1', remainingBudget: 1 } },
  }), /authorization|consent/i);
  assert.equal(providerCalls, 0);
});

test('uses internal event authorization and synthetic budget accounting before fake provider transport', async () => {
  const events = [];
  let receivedProviderEndpoint = null;
  const bytes = Buffer.from('synthetic canonical image');
  const input = createReaderInput({
    artifactId: 'original', sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes, mediaType: 'image/png', width: 1280, height: 720,
  });
  const orchestration = createOcrOrchestrator({
    readerRunService: { runReader: async ({ execute, providerEndpoint }) => {
      receivedProviderEndpoint = providerEndpoint;
      return execute(input);
    } },
    credentialStore: { hasCredential: () => true, getCredential: () => 'synthetic-key' },
    providerAuthorizationService: {
      async authorizeProviderRequest({ providerId, submissionId, inputSha256 }) {
        return {
          authorizedBy: 'event-submission-service', liveRequestAuthorized: true,
          eventId: 'synthetic-event', submissionId, requestKey: 'synthetic-request',
          consentNoticeVersion: 'notice-v1', consentRecordedAt: '2026-11-08T12:00:00.000Z',
          providerId, inputSha256,
        };
      },
    },
    budgetLedger: {
      async reserve(request) { events.push({ type: 'reserve', request }); return { reserved: true, reservationId: 'reservation' }; },
      async recordOutcome(outcome) { events.push({ type: 'outcome', outcome }); },
      async markUncertain(outcome) { events.push({ type: 'uncertain', outcome }); },
    },
    settings: { consentNoticeVersion: 'notice-v1', providerSettings: { 'ocr-space': { engine: '2', inputMode: 'base64' } } },
    fetchImpl: async (_url, init) => {
      events.push({ type: 'transport', input: Buffer.from(await init.body.get('base64Image').split(',')[1], 'base64') });
      return new Response(JSON.stringify({ IsErroredOnProcessing: false, ParsedResults: [{ ParsedText: 'Synthetic OCR' }] }), { status: 200 });
    },
  });
  const [result] = await orchestration.runSubmission({
    submissionId: 'synthetic-submission', originalArtifactId: 'original',
    readerIds: ['ocr-space'], dispatchMode: 'ordered',
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(receivedProviderEndpoint, 'https://api.ocr.space/parse/image');
  assert.deepEqual(events.map((event) => event.type), ['reserve', 'transport', 'outcome']);
  assert.deepEqual(events[1].input, bytes);
});
