import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { validateImageUpload, storeCanonicalOriginal } from '../src/domain/image-contract.js';
import { createImageTransformationService } from '../src/image/image-transformation-service.js';
import { createOpenCvRegionProposer } from '../src/image/opencv-region-proposer.js';
import { createGeometryEvidenceService } from '../src/image/geometry-evidence-service.js';
import { createPdfRasterizationService } from '../src/image/pdf-rasterization-service.js';
import { createPopplerPdfRasterizer } from '../src/image/poppler-pdf-rasterizer.js';
import { syntheticPng } from './helpers/synthetic-images.js';

async function createFixture() {
  const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-transform-'));
  const opened = openDatabase({ dataDir: dataDirectory });
  const now = new Date().toISOString();
  opened.db.prepare(
    "INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, deletion_state) VALUES ('p1', 'discord-p1', 'Synthetic Pilot', ?, ?, 'active')",
  ).run(now, now);
  opened.db.prepare(
    "INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('rules1', 'pending', 'pending', ?, 'draft')",
  ).run('a'.repeat(64));
  opened.db.prepare(
    "INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', 'active', 'pending', 'rules1', ?, ?)",
  ).run(now, now);
  opened.db.prepare(
    "INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)",
  ).run(now);
  opened.db.prepare(
    "INSERT INTO submissions (submission_id, event_id, participant_id, idempotency_key, status, received_at, event_metadata_json) VALUES ('s1', 'e1', 'p1', 'synthetic-submit', 'queued', ?, '{}')",
  ).run(now);
  const original = validateImageUpload({ bytes: syntheticPng(), filename: 'synthetic.png', declaredMediaType: 'image/png' });
  const stored = await storeCanonicalOriginal({ opened, submissionId: 's1', original });
  return { dataDirectory, opened, original, stored };
}

test('stores individually selected crop and resize operations as hash-linked artifacts with reversible geometry', async () => {
  const fixture = await createFixture();
  try {
    const service = createImageTransformationService({ opened: fixture.opened });
    const crop = await service.createDerivedArtifact({
      submissionId: 's1',
      parentArtifactId: fixture.stored.artifactId,
      operation: { type: 'crop', left: 10, top: 20, width: 200, height: 100 },
    });
    const resized = await service.createDerivedArtifact({
      submissionId: 's1',
      parentArtifactId: crop.artifactId,
      operation: { type: 'resize', width: 400, height: 200, fit: 'fill', withoutEnlargement: false },
    });
    const cropPath = path.join(fixture.opened.artifactsPath, ...crop.storageKey.split('/'));
    const resizePath = path.join(fixture.opened.artifactsPath, ...resized.storageKey.split('/'));
    const cropBytes = await fs.readFile(cropPath);
    const resizeBytes = await fs.readFile(resizePath);
    assert.equal(createHash('sha256').update(cropBytes).digest('hex'), crop.sha256);
    assert.equal(createHash('sha256').update(resizeBytes).digest('hex'), resized.sha256);
    assert.equal(crop.width, 200);
    assert.equal(crop.height, 100);
    assert.equal(resized.width, 400);
    assert.equal(resized.height, 200);
    assert.equal(resized.parentArtifactId, crop.artifactId);

    const rows = fixture.opened.db.prepare(
      'SELECT artifact_id, parent_artifact_id, artifact_kind, transform_name, transform_parameters_json FROM image_artifacts WHERE submission_id = ? ORDER BY rowid',
    ).all('s1');
    assert.equal(rows[0].artifact_id, fixture.stored.artifactId);
    assert.equal(rows[1].parent_artifact_id, fixture.stored.artifactId);
    assert.equal(rows[1].artifact_kind, 'derived_image');
    assert.equal(rows[1].transform_name, 'sharp.crop');
    const parameters = JSON.parse(rows[2].transform_parameters_json);
    assert.equal(parameters.processor, 'sharp');
    assert.equal(parameters.coordinateMapToParent[0], 0.5);

    const mapped = service.mapBoxToOriginal(resized.artifactId, { left: 40, top: 40, width: 100, height: 60 });
    assert.deepEqual(mapped, { left: 30, top: 40, width: 50, height: 30 });
    assert.deepEqual(service.getLineage(resized.artifactId).map((row) => row.artifact_id), [
      resized.artifactId, crop.artifactId, fixture.stored.artifactId,
    ]);
  } finally {
    fixture.opened.close();
    await fs.rm(fixture.dataDirectory, { recursive: true, force: true });
  }
});

