import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { createSubmissionService } from '../src/application/submissions.js';
import { createReaderRunService } from '../src/application/reader-runs.js';
import { createImageTransformationService } from '../src/image/image-transformation-service.js';
import { createReaderResult } from '../src/domain/reader-contract.js';
import { syntheticPng } from './helpers/synthetic-images.js';
import { IMAGE_PROCESSING_HOLD } from '../src/config/runtime-feature-state.js';

const imageOcrTest = (name, fn) => test(name, { skip: IMAGE_PROCESSING_HOLD ? 'image/OCR intake is on long-term hold' : false }, fn);

async function withSetup(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reader-runs-'));
  const opened = openDatabase({ dataDir });
  const now = new Date().toISOString();
  opened.db.prepare(
    "INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, consent_notice_version, consented_at, deletion_state) VALUES ('p1', 'synthetic', 'Synthetic Pilot', ?, ?, 'notice-v1', ?, 'active')",
  ).run(now, now, now);
  opened.db.prepare(
    "INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('r1', 'pending', 'pending', ?, 'draft')",
  ).run('a'.repeat(64));
  opened.db.prepare(
    "INSERT INTO events (event_id, event_code, name, format, timezone, starts_at, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', ?, 'active', 'pending', 'r1', ?, ?)",
  ).run(now, now, now);
  opened.db.prepare(
    "INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)",
  ).run(now);
  try { await fn({ dataDir, opened }); }
  finally { opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

async function createSubmission(opened) {
  const service = createSubmissionService({ opened, consentNoticeVersion: 'notice-v1' });
  return service.submitScreenshot({
    eventId: 'e1', participantId: 'p1', idempotencyKey: 'reader-run-synthetic',
    consentNoticeVersion: 'notice-v1', filename: 'synthetic.png',
    declaredMediaType: 'image/png', bytes: syntheticPng(),
  });
}

imageOcrTest('persists each reader result and exact input lineage separately, retaining raw response artifacts', async () => {
  await withSetup(async ({ opened }) => {
    const submission = await createSubmission(opened);
    const service = createReaderRunService({ opened });
    let observedBytes;
    let requestAtStart;
    const execute = async (input) => {
      observedBytes = input.bytes;
      requestAtStart = opened.db.prepare('SELECT status, endpoint_url, input_sha256 FROM provider_requests').get();
      return createReaderResult({
        input, readerName: 'synthetic-reader', engine: 'engine-a', version: 'v1',
        status: 'succeeded', rawText: 'Battle\nDamage 1234',
        structuredOutput: { text: 'Battle\nDamage 1234' },
        geometry: [{ line: 1, left: 10, top: 20, width: 200, height: 30 }],
        confidence: [{ text: '1234', confidence: 0.98 }],
        rawResponse: { raw: 'provider-or-reader-payload' },
        providerEndpoint: 'https://ocr.example.test/v1/parse',
        providerRequestId: 'synthetic-provider-operation-17',
        settings: { language: 'eng' },
        usage: { pages: 1, credits: 2 },
      });
    };
    const first = await service.runReader({
      submissionId: submission.submissionId,
      inputArtifactId: submission.artifactId,
      readerName: 'synthetic-reader',
      engine: 'engine-a',
      version: 'v1',
      providerId: 'ocr-space',
      providerEndpoint: 'https://ocr.example.test/v1/parse?access_token=must-not-be-saved',
      settings: {
        engine: '2', language: 'eng', scale: true, apiKey: 'must-not-be-saved',
        imageOptions: { cropMode: 'none' }, readerOptions: { tableMode: false },
      },
      execute,
    });
    assert.deepEqual(observedBytes, syntheticPng());
    assert.equal(requestAtStart.status, 'running');
    assert.equal(requestAtStart.endpoint_url, 'https://ocr.example.test/v1/parse');
    assert.equal(requestAtStart.input_sha256, submission.sha256);
    assert.equal(first.status, 'succeeded');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM ocr_runs').get().count, 1);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM reader_results').get().count, 1);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM provider_requests').get().count, 1);
    const resultRow = opened.db.prepare('SELECT * FROM reader_results WHERE run_id = ?').get(first.runId);
    assert.equal(resultRow.result_status, 'succeeded');
    assert.equal(resultRow.raw_text, 'Battle\nDamage 1234');
    assert.equal(resultRow.geometry_artifact_id, null);
    const artifact = opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ?').get(first.responseArtifactId);
    const responseBytes = await fs.readFile(path.join(opened.artifactsPath, artifact.storage_key));
    assert.equal(artifact.parent_artifact_id, submission.artifactId);
    assert.equal(artifact.artifact_kind, 'provider_response');
    assert.match(artifact.sha256, /^[a-f0-9]{64}$/);
    assert.equal(responseBytes.toString(), JSON.stringify({ raw: 'provider-or-reader-payload' }));
    const savedSettings = opened.db.prepare('SELECT sanitized_settings_json FROM provider_requests').get().sanitized_settings_json;
    assert.equal(savedSettings.includes('must-not-be-saved'), false);
    const parsedSettings = JSON.parse(savedSettings);
    assert.equal(parsedSettings.schemaVersion, 1);
    assert.equal(parsedSettings.engine, '2');
    assert.equal(parsedSettings.language, 'eng');
    assert.deepEqual(parsedSettings.imageOptions, { cropMode: 'none', scale: true });
    assert.deepEqual(parsedSettings.readerOptions, { tableMode: false });
    assert.equal(opened.db.prepare('SELECT status FROM provider_requests').get().status, 'succeeded');
    const request = opened.db.prepare('SELECT * FROM provider_requests').get();
    assert.equal(first.requestId, request.request_id);
    assert.equal(first.providerRequestId, 'synthetic-provider-operation-17');
    assert.equal(request.provider_request_id, 'synthetic-provider-operation-17');
    assert.equal(request.endpoint_url, 'https://ocr.example.test/v1/parse');
    assert.equal(request.input_sha256, submission.sha256);
    assert.equal(request.response_sha256, artifact.sha256);
    assert.deepEqual(JSON.parse(request.usage_metadata_json), { pages: 1, credits: 2 });
    assert.equal(request.endpoint_url.includes('must-not-be-saved'), false);
  });
});

