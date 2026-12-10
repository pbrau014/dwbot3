import { createHash, randomUUID } from 'node:crypto';
import { createWriteQueue } from '../persistence/write-queue.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createSharpImageTransformer } from './sharp-transformer.js';

const TRANSFORM_VERSION = '1';

function isValidStorageKey(value) {
  return typeof value === 'string' && /^[a-z0-9/_-]+\.[a-z0-9]+$/i.test(value) &&
    !value.split('/').some((part) => part === '..' || part === '');
}

function resolveArtifactPath(root, storageKey) {
  if (!isValidStorageKey(storageKey)) throw new Error('Artifact storage key is invalid.');
  const target = path.resolve(root, ...storageKey.split('/'));
  const relative = path.relative(path.resolve(root), target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Artifact path escaped local storage.');
  }
  return target;
}

function applyPoint(map, x, y) {
  return {
    x: map[0] * x + map[1] * y + map[2],
    y: map[3] * x + map[4] * y + map[5],
  };
}

function applyBox(map, box) {
  const points = [
    applyPoint(map, box.left, box.top),
    applyPoint(map, box.left + box.width, box.top),
    applyPoint(map, box.left, box.top + box.height),
    applyPoint(map, box.left + box.width, box.top + box.height),
  ];
  const left = Math.min(...points.map((point) => point.x));
  const top = Math.min(...points.map((point) => point.y));
  const right = Math.max(...points.map((point) => point.x));
  const bottom = Math.max(...points.map((point) => point.y));
  return { left, top, width: right - left, height: bottom - top };
}

export function createImageTransformationService({
  opened,
  writeQueue = opened?.writeQueue ?? createWriteQueue(),
  transformer = createSharpImageTransformer(),
} = {}) {
  const repository = opened?.repositories?.imageArtifacts;
  if (!repository || !opened?.artifactsPath) throw new Error('An open DWBOT data store is required.');
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Persistence services must share the database write queue.');
  if (typeof transformer?.transform !== 'function') throw new Error('A local image transformer is required.');

  async function readParent(submissionId, artifactId) {
    const row = repository.findInSubmission({ artifactId, submissionId });
    if (!row || row.deletionState !== 'present' ||
        !['original_image', 'derived_image', 'raster'].includes(row.artifactKind)) {
      throw new Error('An available image artifact in this submission is required.');
    }
    const targetPath = resolveArtifactPath(opened.artifactsPath, row.storageKey);
    const bytes = await fs.readFile(targetPath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== row.sha256 || bytes.length !== row.byteLength) {
      throw new Error('Parent image bytes no longer match their registered artifact record.');
    }
    return {
      row,
      input: {
        artifactId: row.artifactId,
        sha256,
        bytes,
        mediaType: row.mediaType,
        width: row.width,
        height: row.height,
        filename: row.sourceFilename,
      },
    };
  }

  async function createDerivedArtifact({ submissionId, parentArtifactId, operation } = {}) {
    if (typeof submissionId !== 'string' || !submissionId ||
        typeof parentArtifactId !== 'string' || !parentArtifactId) {
      throw new Error('A submission and parent image artifact are required.');
    }
    const { row: parent, input } = await readParent(submissionId, parentArtifactId);
    const rendered = await transformer.transform(input, operation || {});
    const hash = createHash('sha256').update(rendered.bytes).digest('hex');
    const artifactId = randomUUID();
    const storageKey = 'derivatives/' + artifactId.slice(0, 2) + '/' + artifactId +
      (rendered.mediaType === 'image/jpeg' ? '.jpg' : '.png');
    const targetPath = resolveArtifactPath(opened.artifactsPath, storageKey);
    const temporaryPath = targetPath + '.partial';
    await fs.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });

    let moved = false;
    try {
      const handle = await fs.open(temporaryPath, 'wx', 0o600);
      try { await handle.writeFile(rendered.bytes); await handle.sync(); }
      finally { await handle.close(); }
      await fs.rename(temporaryPath, targetPath);
      moved = true;
      const createdAt = new Date().toISOString();
      const transformSettings = {
        ...rendered.parameters,
        processor: rendered.processor,
        processorVersion: rendered.processorVersion,
        transformVersion: TRANSFORM_VERSION,
      };
      await writeQueue.run(() => {
        repository.insertDerivedArtifact({ artifact: {
          artifactId, submissionId, parentArtifactId, storageKey, sha256: hash,
          mediaType: rendered.mediaType, byteLength: rendered.bytes.length,
          width: rendered.width, height: rendered.height,
          transformName: 'sharp.' + String(operation?.type || ''),
          transformVersion: TRANSFORM_VERSION, transformParameters: transformSettings,
          createdAt, sourceFilename: parent.sourceFilename,
        } });
      });
      return Object.freeze({
        artifactId,
        parentArtifactId,
        submissionId,
        storageKey,
        sha256: hash,
        mediaType: rendered.mediaType,
        byteLength: rendered.bytes.length,
        width: rendered.width,
        height: rendered.height,
        transformName: 'sharp.' + String(operation?.type || ''),
        transformVersion: TRANSFORM_VERSION,
        parameters: transformSettings,
      });
    } catch (error) {
      await fs.rm(temporaryPath, { force: true }).catch(() => {});
      if (moved) await fs.rm(targetPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  function getLineage(artifactId) {
    if (typeof artifactId !== 'string' || !artifactId) throw new Error('An artifact ID is required.');
    return repository.findLineage({ artifactId }).map((row) => ({
      artifact_id: row.artifactId,
      submission_id: row.submissionId,
      parent_artifact_id: row.parentArtifactId,
      artifact_kind: row.artifactKind,
      storage_key: row.storageKey,
      sha256: row.sha256,
      media_type: row.mediaType,
      byte_length: row.byteLength,
      width: row.width,
      height: row.height,
      transform_name: row.transformName,
      transform_version: row.transformVersion,
      transform_parameters_json: row.transformParametersJson,
      retention_class: row.retentionClass,
      created_at: row.createdAt,
      source_filename: row.sourceFilename,
      deletion_state: row.deletionState,
    }));
  }

  function mapBoxToOriginal(artifactId, box) {
    for (const key of ['left', 'top', 'width', 'height']) {
      if (!Number.isFinite(box?.[key]) || box[key] < 0 || (key.endsWith('width') || key.endsWith('height')) && box[key] <= 0) {
        throw new Error('Geometry box values must be finite and non-negative.');
      }
    }
    let mapped = { left: box.left, top: box.top, width: box.width, height: box.height };
    const lineage = getLineage(artifactId);
    for (const row of lineage) {
      if (!row.parent_artifact_id) break;
      const parameters = row.transform_parameters_json ? JSON.parse(row.transform_parameters_json) : null;
      const map = parameters?.coordinateMapToParent;
      if (!Array.isArray(map) || map.length !== 6 || map.some((value) => !Number.isFinite(value))) {
        throw new Error('This artifact transform does not provide a reversible geometry map.');
      }
      mapped = applyBox(map, mapped);
    }
    return mapped;
  }

  return Object.freeze({
    createDerivedArtifact,
    getLineage,
    mapBoxToOriginal,
  });
}
