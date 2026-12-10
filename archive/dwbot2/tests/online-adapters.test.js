import test from 'node:test';
import assert from 'node:assert/strict';
import { createReaderInput } from '../src/domain/reader-contract.js';
import { createOcrSpaceAdapter } from '../src/ocr/adapters/ocr-space.js';
import { createAzureDocumentIntelligenceAdapter } from '../src/ocr/adapters/azure-document-intelligence.js';
import { createHash } from 'node:crypto';

function inputImage() {
  const bytes = Buffer.from('synthetic canonical image bytes');
  return createReaderInput({
    artifactId: 'artifact-original-1',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes,
    mediaType: 'image/png',
    width: 1280,
    height: 720,
    filename: 'synthetic.png',
  });
}

test('OCR.Space multipart adapter sends the canonical original and retains overlay and PDF link metadata', async () => {
  const input = inputImage();
  const calls = [];
  const pdfBytes = Buffer.from('%PDF-1.7\nsynthetic searchable pdf\n%%EOF');
  const providerPayload = {
    IsErroredOnProcessing: false,
    ProcessingTimeInMilliseconds: '3000',
    ParsedResults: [{
      ParsedText: 'Battle\nDamage 1000',
      TextOverlay: { Lines: [{ LineText: 'Damage 1000', Words: [{ WordText: 'Damage', Left: 10, Top: 20, Width: 30, Height: 8 }] }] },
      FileParseExitCode: 1,
    }],
    SearchablePDFURL: 'https://temporary.example.test/result.pdf?signature=synthetic',
  };
  const rawProviderResponse = '\n' + JSON.stringify(providerPayload, null, 2) + '\n';
  const adapter = createOcrSpaceAdapter({
    apiKey: 'synthetic-secret',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (init.method === 'GET') {
        return new Response(pdfBytes, { status: 200, headers: { 'content-type': 'application/pdf' } });
      }
      return new Response(rawProviderResponse, { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const result = await adapter.recognize(input, { settings: {
    engine: '2', inputMode: 'multipart', language: 'eng', overlay: true, table: true,
    searchablePdf: true, artifactDownloadHosts: ['temporary.example.test'],
  } });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.ocr.space/parse/image');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.apikey, 'synthetic-secret');
  const form = calls[0].init.body;
  assert.equal(form.get('OCREngine'), '2');
  assert.equal(form.get('language'), 'eng');
  assert.equal(form.get('isOverlayRequired'), 'true');
  assert.equal(form.get('isTable'), 'true');
  assert.equal(form.get('isCreateSearchablePdf'), 'true');
  assert.equal(form.get('isSearchablePdfHideTextLayer'), 'false');
  const sentFile = Buffer.from(await form.get('file').arrayBuffer());
  assert.deepEqual(sentFile, input.bytes);
  assert.equal(result.inputArtifactId, 'artifact-original-1');
  assert.equal(result.inputSha256, input.sha256);
  assert.equal(result.providerEndpoint, 'https://api.ocr.space/parse/image');
  assert.equal(result.providerRequestId, null);
  assert.equal(result.rawText, 'Battle\nDamage 1000');
  assert.equal(result.rawResponse, rawProviderResponse);
  assert.equal(result.rawResponseMediaType, 'application/json');
  assert.deepEqual(result.structuredOutput.parsedResults, providerPayload.ParsedResults);
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(result.confidence, []); // The documented OCR.Space response schema does not provide a confidence field.
  assert.deepEqual(result.usage, {
    provider: 'ocr-space',
    usageSource: 'provider_response_metadata',
    responsePageCount: 1,
    providerReportedProcessingTimeMs: 3000,
  });
  assert.equal(result.geometry[0].Lines[0].Words[0].Left, 10);
  assert.equal(result.returnedArtifacts[0].type, 'searchable_pdf');
  assert.equal(result.returnedArtifacts[0].downloadStatus, 'downloaded');
  assert.deepEqual(result.artifactPayloads[0].bytes, pdfBytes);
  assert.equal(JSON.stringify(result).includes('signature=synthetic'), true); // unchanged provider response remains attributable and private
  assert.equal(JSON.stringify(result).includes('synthetic-secret'), false);
});

test('OCR.Space preserves only explicit finite per-word confidence values without inferring missing values', async () => {
  const input = inputImage();
  const providerPayload = {
    IsErroredOnProcessing: false,
    ParsedResults: [{
      ParsedText: 'synthetic words',
      TextOverlay: { Lines: [{ Words: [
        { WordText: 'synthetic', Left: 1, Top: 2, Width: 3, Height: 4, Confidence: '91.5' },
        { WordText: 'words', Left: 5, Top: 2, Width: 3, Height: 4, Confidence: null },
        { WordText: 'unknown', Left: 9, Top: 2, Width: 3, Height: 4 },
      ] }] },
    }],
  };
  const adapter = createOcrSpaceAdapter({
    apiKey: 'synthetic-secret',
    fetchImpl: async () => new Response(JSON.stringify(providerPayload), { status: 200 }),
  });
  const result = await adapter.recognize(input, { settings: { engine: '2', inputMode: 'base64', overlay: true } });
  assert.deepEqual(result.confidence, [{ text: 'synthetic', confidence: 91.5 }]);
  assert.equal(result.geometry[0].Lines[0].Words[1].Confidence, null);
  assert.equal(result.structuredOutput.parsedResults[0].TextOverlay.Lines[0].Words[2].WordText, 'unknown');
});

test('OCR.Space leaves temporary PDF URLs unrequested unless the owner allowlists the exact host', async () => {
  const input = inputImage();
  let downloadCalls = 0;
  const adapter = createOcrSpaceAdapter({
    apiKey: 'synthetic-secret',
    fetchImpl: async (_url, init) => {
      if (init.method === 'GET') downloadCalls += 1;
      return new Response(JSON.stringify({
        IsErroredOnProcessing: false,
        ParsedResults: [{ ParsedText: 'synthetic text' }],
        SearchablePDFURL: 'https://temporary.example.test/result.pdf',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const result = await adapter.recognize(input, { settings: { engine: '2', inputMode: 'base64', searchablePdf: true } });
  assert.equal(downloadCalls, 0);
  assert.equal(result.returnedArtifacts[0].downloadStatus, 'host_not_allowlisted');
  assert.deepEqual(result.artifactPayloads, []);
});

test('OCR.Space adapter distinguishes a valid empty OCR response from a failed API response', async () => {
  const input = inputImage();
  const adapter = createOcrSpaceAdapter({
    apiKey: 'synthetic-secret',
    engine3Capability: 'CONFIRMED_AVAILABLE',
    fetchImpl: async () => new Response(JSON.stringify({ IsErroredOnProcessing: false, ParsedResults: [{ ParsedText: '' }] }), { status: 200 }),
  });
  const result = await adapter.recognize(input, { settings: { engine: '3', inputMode: 'base64' } });
  assert.equal(result.status, 'no_text');
  assert.equal(result.rawText, '');
  assert.equal(result.engine, '3');
});

test('OCR.Space Engine 3 fails closed until account/API capability is explicitly confirmed', async () => {
  const input = inputImage();
  let calls = 0;
  const adapter = createOcrSpaceAdapter({
    apiKey: 'synthetic-secret',
    fetchImpl: async () => { calls += 1; return new Response('{}', { status: 200 }); },
  });
  await assert.rejects(
    () => adapter.recognize(input, { settings: { engine: '3', inputMode: 'base64' } }),
    /Engine 3 requires explicit account\/API capability confirmation/i,
  );
  assert.equal(calls, 0);
});

test('OCR.Space Engine 3 configurable capability accepts an explicitly confirmed synthetic option', async () => {
  const input = inputImage();
  const adapter = createOcrSpaceAdapter({
    apiKey: 'synthetic-secret',
    engine3Capability: 'CONFIRMED_AVAILABLE',
    fetchImpl: async () => new Response(JSON.stringify({
      IsErroredOnProcessing: false,
      ParsedResults: [{ ParsedText: 'synthetic engine three result' }],
    }), { status: 200 }),
  });
  const result = await adapter.recognize(input, { settings: { engine: '3', inputMode: 'base64' } });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.engine, '3');
});

test('OCR.Space adapter bounds configurable request timeouts', () => {
  assert.throws(() => createOcrSpaceAdapter({ timeoutMs: 999 }), /between 1 and 120 seconds/i);
  assert.throws(() => createOcrSpaceAdapter({ timeoutMs: 120_001 }), /between 1 and 120 seconds/i);
  assert.doesNotThrow(() => createOcrSpaceAdapter({ timeoutMs: 30_000 }));
});

test('online adapters classify malformed successful response bodies as unusable', async () => {
  const input = inputImage();
  const ocrSpace = createOcrSpaceAdapter({
    apiKey: 'synthetic-secret',
    fetchImpl: async () => new Response('{not-json', { status: 200 }),
  });
  const ocrResult = await ocrSpace.recognize(input, { settings: { engine: '2', inputMode: 'base64' } });
  assert.equal(ocrResult.status, 'unusable_response');
  assert.equal(ocrResult.error.code, 'provider_invalid_json');
  assert.equal(ocrResult.rawResponse, '{not-json');
  const ocrShapeResult = await createOcrSpaceAdapter({
    apiKey: 'synthetic-secret',
    fetchImpl: async () => new Response('{}', { status: 200 }),
  }).recognize(input, { settings: { engine: '2', inputMode: 'base64' } });
  assert.equal(ocrShapeResult.status, 'unusable_response');
  assert.equal(ocrShapeResult.error.code, 'provider_invalid_response');

  const azure = createAzureDocumentIntelligenceAdapter({
    endpoint: 'https://azure.example.test',
    apiKey: 'synthetic-azure-secret',
    fetchImpl: async () => new Response('{not-json', { status: 200 }),
  });
  const azureResult = await azure.recognize(input, { settings: { model: 'prebuilt-read', inputMode: 'base64' } });
  assert.equal(azureResult.status, 'unusable_response');
  assert.equal(azureResult.error.code, 'provider_invalid_json');
  assert.equal(azureResult.rawResponse, '{not-json');
  const azureShapeResult = await createAzureDocumentIntelligenceAdapter({
    endpoint: 'https://azure.example.test',
    apiKey: 'synthetic-azure-secret',
    fetchImpl: async () => new Response('{}', { status: 200 }),
  }).recognize(input, { settings: { model: 'prebuilt-read', inputMode: 'base64' } });
  assert.equal(azureShapeResult.status, 'unusable_response');
  assert.equal(azureShapeResult.error.code, 'provider_invalid_response');
});

test('OCR.Space URL input requires the caller to identify the same original artifact hash', async () => {
  const input = inputImage();
  const adapter = createOcrSpaceAdapter({
    apiKey: 'synthetic-secret',
    fetchImpl: async () => new Response(JSON.stringify({ IsErroredOnProcessing: false, ParsedResults: [{ ParsedText: 'ok' }] }), { status: 200 }),
  });
  await assert.rejects(() => adapter.recognize(input, {
    settings: { engine: '2', inputMode: 'url' },
  }), /matching source artifact hash/i);
});

test('OCR.Space encoded and URL modes are independently selectable and retain the canonical source identity', async () => {
  const input = inputImage();
  const requests = [];
  const adapter = createOcrSpaceAdapter({
    apiKey: 'synthetic-secret',
    fetchImpl: async (_url, init) => {
      requests.push(init);
      return new Response(JSON.stringify({ IsErroredOnProcessing: false, ParsedResults: [{ ParsedText: 'synthetic result' }] }), { status: 200 });
    },
  });

  const encoded = await adapter.recognize(input, { settings: { engine: '2', inputMode: 'base64' } });
  const encodedBody = requests[0].body;
  assert.equal(encodedBody.get('base64Image'), `data:image/png;base64,${input.bytes.toString('base64')}`);
  assert.equal(encodedBody.has('file'), false);
  assert.equal(encoded.inputArtifactId, input.artifactId);
  assert.equal(encoded.inputSha256, input.sha256);
  assert.equal(encoded.settings.inputMode, 'base64');

  const sourceUrl = 'https://source.example.test/synthetic-original.png';
  const urlResult = await adapter.recognize(input, { settings: {
    engine: '2', inputMode: 'url', sourceUrl, sourceArtifactSha256: input.sha256,
  } });
  const urlBody = requests[1].body;
  assert.equal(urlBody.get('url'), sourceUrl);
  assert.equal(urlBody.has('file'), false);
  assert.equal(urlBody.has('base64Image'), false);
  assert.equal(urlResult.inputArtifactId, input.artifactId);
  assert.equal(urlResult.inputSha256, input.sha256);
  assert.equal(urlResult.settings.inputMode, 'url');
  assert.equal(requests.length, 2);
});

test('Azure adapter posts the canonical original, polls its operation, and retains structured layout/confidence', async () => {
  const input = inputImage();
  const calls = [];
  const endpoint = 'https://azure.example.test';
  const providerPayload = {
    status: 'succeeded',
    analyzeResult: {
      content: 'Player One 1234',
      pages: [{ pageNumber: 1, width: 1280, height: 720, unit: 'pixel', words: [{ content: '1234', confidence: 0.99, polygon: [150, 20, 190, 20, 190, 44, 150, 44] }], lines: [{ content: 'Player One 1234', polygon: [10, 20, 200, 20, 200, 44, 10, 44] }] }],
    },
  };
  const rawProviderResponse = '\n' + JSON.stringify(providerPayload, null, 2) + '\n';
  const pollDelays = [];
  let pollCount = 0;
  const adapter = createAzureDocumentIntelligenceAdapter({
    endpoint,
    apiKey: 'synthetic-azure-secret',
    waitImpl: async (delayMs) => { pollDelays.push(delayMs); },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (init.method === 'POST') {
        return new Response(null, {
          status: 202,
          headers: {
            'operation-location': endpoint + '/documentintelligence/documentModels/prebuilt-read/analyzeResults/op1?api-version=2024-11-30',
            'retry-after': '1',
          },
        });
      }
      pollCount += 1;
      if (pollCount === 1) return new Response(JSON.stringify({ status: 'running' }), { status: 200, headers: { 'retry-after': '5' } });
      if (pollCount === 2) return new Response('throttled', { status: 429, headers: { 'retry-after': '3' } });
      return new Response(rawProviderResponse, { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const result = await adapter.recognize(input, { settings: { model: 'prebuilt-read', locale: 'en-US', timeoutMs: 20_000 } });
  assert.equal(calls.length, 4);
  assert.deepEqual(pollDelays, [2000, 5000, 3000]);
  assert.equal(calls[0].init.headers['Ocp-Apim-Subscription-Key'], 'synthetic-azure-secret');
  const submitted = JSON.parse(calls[0].init.body);
  assert.equal(Buffer.from(submitted.base64Source, 'base64').toString(), input.bytes.toString());
  assert.equal(String(calls[1].url).includes('/analyzeResults/op1'), true);
  assert.equal(result.inputArtifactId, input.artifactId);
  assert.equal(result.providerEndpoint, endpoint);
  assert.equal(result.providerRequestId, 'op1');
  assert.equal(result.usage.responsePageCount, 1);
  assert.equal(result.usage.usageSource, 'analyze_result_response');
  assert.equal(result.rawText, 'Player One 1234');
  assert.equal(result.rawResponse, rawProviderResponse);
  assert.equal(result.rawResponseMediaType, 'application/json');
  assert.deepEqual(result.structuredOutput, providerPayload.analyzeResult);
  assert.equal(result.geometry[0].lines[0].polygon[0], 10);
  assert.equal(result.confidence[0].words[0].confidence, 0.99);
  assert.equal(JSON.stringify(result).includes('synthetic-azure-secret'), false);
});

test('Azure preserves the returned operation ID when result polling fails', async () => {
  const input = inputImage();
  const endpoint = 'https://azure.example.test';
  let calls = 0;
  const pollDelays = [];
  const adapter = createAzureDocumentIntelligenceAdapter({
    endpoint,
    apiKey: 'synthetic-azure-secret',
    waitImpl: async (delayMs) => { pollDelays.push(delayMs); },
    fetchImpl: async (_url, init) => {
      calls += 1;
      if (init.method === 'POST') {
        return new Response(null, {
          status: 202,
          headers: { 'operation-location': endpoint + '/documentintelligence/documentModels/prebuilt-read/analyzeResults/op-failed?api-version=2024-11-30' },
        });
      }
      throw new Error('synthetic polling network failure');
    },
  });
  let failure;
  try {
    await adapter.recognize(input, { settings: { model: 'prebuilt-read', timeoutMs: 5000 } });
  } catch (error) { failure = error; }
  assert.equal(calls, 2);
  assert.deepEqual(pollDelays, [2000]);
  assert.equal(failure.code, 'provider_network_error');
  assert.equal(failure.providerRequestId, 'op-failed');
  assert.equal(failure.message.includes('synthetic polling network failure'), false);
});

test('Azure URL mode transmits only a declared same-hash HTTPS source and records selectable request options', async () => {
  const input = inputImage();
  let captured;
  const adapter = createAzureDocumentIntelligenceAdapter({
    endpoint: 'https://azure.example.test',
    apiKey: 'synthetic-azure-secret',
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({ status: 'succeeded', analyzeResult: { content: 'Synthetic URL result', pages: [] } }), { status: 200 });
    },
  });
  const result = await adapter.recognize(input, { settings: {
    model: 'prebuilt-read', inputMode: 'url',
    sourceUrl: 'https://images.example.test/immutable/sha256/source.png',
    sourceArtifactSha256: input.sha256,
    locale: 'en-US', pages: '1-2', stringIndexType: 'unicodeCodePoint',
    outputContentFormat: 'markdown', features: ['ocrHighResolution'], queryFields: ['Player'], outputs: ['pdf'],
  } });
  const submitted = JSON.parse(captured.init.body);
  assert.deepEqual(submitted, { urlSource: 'https://images.example.test/immutable/sha256/source.png' });
  const query = new URL(captured.url).searchParams;
  assert.equal(query.get('pages'), '1-2');
  assert.equal(query.get('features'), 'ocrHighResolution');
  assert.equal(query.get('queryFields'), 'Player');
  assert.equal(query.get('output'), 'pdf');
  assert.equal(result.settings.inputMode, 'url');
  assert.equal(result.inputSha256, input.sha256);
  await assert.rejects(() => adapter.recognize(input, { settings: {
    model: 'prebuilt-read', inputMode: 'url', sourceUrl: 'http://insecure.example.test/image.png',
    sourceArtifactSha256: input.sha256,
  } }), /matching source artifact hash/i);
});

test('Azure fetches requested searchable PDF from the verified result endpoint and returns a private binary artifact', async () => {
  const input = inputImage();
  const calls = [];
  const endpoint = 'https://azure.example.test';
  const pdfBytes = Buffer.from('%PDF-1.7\nsynthetic azure searchable pdf\n%%EOF');
  const pollDelays = [];
  const adapter = createAzureDocumentIntelligenceAdapter({
    endpoint,
    apiKey: 'synthetic-azure-secret',
    waitImpl: async (delayMs) => { pollDelays.push(delayMs); },
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      if (init.method === 'POST') {
        return new Response(null, {
          status: 202,
          headers: { 'operation-location': endpoint + '/documentintelligence/documentModels/prebuilt-read/analyzeResults/3b31320d-8bab-4f88-b19c-2322a7f11034?api-version=2024-11-30' },
        });
      }
      if (String(url).endsWith('/pdf?api-version=2024-11-30')) {
        return new Response(pdfBytes, { status: 200, headers: { 'content-type': 'application/pdf' } });
      }
      return new Response(JSON.stringify({ status: 'succeeded', analyzeResult: { content: 'Azure text', pages: [] } }), { status: 200 });
    },
  });
  const result = await adapter.recognize(input, { settings: { model: 'prebuilt-read', outputs: ['pdf'], timeoutMs: 5000 } });
  assert.equal(calls.length, 3);
  assert.deepEqual(pollDelays, [2000]);
  assert.match(calls[2].url, /analyzeResults\/3b31320d-8bab-4f88-b19c-2322a7f11034\/pdf\?/);
  assert.equal(calls[2].init.headers['Ocp-Apim-Subscription-Key'], 'synthetic-azure-secret');
  assert.equal(result.returnedArtifacts[0].downloadStatus, 'downloaded');
  assert.deepEqual(result.artifactPayloads[0].bytes, pdfBytes);
  assert.equal(Object.keys(result).includes('artifactPayloads'), false);
  assert.equal(JSON.stringify(result).includes('synthetic-azure-secret'), false);
});

test('Azure preserves a requested searchable PDF even when OCR succeeds without recognized text', async () => {
  const input = inputImage();
  const endpoint = 'https://azure.example.test';
  const pdfBytes = Buffer.from('%PDF-1.7\nsynthetic page without text\n%%EOF');
  const pollDelays = [];
  const adapter = createAzureDocumentIntelligenceAdapter({
    endpoint,
    apiKey: 'synthetic-azure-secret',
    waitImpl: async (delayMs) => { pollDelays.push(delayMs); },
    fetchImpl: async (url, init) => {
      if (init.method === 'POST') {
        return new Response(null, {
          status: 202,
          headers: { 'operation-location': endpoint + '/documentintelligence/documentModels/prebuilt-read/analyzeResults/3b31320d-8bab-4f88-b19c-2322a7f11035?api-version=2024-11-30' },
        });
      }
      if (String(url).endsWith('/pdf?api-version=2024-11-30')) {
        return new Response(pdfBytes, { status: 200, headers: { 'content-type': 'application/pdf' } });
      }
      return new Response(JSON.stringify({ status: 'succeeded', analyzeResult: { content: '', pages: [] } }), { status: 200 });
    },
  });
  const result = await adapter.recognize(input, { settings: { model: 'prebuilt-read', outputs: ['pdf'], timeoutMs: 5000 } });
  assert.deepEqual(pollDelays, [2000]);
  assert.equal(result.status, 'no_text');
  assert.equal(result.returnedArtifacts[0].downloadStatus, 'downloaded');
  assert.deepEqual(result.artifactPayloads[0].bytes, pdfBytes);
});