imageOcrTest('persists Azure layout, geometry, confidence, and raw response without flattening provider structure', async () => {
  await withSetup(async ({ opened }) => {
    const submission = await createSubmission(opened);
    const derived = await createImageTransformationService({ opened }).createDerivedArtifact({
      submissionId: submission.submissionId,
      parentArtifactId: submission.artifactId,
      operation: { type: 'resize', width: 640, height: 360, fit: 'fill', withoutEnlargement: false },
    });
    const service = createReaderRunService({ opened });
    const providerPayload = {
      analyzeResult: {
        content: 'Synthetic Pilot 1234',
        pages: [{
          pageNumber: 1,
          width: 1280,
          height: 720,
          unit: 'pixel',
          words: [{ content: '1234', confidence: 0.97, polygon: [1, 2, 3, 2, 3, 4, 1, 4] }],
          lines: [{ content: 'Synthetic Pilot 1234', polygon: [1, 2, 100, 2, 100, 8, 1, 8] }],
        }],
      },
    };
    const rawResponse = JSON.stringify(providerPayload);
    const run = await service.runReader({
      submissionId: submission.submissionId,
      inputArtifactId: derived.artifactId,
      readerName: 'azure-document-intelligence',
      engine: 'prebuilt-read',
      version: '2024-11-30',
      providerId: 'azure-document-intelligence',
      providerEndpoint: 'https://azure.example.test',
      settings: { model: 'prebuilt-read', apiVersion: '2024-11-30', inputMode: 'base64' },
      allowDerivativeInput: true,
      execute: async (input) => createReaderResult({
        input,
        readerName: 'azure-document-intelligence',
        engine: 'prebuilt-read',
        version: '2024-11-30',
        status: 'succeeded',
        rawText: providerPayload.analyzeResult.content,
        rawResponse,
        structuredOutput: providerPayload.analyzeResult,
        geometry: providerPayload.analyzeResult.pages,
        confidence: [{ pageNumber: 1, words: [{ text: '1234', confidence: 0.97 }] }],
        providerRequestId: 'synthetic-azure-operation-1',
        usage: { responsePageCount: 1 },
      }),
    });
    const result = opened.db.prepare('SELECT * FROM reader_results WHERE run_id = ?').get(run.runId);
    assert.equal(result.raw_text, 'Synthetic Pilot 1234');
    assert.deepEqual(JSON.parse(result.structured_output_json), providerPayload.analyzeResult);
    assert.deepEqual(JSON.parse(result.geometry_json), providerPayload.analyzeResult.pages);
    assert.deepEqual(JSON.parse(result.confidence_metadata_json), {
      values: [{ pageNumber: 1, words: [{ text: '1234', confidence: 0.97 }] }],
    });
    const responseArtifact = opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ?').get(run.responseArtifactId);
    assert.equal((await fs.readFile(path.join(opened.artifactsPath, responseArtifact.storage_key))).toString('utf8'), rawResponse);
    const providerRequest = opened.db.prepare('SELECT provider, engine, provider_request_id FROM provider_requests WHERE request_id = ?').get(run.requestId);
    assert.deepEqual({ ...providerRequest }, {
      provider: 'azure-document-intelligence',
      engine: 'prebuilt-read',
      provider_request_id: 'synthetic-azure-operation-1',
    });
    const lineage = opened.db.prepare(
      'SELECT input_sha256, original_sha256, upload_sha256 FROM provider_requests WHERE request_id = ?',
    ).get(run.requestId);
    assert.equal(run.result.inputArtifactId, derived.artifactId);
    assert.equal(lineage.input_sha256, derived.sha256);
    assert.equal(lineage.original_sha256, submission.sha256);
    assert.equal(lineage.upload_sha256, derived.sha256);
    assert.notEqual(lineage.input_sha256, lineage.original_sha256);
    const runSettings = opened.db.prepare('SELECT version, sanitized_settings_json FROM ocr_runs WHERE run_id = ?').get(run.runId);
    assert.equal(runSettings.version, '2024-11-30');
    assert.equal(JSON.parse(runSettings.sanitized_settings_json).readerOptions.inputMode, 'base64');
    const requestUsage = opened.db.prepare('SELECT usage_metadata_json FROM provider_requests WHERE request_id = ?').get(run.requestId);
    assert.deepEqual(JSON.parse(requestUsage.usage_metadata_json), { responsePageCount: 1 });
  });
});

