import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { validateImageUpload } from '../domain/image-contract.js';
import { createWriteQueue } from '../persistence/write-queue.js';

const APP_REVISION = '0.1.0';
const MAX_PDF_BYTES = 32 * 1024 * 1024;

function validStorageKey(value) {
  return typeof value === 'string' && /^[a-z0-9/_-]+\.[a-z0-9]+$/i.test(value) &&
    !value.split('/').some((part) => part === '..' || part === '');
}

function safeArtifactPath(root, key) {
  if (!validStorageKey(key)) throw new Error('PDF or raster artifact storage key is invalid.');
  const target = path.resolve(root, ...key.split('/'));
  const relative = path.relative(path.resolve(root), target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('PDF or raster artifact path escaped local storage.');
  }
  return target;
}

function validatePageList(pages) {
  if (!Array.isArray(pages) || pages.length !== 1 ||
      pages.some((page) => !Number.isSafeInteger(page) || page < 1 || page > 1000) || new Set(pages).size !== pages.length) {
    throw new Error('Select exactly one PDF page for each rasterization operation.');
  }
  return [...pages];
}

function validateCoordinateMap(value) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || value.length !== 6 || value.some((number) => !Number.isFinite(number))) {
    throw new Error('Renderer coordinate mapping must contain six finite affine values.');
  }
  return [...value];
}