test('rejects an out-of-bounds crop before persisting an artifact', async () => {
  const fixture = await createFixture();
  try {
    const service = createImageTransformationService({ opened: fixture.opened });
    await assert.rejects(() => service.createDerivedArtifact({
      submissionId: 's1',
      parentArtifactId: fixture.stored.artifactId,
      operation: { type: 'crop', left: 1279, top: 719, width: 2, height: 2 },
    }), /range/i);
    const count = fixture.opened.db.prepare('SELECT count(*) AS count FROM image_artifacts WHERE artifact_kind = ?').get('derived_image').count;
    assert.equal(count, 0);
  } finally {
    fixture.opened.close();
    await fs.rm(fixture.dataDirectory, { recursive: true, force: true });
  }
});

test('transformation identity includes exact parent hash and refuses tampered artifact files', async () => {
  const fixture = await createFixture();
  try {
    const service = createImageTransformationService({ opened: fixture.opened });
    const originalPath = path.join(fixture.opened.artifactsPath, ...fixture.stored.storageKey.split('/'));
    await fs.writeFile(originalPath, Buffer.from('changed bytes'));
    await assert.rejects(() => service.createDerivedArtifact({
      submissionId: 's1',
      parentArtifactId: fixture.stored.artifactId,
      operation: { type: 'greyscale' },
    }), /registered artifact/i);
  } finally {
    fixture.opened.close();
    await fs.rm(fixture.dataDirectory, { recursive: true, force: true });
  }
});

test('OpenCV proposes bounded regions for the canonical original and stores separate geometry evidence', async () => {
  const fixture = await createFixture();
  try {
    let receivedBytes;
    const proposer = createOpenCvRegionProposer({
      pythonExecutable: 'C:/local/python.exe',
      runner: async (_executable, bytes) => {
        receivedBytes = Buffer.from(bytes);
        return {
          schemaVersion: 1, status: 'ok', width: 1280, height: 720,
          opencvVersion: 'synthetic-opencv',
          regions: {
            damage: {
              rect: { left: 10, top: 20, width: 150, height: 44 },
              score: 0.9, componentCount: 8, method: 'synthetic-region-proposal',
              isolatedFromAdjacentUi: true,
            },
          },
          preprocessing: ['synthetic geometry only'],
          acceptancePolicy: 'geometry only; OCR remains authoritative',
        };
      },
    });
    const evidenceService = createGeometryEvidenceService({ opened: fixture.opened, proposer });
    const stored = await evidenceService.analyzeOriginal({ submissionId: 's1', inputArtifactId: fixture.stored.artifactId });
    assert.deepEqual(receivedBytes, fixture.original.bytes);
    assert.equal(stored.analysis.sourceArtifactId, fixture.stored.artifactId);
    assert.equal(stored.analysis.sourceSha256, fixture.original.sha256);
    assert.equal(stored.analysis.status, 'succeeded');
    assert.equal(stored.analysis.regions.damage.rect.width, 150);
    assert.equal(Object.hasOwn(stored.analysis, 'rawText'), false);
    const artifact = fixture.opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ?').get(stored.evidenceArtifactId);
    assert.equal(artifact.artifact_kind, 'evidence');
    assert.equal(artifact.parent_artifact_id, fixture.stored.artifactId);
    const evidence = fixture.opened.db.prepare('SELECT * FROM evidence_records WHERE storage_key = ?').get(stored.storageKey);
    assert.equal(evidence.evidence_type, 'opencv_geometry_proposals');
    assert.equal(evidence.content_sha256, stored.contentSha256);
  } finally {
    fixture.opened.close();
    await fs.rm(fixture.dataDirectory, { recursive: true, force: true });
  }
});

