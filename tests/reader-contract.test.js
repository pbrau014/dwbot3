import test from 'node:test';
import assert from 'node:assert/strict';
import { createReaderInput, createReaderResult } from '../src/domain/reader-contract.js';

const originalBytes = Buffer.from('synthetic-original-image-bytes');
const originalHash = 'cbaaf9e294666e5406ad62ceac3a373c373073195d61921c75854fd55aeb824b';

test('binds reader input to exact canonical artifact bytes and verified SHA-256', () => {
  const input = createReaderInput({
    artifactId: 'artifact-original-1',
    sha256: originalHash,
    bytes: originalBytes,
    mediaType: 'image/png',
    width: 1280,
    height: 720,
    filename: 'match.png',
  });
  assert.equal(input.artifactId, 'artifact-original-1');
  assert.equal(input.sha256, originalHash);
  assert.deepEqual(input.bytes, originalBytes);
  assert.throws(() => createReaderInput({ ...input, sha256: '0'.repeat(64) }), /hash/i);
});

test('validates image metadata and isolates the exact input bytes from mutation', () => {
  const suppliedBytes = Buffer.from(originalBytes);
  const input = createReaderInput({
    artifactId: 'artifact-original-1',
    sha256: originalHash,
    bytes: suppliedBytes,
    mediaType: 'IMAGE/PNG',
    width: 1280,
    height: 720,
  });

  assert.equal(input.mediaType, 'image/png');
  assert.equal(input.width, 1280);
  assert.equal(input.height, 720);
  suppliedBytes[0] ^= 0xff;
  const returnedBytes = input.bytes;
  returnedBytes[0] ^= 0xff;
  assert.deepEqual(input.bytes, originalBytes);

  assert.throws(() => createReaderInput({
    artifactId: 'artifact-original-1', sha256: originalHash, bytes: originalBytes,
    mediaType: 'text/plain', width: 1280, height: 720,
  }), /media type/i);
  assert.throws(() => createReaderInput({
    artifactId: 'artifact-original-1', sha256: originalHash, bytes: originalBytes,
    mediaType: 'image/png', width: 0, height: 720,
  }), /dimensions/i);
  assert.throws(() => createReaderInput({
    artifactId: 'artifact-original-1', sha256: originalHash, bytes: originalBytes,
    mediaType: 'image/png', width: 1280, height: null,
  }), /dimensions/i);
});

test('keeps reader output attributable to the exact input and distinguishes no text from failure', () => {
  const input = createReaderInput({
    artifactId: 'artifact-original-1',
    sha256: originalHash,
    bytes: originalBytes,
    mediaType: 'image/png',
    width: 1280,
    height: 720,
  });
  const empty = createReaderResult({
    readerName: 'synthetic-reader',
    engine: 'fixture',
    version: '1',
    input,
    status: 'no_text',
    rawText: '',
    rawResponse: '{"text":""}',
  });
  assert.equal(empty.inputArtifactId, input.artifactId);
  assert.equal(empty.inputSha256, input.sha256);
  assert.equal(empty.status, 'no_text');
  assert.throws(() => createReaderResult({ readerName: 'x', input, status: 'failed', rawText: '' }), /error/i);
  assert.throws(() => createReaderResult({ readerName: 'x', input, status: 'succeeded', rawText: '' }), /no_text/i);
  for (const status of ['unavailable', 'failed', 'unusable_response']) {
    const result = createReaderResult({ readerName: 'x', input, status, rawText: '', error: { code: 'synthetic_' + status } });
    assert.equal(result.status, status);
    assert.equal(result.error.code, 'synthetic_' + status);
  }
});

test('preserves native text, geometry, settings, version, and returned artifact references', () => {
  const input = createReaderInput({
    artifactId: 'artifact-original-1',
    sha256: originalHash,
    bytes: originalBytes,
    mediaType: 'image/png',
    width: 1280,
    height: 720,
  });
  const result = createReaderResult({
    readerName: 'fixture',
    engine: 'engine-a',
    version: '1.2',
    input,
    startedAt: '2026-11-08T12:00:00.000Z',
    finishedAt: '2026-11-08T12:00:00.042Z',
    durationMs: 42,
    status: 'succeeded',
    rawText: 'Damage 84,123',
    rawResponse: '{"unchanged":true}',
    structuredOutput: { lines: ['Damage 84,123'] },
    geometry: [{ x: 1, y: 2, width: 3, height: 4 }],
    confidence: [{ text: '84,123', confidence: 0.98 }],
    settings: { language: 'eng' },
    returnedArtifacts: [{ artifactId: 'pdf-1', kind: 'searchable_pdf' }],
  });
  assert.equal(result.rawText, 'Damage 84,123');
  assert.equal(result.rawResponse, '{"unchanged":true}');
  assert.equal(result.inputArtifactId, 'artifact-original-1');
  assert.equal(result.inputSha256, originalHash);
  assert.equal(result.inputMediaType, 'image/png');
  assert.equal(result.inputWidth, 1280);
  assert.equal(result.inputHeight, 720);
  assert.equal(result.engine, 'engine-a');
  assert.equal(result.version, '1.2');
  assert.equal(result.startedAt, '2026-11-08T12:00:00.000Z');
  assert.equal(result.finishedAt, '2026-11-08T12:00:00.042Z');
  assert.equal(result.durationMs, 42);
  assert.deepEqual(result.structuredOutput, { lines: ['Damage 84,123'] });
  assert.deepEqual(result.geometry[0], { x: 1, y: 2, width: 3, height: 4 });
  assert.deepEqual(result.confidence[0], { text: '84,123', confidence: 0.98 });
  assert.equal(result.returnedArtifacts[0].artifactId, 'pdf-1');
});

test('validates provider endpoint and provider-returned request ID metadata', () => {
  const input = createReaderInput({
    artifactId: 'artifact-original-1', sha256: originalHash, bytes: originalBytes,
    mediaType: 'image/png', width: 1280, height: 720,
  });
  const result = createReaderResult({
    readerName: 'provider-fixture', input, status: 'succeeded', rawText: 'synthetic',
    providerEndpoint: 'https://provider.example.test/v1/read',
    providerRequestId: 'operation-123',
  });
  assert.equal(result.providerEndpoint, 'https://provider.example.test/v1/read');
  assert.equal(result.providerRequestId, 'operation-123');
  assert.throws(() => createReaderResult({
    readerName: 'provider-fixture', input, status: 'succeeded', rawText: 'synthetic',
    providerEndpoint: 'https://user:password@provider.example.test/read?token=secret',
  }), /endpoint/i);
  assert.throws(() => createReaderResult({
    readerName: 'provider-fixture', input, status: 'succeeded', rawText: 'synthetic',
    providerRequestId: 'operation\nsecret',
  }), /request ID/i);
});