export function createPdfRasterizationService({ opened, renderer, writeQueue = opened?.writeQueue ?? createWriteQueue() } = {}) {
  const repository = opened?.repositories?.imageArtifacts;
  if (!repository || !opened?.artifactsPath) throw new Error('An open DWBOT persistence context is required.');
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Persistence services must share the database write queue.');
  if (typeof renderer?.renderPage !== 'function' || typeof renderer?.id !== 'string' || typeof renderer?.version !== 'string') {
    throw new Error('A versioned local PDF renderer is required.');
  }

  async function readPdf(submissionId, pdfArtifactId) {
    const row = repository.findInSubmission({ artifactId: pdfArtifactId, submissionId });
    if (!row || row.artifactKind !== 'pdf' || row.deletionState !== 'present') {
      throw new Error('PDF rasterization requires an available PDF artifact in this submission.');
    }
    const bytes = await fs.readFile(safeArtifactPath(opened.artifactsPath, row.storageKey));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== row.sha256 || bytes.length !== row.byteLength || bytes.length > MAX_PDF_BYTES ||
        !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
      throw new Error('Source PDF bytes do not match the registered hash, size, or format.');
    }
    return { row, bytes, sha256 };
  }

  async function rasterizePages({
    submissionId,
    pdfArtifactId,
    pages,
    dpi,
    cropBox = 'media',
    cropsByPage = {},
    rotationDegrees = 0,
    margins = { top: 0, right: 0, bottom: 0, left: 0 },
    signal,
  } = {}) {
    if (typeof submissionId !== 'string' || !submissionId || typeof pdfArtifactId !== 'string' || !pdfArtifactId) {
      throw new Error('A submission and PDF artifact ID are required.');
    }
    const selectedPages = validatePageList(pages);
    if (!Number.isSafeInteger(dpi) || dpi < 36 || dpi > 600) throw new Error('Select a PDF render resolution from 36 to 600 DPI.');
    if (!['media', 'crop'].includes(cropBox)) throw new Error('Select the PDF media box or crop box explicitly.');
    if (![0, 90, 180, 270].includes(rotationDegrees)) throw new Error('PDF raster rotation must be 0, 90, 180, or 270 degrees.');
    const edgeMargins = {};
    for (const edge of ['top', 'right', 'bottom', 'left']) {
      const value = margins?.[edge] ?? 0;
      if (!Number.isSafeInteger(value) || value < 0 || value > 4096) throw new Error('PDF raster margins must be between 0 and 4096 pixels.');
      edgeMargins[edge] = value;
    }
    if (!cropsByPage || typeof cropsByPage !== 'object' || Array.isArray(cropsByPage)) throw new Error('Per-page crop settings must be an object.');

    const { row: pdfRow, bytes: pdfBytes, sha256: pdfSha256 } = await readPdf(submissionId, pdfArtifactId);
    const requestEvidence = repository.findPdfProviderEvidence({ submissionId, storageKey: pdfRow.storageKey });
    const providerRequestId = requestEvidence?.provider_request_id || null;
    const outputs = [];

    for (const pageNumber of selectedPages) {
      const crop = cropsByPage[String(pageNumber)] ?? null;
      const renderResult = await renderer.renderPage({
        bytes: Buffer.from(pdfBytes),
        pageNumber,
        dpi,
        cropBox,
        crop,
        rotationDegrees,
        margins: edgeMargins,
        signal,
      });
      const validated = validateImageUpload({
        bytes: renderResult?.bytes,
        declaredMediaType: renderResult?.mediaType,
        maxBytes: 32 * 1024 * 1024,
        minDimension: 1,
        maxDimension: 10_000,
      });
      if (renderResult.rendererId !== renderer.id || renderResult.rendererVersion !== renderer.version ||
          renderResult.pageNumber !== pageNumber || renderResult.width !== validated.width || renderResult.height !== validated.height) {
        throw new Error('PDF renderer output identity or dimensions do not match the requested operation.');
      }
      const coordinateMapToParent = validateCoordinateMap(renderResult.coordinateMapToParent);
      const artifactId = randomUUID();
      const storageKey = 'rasters/' + artifactId.slice(0, 2) + '/' + artifactId + (validated.mediaType === 'image/jpeg' ? '.jpg' : '.png');
      const targetPath = safeArtifactPath(opened.artifactsPath, storageKey);
      const temporaryPath = targetPath + '.partial';
      await fs.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
      let moved = false;
      try {
        const handle = await fs.open(temporaryPath, 'wx', 0o600);
        try { await handle.writeFile(validated.bytes); await handle.sync(); }
        finally { await handle.close(); }
        await fs.rename(temporaryPath, targetPath);
        moved = true;
        const rasterSha256 = createHash('sha256').update(validated.bytes).digest('hex');
        const createdAt = new Date().toISOString();
        const parameters = {
          sourcePdfArtifactId: pdfArtifactId,
          sourcePdfSha256: pdfSha256,
          pageNumber,
          dpi,
          cropBox,
          crop: renderResult.crop ?? crop,
          rotationDegrees,
          margins: edgeMargins,
          rendererId: renderer.id,
          rendererVersion: renderer.version,
          coordinateMapToParent,
        };
        await writeQueue.run(() => {
          repository.insertRasterAndEvidence({
            artifact: {
              artifactId, submissionId, parentArtifactId: pdfArtifactId, storageKey,
              sha256: rasterSha256, mediaType: validated.mediaType, byteLength: validated.byteLength,
              width: validated.width, height: validated.height, transformName: 'pdf-page-rasterize',
              transformVersion: renderer.version, transformParameters: parameters,
              retentionClass: 'derived_artifact', createdAt,
              sourceFilename: (pdfRow.sourceFilename || 'source.pdf') + '.page-' + pageNumber + '.png',
            },
            evidence: {
              evidenceId: randomUUID(), submissionId, providerRequestId,
              storageKey, contentSha256: rasterSha256, sourceRevision: APP_REVISION, createdAt,
            },
          });
        });
        outputs.push(Object.freeze({
          artifactId,
          parentArtifactId: pdfArtifactId,
          submissionId,
          storageKey,
          sha256: rasterSha256,
          mediaType: validated.mediaType,
          byteLength: validated.byteLength,
          width: validated.width,
          height: validated.height,
          pageNumber,
          parameters,
        }));
      } catch (error) {
        await fs.rm(temporaryPath, { force: true }).catch(() => {});
        if (moved) await fs.rm(targetPath, { force: true }).catch(() => {});
        throw error;
      }
    }
    return Object.freeze(outputs);
  }

  return Object.freeze({ rasterizePages, get pendingWrites() { return writeQueue.pending; } });
}