test('OpenCV rejects a geometry proposal that escapes the original screenshot bounds', async () => {
  const fixture = await createFixture();
  try {
    const proposer = createOpenCvRegionProposer({
      pythonExecutable: 'C:/local/python.exe',
      runner: async () => ({
        schemaVersion: 1, status: 'ok', width: 1280, height: 720,
        regions: { damage: { rect: { left: 1270, top: 700, width: 30, height: 30 } } },
      }),
    });
    const result = await proposer.propose({
      artifactId: fixture.stored.artifactId,
      sha256: fixture.original.sha256,
      bytes: fixture.original.bytes,
      mediaType: 'image/png', width: 1280, height: 720,
    });
    assert.equal(result.status, 'unusable_response');
    assert.equal(result.error.code, 'geometry_invalid_region_response');
  } finally {
    fixture.opened.close();
    await fs.rm(fixture.dataDirectory, { recursive: true, force: true });
  }
});

async function storeSyntheticPdf(fixture) {
  const bytes = Buffer.from('%PDF-1.7\nsynthetic fixture PDF\n%%EOF');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const artifactId = 'pdf-synthetic-1';
  const storageKey = 'provider-artifacts/synthetic/' + artifactId + '.pdf';
  const filePath = path.join(fixture.opened.artifactsPath, ...storageKey.split('/'));
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, bytes);
  const createdAt = new Date().toISOString();
  fixture.opened.db.prepare(
    "INSERT INTO image_artifacts (artifact_id, submission_id, parent_artifact_id, artifact_kind, storage_key, sha256, media_type, byte_length, width, height, retention_class, created_at, deletion_state, source_filename) VALUES (?, 's1', ?, 'pdf', ?, ?, 'application/pdf', ?, NULL, NULL, 'provider_artifact', ?, 'present', 'synthetic.pdf')",
  ).run(artifactId, fixture.stored.artifactId, storageKey, sha256, bytes.length, createdAt);
  return { artifactId, bytes, storageKey, sha256 };
}

test('rasterizes an explicitly selected PDF page and retains PDF, raster, provider, and transform lineage', async () => {
  const fixture = await createFixture();
  try {
    const pdf = await storeSyntheticPdf(fixture);
    const calls = [];
    const renderer = {
      id: 'synthetic-pdf-renderer',
      version: 'synthetic-renderer-v1',
      async renderPage(input) {
        calls.push(input);
        return {
          bytes: syntheticPng(), mediaType: 'image/png', width: 1280, height: 720,
          rendererId: 'synthetic-pdf-renderer', rendererVersion: 'synthetic-renderer-v1',
          pageNumber: input.pageNumber, crop: input.crop, coordinateMapToParent: null,
        };
      },
    };
    const service = createPdfRasterizationService({ opened: fixture.opened, renderer });
    const outputs = await service.rasterizePages({
      submissionId: 's1', pdfArtifactId: pdf.artifactId, pages: [1], dpi: 200,
      cropBox: 'crop', cropsByPage: { '1': { x: 5, y: 8, width: 900, height: 600 } },
      rotationDegrees: 90, margins: { top: 2, right: 3, bottom: 4, left: 5 },
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].bytes, pdf.bytes);
    assert.equal(calls[0].pageNumber, 1);
    assert.equal(calls[0].dpi, 200);
    assert.deepEqual(calls[0].crop, { x: 5, y: 8, width: 900, height: 600 });
    assert.deepEqual(calls[0].margins, { top: 2, right: 3, bottom: 4, left: 5 });
    assert.equal(outputs.length, 1);
    const row = fixture.opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ?').get(outputs[0].artifactId);
    assert.equal(row.artifact_kind, 'raster');
    assert.equal(row.parent_artifact_id, pdf.artifactId);
    assert.equal(row.width, 1280);
    assert.equal(row.height, 720);
    const parameters = JSON.parse(row.transform_parameters_json);
    assert.equal(parameters.sourcePdfSha256, pdf.sha256);
    assert.equal(parameters.rendererVersion, 'synthetic-renderer-v1');
    assert.equal(parameters.pageNumber, 1);
    assert.equal(parameters.dpi, 200);
    assert.equal(parameters.rotationDegrees, 90);
    assert.deepEqual(parameters.margins, { top: 2, right: 3, bottom: 4, left: 5 });
    assert.equal((await fs.readFile(path.join(fixture.opened.artifactsPath, row.storage_key))).length, syntheticPng().length);
    const evidence = fixture.opened.db.prepare('SELECT * FROM evidence_records WHERE storage_key = ?').get(row.storage_key);
    assert.equal(evidence.evidence_type, 'pdf_page_raster');
    assert.equal(evidence.content_sha256, row.sha256);
  } finally {
    fixture.opened.close();
    await fs.rm(fixture.dataDirectory, { recursive: true, force: true });
  }
});