imageOcrTest('records original and input hashes but no uploaded-byte hash for URL provider input', async () => {
  await withSetup(async ({ opened }) => {
    const submission = await createSubmission(opened);
    const service = createReaderRunService({ opened });
    const run = await service.runReader({
      submissionId: submission.submissionId,
      inputArtifactId: submission.artifactId,
      readerName: 'ocr-space',
      engine: '2',
      providerId: 'ocr-space',
      providerEndpoint: 'https://api.ocr.space/parse/image',
      settings: {
        engine: '2', inputMode: 'url',
        sourceUrl: 'https://source.example.test/synthetic-original.png',
        sourceArtifactSha256: submission.sha256,
      },
      execute: async (input) => createReaderResult({
        input, readerName: 'ocr-space', engine: '2', status: 'succeeded', rawText: 'Synthetic URL result',
      }),
    });
    const lineage = opened.db.prepare(
      'SELECT input_sha256, original_sha256, upload_sha256 FROM provider_requests WHERE request_id = ?',
    ).get(run.requestId);
    assert.equal(lineage.input_sha256, submission.sha256);
    assert.equal(lineage.original_sha256, submission.sha256);
    assert.equal(lineage.upload_sha256, null);
  });
});

imageOcrTest('stores string raw responses byte-for-byte beside parsed reader output', async () => {
  await withSetup(async ({ opened }) => {
    const submission = await createSubmission(opened);
    const service = createReaderRunService({ opened });
    const rawResponse = '\r\n  { "raw": [1, 2], "note": "spacing stays" }  \n';
    const structuredOutput = { raw: [1, 2], note: 'spacing stays' };
    const run = await service.runReader({
      submissionId: submission.submissionId,
      inputArtifactId: submission.artifactId,
      readerName: 'synthetic-reader',
      execute: async (input) => createReaderResult({
        input, readerName: 'synthetic-reader', status: 'succeeded', rawText: 'synthetic text',
        rawResponse, rawResponseMediaType: 'application/json', structuredOutput,
      }),
    });
    const artifact = opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ?').get(run.responseArtifactId);
    assert.equal(artifact.media_type, 'application/json');
    assert.equal((await fs.readFile(path.join(opened.artifactsPath, artifact.storage_key))).toString('utf8'), rawResponse);
    const row = opened.db.prepare('SELECT structured_output_json FROM reader_results WHERE run_id = ?').get(run.runId);
    assert.deepEqual(JSON.parse(row.structured_output_json), structuredOutput);
  });
});

