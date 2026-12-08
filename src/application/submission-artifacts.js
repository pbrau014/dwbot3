import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX_PREVIEW_IMAGE_BYTES = 20 * 1024 * 1024;

function previewStorageKey(artifactId, artifactKind, mediaType) {
  const prefixes = { original_image: 'originals', derived_image: 'derivatives', raster: 'rasters' };
  const prefix = prefixes[artifactKind];
  const extension = mediaType === 'image/png' ? 'png' : mediaType === 'image/jpeg' ? 'jpg' : null;
  if (!prefix || !extension || !UUID.test(artifactId)) throw new Error('Stored image metadata is invalid.');
  return prefix + '/' + artifactId.slice(0, 2) + '/' + artifactId + '.' + extension;
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function createSubmissionArtifactService({ opened, authorizeRead, maxBytes = MAX_PREVIEW_IMAGE_BYTES } = {}) {
  const repository = opened?.repositories?.imageArtifacts;
  if (!repository || typeof opened?.artifactsPath !== 'string') {
    throw new Error('An open DWBOT artifact store with image metadata repositories is required.');
  }
  if (typeof authorizeRead !== 'function') {
    throw new Error('A trusted submission-artifact read authorization callback is required.');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_PREVIEW_IMAGE_BYTES) {
    throw new Error('Image preview read limit is invalid.');
  }

  async function getImageArtifact(artifactId, actor) {
    if (typeof artifactId !== 'string' || !UUID.test(artifactId)) throw new Error('Image artifact was not found.');
    if (!actor || typeof actor !== 'object' || Array.isArray(actor)) throw new Error('An authenticated read actor is required.');
    const artifact = repository.findPreviewMetadata({ artifactId });
    if (!artifact) throw new Error('Image artifact was not found.');
    if (await authorizeRead(Object.freeze({ ...actor }), Object.freeze({
      artifactId: artifact.artifactId,
      submissionId: artifact.submissionId,
      operation: 'read-image-artifact',
    })) !== true) {
      throw new Error('Actor is not authorized to read this image artifact.');
    }
    if (!['original_image', 'derived_image', 'raster'].includes(artifact.artifactKind) || artifact.deletionState !== 'present' ||
        !Number.isSafeInteger(artifact.byteLength) || artifact.byteLength < 1 || artifact.byteLength > maxBytes ||
        typeof artifact.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(artifact.sha256)) {
      throw new Error('Stored image metadata is invalid or unavailable.');
    }
    const expectedKey = previewStorageKey(artifact.artifactId, artifact.artifactKind, artifact.mediaType);
    if (artifact.storageKey !== expectedKey) throw new Error('Stored image metadata is invalid.');

    const storageRoot = await realpath(path.resolve(opened.artifactsPath));
    const resolved = path.resolve(storageRoot, ...expectedKey.split('/'));
    if (!isInside(storageRoot, resolved)) throw new Error('Stored image path is invalid.');
    const info = await lstat(resolved);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== artifact.byteLength || info.size > maxBytes) {
      throw new Error('Stored image size or file type is invalid.');
    }
    const actualPath = await realpath(resolved);
    if (!isInside(storageRoot, actualPath)) throw new Error('Stored image path is invalid.');
    const bytes = await readFile(actualPath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (bytes.byteLength !== artifact.byteLength || sha256 !== artifact.sha256) {
      throw new Error('Stored image hash or size verification failed.');
    }
    return Object.freeze({
      artifactId: artifact.artifactId,
      mediaType: artifact.mediaType,
      byteLength: bytes.byteLength,
      sha256,
      bytes: Buffer.from(bytes),
    });
  }

  return Object.freeze({ getImageArtifact });
}