test('Poppler rasterizer uses an absolute executable and argument array, then applies explicit rotation and margins', async () => {
  const fixture = await createFixture();
  try {
    const pdf = await storeSyntheticPdf(fixture);
    let invocation;
    const renderer = createPopplerPdfRasterizer({
      executable: path.join(fixture.dataDirectory, 'pdftoppm.exe'),
      version: 'synthetic-poppler-v1',
      dataDirectory: fixture.dataDirectory,
      runner: async (executable, args, options) => {
        invocation = { executable, args, options };
        await fs.writeFile(args.at(-1) + '.png', syntheticPng());
        return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
      },
    });
    const raster = await renderer.renderPage({
      bytes: pdf.bytes, pageNumber: 1, dpi: 150, cropBox: 'crop',
      crop: { x: 2, y: 3, width: 800, height: 500 }, rotationDegrees: 90,
      margins: { top: 5, right: 10, bottom: 5, left: 10 },
    });
    assert.equal(invocation.executable, path.join(fixture.dataDirectory, 'pdftoppm.exe'));
    assert.deepEqual(invocation.args.slice(0, 10), ['-f', '1', '-l', '1', '-singlefile', '-r', '150', '-png', '-cropbox', '-x']);
    assert.equal(invocation.options.windowsHide, true);
    assert.equal(raster.width, 740);
    assert.equal(raster.height, 1290);
    assert.equal(raster.rendererId, 'poppler-pdftoppm');
    assert.equal(raster.rendererVersion, 'synthetic-poppler-v1');
  } finally {
    fixture.opened.close();
    await fs.rm(fixture.dataDirectory, { recursive: true, force: true });
  }
});

test('PDF raster service rejects ambiguous page selection and mismatched renderer output before persisting', async () => {
  const fixture = await createFixture();
  try {
    const pdf = await storeSyntheticPdf(fixture);
    let calls = 0;
    const renderer = {
      id: 'synthetic-renderer', version: 'v1',
      async renderPage() {
        calls += 1;
        return { bytes: Buffer.from('not a raster'), mediaType: 'image/png', width: 1280, height: 720,
          rendererId: 'synthetic-renderer', rendererVersion: 'v1', pageNumber: 1 };
      },
    };
    const service = createPdfRasterizationService({ opened: fixture.opened, renderer });
    await assert.rejects(() => service.rasterizePages({ submissionId: 's1', pdfArtifactId: pdf.artifactId, pages: [1, 1], dpi: 150 }), /exactly one PDF page/i);
    await assert.rejects(() => service.rasterizePages({ submissionId: 's1', pdfArtifactId: pdf.artifactId, pages: [1], dpi: 150 }), /unsupported|invalid|PNG/i);
    assert.equal(calls, 1);
    assert.equal(fixture.opened.db.prepare("SELECT COUNT(*) AS count FROM image_artifacts WHERE artifact_kind = 'raster'").get().count, 0);
  } finally {
    fixture.opened.close();
    await fs.rm(fixture.dataDirectory, { recursive: true, force: true });
  }
});