imageOcrTest('reuses a completed provider operation with the same reader, image, engine, and sanitized settings', async () => {
  await withSetup(async ({ opened }) => {
    const submission = await createSubmission(opened);
    const service = createReaderRunService({ opened });
    let calls = 0;
    const execute = async (input) => {
      calls += 1;
      return createReaderResult({
        input, readerName: 'synthetic-reader', status: 'no_text', rawText: '',
        rawResponse: { empty: true }, settings: { mode: 'synthetic' },
        providerEndpoint: 'https://ocr.example.test/v1/parse', providerRequestId: 'synthetic-operation-reused',
      });
    };
    const run = {
      submissionId: submission.submissionId,
      inputArtifactId: submission.artifactId,
      readerName: 'synthetic-reader',
      providerId: 'ocr-space',
      providerEndpoint: 'https://ocr.example.test/v1/parse',
      settings: { engine: '2' },
      execute,
    };
    const first = await service.runReader(run);
    const legacySettings = JSON.stringify({ engine: '2' });
    opened.db.prepare('UPDATE ocr_runs SET sanitized_settings_json = ? WHERE run_id = ?').run(legacySettings, first.runId);
    opened.db.prepare('UPDATE provider_requests SET sanitized_settings_json = ?').run(legacySettings);
    const second = await service.runReader(run);
    assert.equal(first.status, 'no_text');
    assert.equal(second.reused, true);
    assert.equal(second.runId, first.runId);
    assert.equal(second.requestId, first.requestId);
    assert.equal(second.providerRequestId, 'synthetic-operation-reused');
    assert.equal(second.result.status, 'no_text');
    assert.equal(calls, 1);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM provider_requests').get().count, 1);
  });
});

imageOcrTest('requires the canonical original as initial input and blocks repeated unresolved provider outcomes', async () => {
  await withSetup(async ({ opened }) => {
    const submission = await createSubmission(opened);
    const service = createReaderRunService({ opened });
    let calls = 0;
    const execute = async (input) => {
      calls += 1;
      return createReaderResult({
        input, readerName: 'synthetic-reader', status: 'interrupted', rawText: '',
        error: { code: 'reader_cancelled' }, settings: {},
      });
    };
    const interrupted = await service.runReader({
      submissionId: submission.submissionId,
      inputArtifactId: submission.artifactId,
      readerName: 'synthetic-reader',
      providerId: 'azure-document-intelligence',
      providerEndpoint: 'https://azure.example.test',
      settings: { model: 'prebuilt-read' },
      execute,
    });
    assert.equal(interrupted.status, 'interrupted');
    const recorded = opened.db.prepare('SELECT status, endpoint_url, input_sha256, response_sha256, finished_at FROM provider_requests').get();
    assert.equal(recorded.status, 'interrupted');
    assert.equal(recorded.endpoint_url, 'https://azure.example.test');
    assert.equal(recorded.input_sha256, submission.sha256);
    assert.equal(recorded.response_sha256, createHash('sha256').update('').digest('hex'));
    assert.equal(typeof recorded.finished_at, 'string');
    await assert.rejects(() => service.runReader({
      submissionId: submission.submissionId,
      inputArtifactId: submission.artifactId,
      readerName: 'synthetic-reader',
      providerId: 'azure-document-intelligence',
      providerEndpoint: 'https://azure.example.test',
      settings: { model: 'prebuilt-read' },
      execute,
    }), /unresolved/i);
    assert.equal(calls, 1);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM ocr_runs').get().count, 1);
  });
});