test('serializes image transformation metadata through the database write queue', async () => {
  const fixture = await createFixture();
  let release;
  let blocker;
  try {
    const queue = fixture.opened.writeQueue;
    let signalBlockStarted;
    const blockStarted = new Promise((resolve) => { signalBlockStarted = resolve; });
    const holdQueue = new Promise((resolve) => { release = resolve; });
    blocker = queue.run(async () => {
      signalBlockStarted();
      await holdQueue;
    });
    await blockStarted;

    let notifyQueuedWrite;
    const queuedWrite = new Promise((resolve) => { notifyQueuedWrite = resolve; });
    const originalRun = queue.run.bind(queue);
    let observeNextQueueCall = true;
    queue.run = (operation) => {
      if (observeNextQueueCall) {
        observeNextQueueCall = false;
        notifyQueuedWrite();
      }
      return originalRun(operation);
    };
    const service = createImageTransformationService({
      opened: fixture.opened,
      transformer: {
        async transform() {
          return {
            bytes: syntheticPng(), mediaType: 'image/png', width: 1280, height: 720,
            processor: 'synthetic', processorVersion: 'v1',
            parameters: { coordinateMapToParent: [1, 0, 0, 0, 1, 0] },
          };
        },
      },
    });
    const transformed = service.createDerivedArtifact({
      submissionId: 's1',
      parentArtifactId: fixture.stored.artifactId,
      operation: { type: 'resize', width: 1280, height: 720 },
    });
    const result = await Promise.race([
      queuedWrite.then(() => 'queued'),
      transformed.then(() => 'completed-before-queue'),
    ]);
    assert.equal(result, 'queued');
    assert.equal(fixture.opened.db.prepare('SELECT COUNT(*) AS count FROM image_artifacts').get().count, 1);
    release();
    await blocker;
    const derived = await transformed;
    assert.equal(derived.artifactId.length > 0, true);
    assert.equal(fixture.opened.db.prepare('SELECT COUNT(*) AS count FROM image_artifacts').get().count, 2);
  } finally {
    release?.();
    await blocker?.catch(() => {});
    fixture.opened.close();
    await fs.rm(fixture.dataDirectory, { recursive: true, force: true });
  }
});

test('serializes geometry evidence metadata through the database write queue', async () => {
  const fixture = await createFixture();
  let release;
  let blocker;
  try {
    const queue = fixture.opened.writeQueue;
    let signalBlockStarted;
    const blockStarted = new Promise((resolve) => { signalBlockStarted = resolve; });
    const holdQueue = new Promise((resolve) => { release = resolve; });
    blocker = queue.run(async () => {
      signalBlockStarted();
      await holdQueue;
    });
    await blockStarted;

    let notifyQueuedWrite;
    const queuedWrite = new Promise((resolve) => { notifyQueuedWrite = resolve; });
    const originalRun = queue.run.bind(queue);
    let observeNextQueueCall = true;
    queue.run = (operation) => {
      if (observeNextQueueCall) {
        observeNextQueueCall = false;
        notifyQueuedWrite();
      }
      return originalRun(operation);
    };
    const evidenceService = createGeometryEvidenceService({
      opened: fixture.opened,
      proposer: {
        async propose(input) {
          return {
            schemaVersion: 1,
            status: 'succeeded',
            width: input.width,
            height: input.height,
            opencvVersion: 'synthetic-opencv',
            sourceModuleSha256: 'a'.repeat(64),
            regions: {},
          };
        },
      },
    });
    const analysis = evidenceService.analyzeOriginal({
      submissionId: 's1',
      inputArtifactId: fixture.stored.artifactId,
    });
    const result = await Promise.race([
      queuedWrite.then(() => 'queued'),
      analysis.then(() => 'completed-before-queue'),
    ]);
    assert.equal(result, 'queued');
    assert.equal(fixture.opened.db.prepare('SELECT COUNT(*) AS count FROM image_artifacts').get().count, 1);
    release();
    await blocker;
    const evidence = await analysis;
    assert.ok(evidence.evidenceArtifactId);
    assert.equal(fixture.opened.db.prepare('SELECT COUNT(*) AS count FROM image_artifacts').get().count, 2);
    assert.equal(fixture.opened.db.prepare('SELECT COUNT(*) AS count FROM evidence_records').get().count, 1);
  } finally {
    release?.();
    await blocker?.catch(() => {});
    fixture.opened.close();
    await fs.rm(fixture.dataDirectory, { recursive: true, force: true });
  }
});