imageOcrTest('persists a provider operation ID when the request outcome is uncertain', async () => {
  await withSetup(async ({ opened }) => {
    const submission = await createSubmission(opened);
    const service = createReaderRunService({ opened });
    const result = await service.runReader({
      submissionId: submission.submissionId,
      inputArtifactId: submission.artifactId,
      readerName: 'azure-document-intelligence',
      providerId: 'azure-document-intelligence',
      providerEndpoint: 'https://azure.example.test',
      settings: { model: 'prebuilt-read' },
      execute: async () => {
        throw Object.assign(new Error('synthetic failure detail'), {
          code: 'provider_network_error', providerRequestId: 'synthetic-operation-poll-failed',
        });
      },
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.providerRequestId, 'synthetic-operation-poll-failed');
    const row = opened.db.prepare('SELECT status, provider_request_id, response_sha256 FROM provider_requests').get();
    assert.equal(row.status, 'failed');
    assert.equal(row.provider_request_id, 'synthetic-operation-poll-failed');
    assert.equal(row.response_sha256, null);
  });
});

imageOcrTest('persists a returned provider PDF as a separate parent-linked artifact and evidence record', async () => {
  await withSetup(async ({ opened }) => {
    const submission = await createSubmission(opened);
    const service = createReaderRunService({ opened });
    const pdfBytes = Buffer.from('%PDF-1.7\nsynthetic searchable result\n%%EOF');
    const run = await service.runReader({
      submissionId: submission.submissionId,
      inputArtifactId: submission.artifactId,
      readerName: 'ocr-space',
      providerId: 'ocr-space',
      providerEndpoint: 'https://api.ocr.space/parse/image',
      settings: { engine: '2', searchablePdf: true },
      execute: async (input) => createReaderResult({
        input,
        readerName: 'ocr-space',
        engine: '2',
        status: 'succeeded',
        rawText: 'Battle result',
        rawResponse: { ParsedResults: [{ ParsedText: 'Battle result' }], SearchablePDFURL: '[temporary provider link]' },
        structuredOutput: { parsedResults: [{ ParsedText: 'Battle result' }] },
        returnedArtifacts: [{ type: 'searchable_pdf', mediaType: 'application/pdf', downloadStatus: 'downloaded' }],
        artifactPayloads: [{ type: 'searchable_pdf', mediaType: 'application/pdf', bytes: pdfBytes }],
      }),
    });
    assert.equal(run.returnedArtifactIds.length, 1);
    const resultRow = opened.db.prepare('SELECT raw_text, run_id FROM reader_results WHERE run_id = ?').get(run.runId);
    assert.equal(resultRow.raw_text, 'Battle result');
    assert.equal(resultRow.run_id, run.runId);
    const artifact = opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ?').get(run.returnedArtifactIds[0]);
    assert.equal(artifact.artifact_kind, 'pdf');
    assert.equal(artifact.parent_artifact_id, submission.artifactId);
    assert.equal(artifact.media_type, 'application/pdf');
    assert.equal(artifact.sha256, createHash('sha256').update(pdfBytes).digest('hex'));
    assert.deepEqual(await fs.readFile(path.join(opened.artifactsPath, artifact.storage_key)), pdfBytes);
    const evidence = opened.db.prepare(
      "SELECT * FROM evidence_records WHERE evidence_type = 'provider_returned_searchable_pdf' AND provider_request_id = ?",
    ).get(run.requestId);
    assert.equal(evidence.run_id, run.runId);
    assert.equal(evidence.content_sha256, artifact.sha256);
    assert.equal(evidence.storage_key, artifact.storage_key);
    assert.notEqual(evidence.content_sha256, opened.db.prepare(
      "SELECT content_sha256 FROM evidence_records WHERE evidence_type = 'provider_raw_response' AND provider_request_id = ?",
    ).get(run.requestId).content_sha256);
  });
});

