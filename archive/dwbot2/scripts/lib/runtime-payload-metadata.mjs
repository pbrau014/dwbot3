import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';

export function isSourceBuildMetadataPath(relative) {
  const folded = relative.toLowerCase();
  return folded === 'third-party/source-materials' || folded.startsWith('third-party/source-materials/');
}

export async function readVerifiedPayloadText(root, row) {
  const filename = path.join(root, row.path);
  const info = await lstat(filename);
  if (!info.isFile() || info.isSymbolicLink() || row.bytes > 32 * 1024 * 1024 || info.size !== row.bytes) throw new Error('Invalid text input: ' + row.path);
  const bytes = await readFile(filename);
  if (bytes.length !== row.bytes || createHash('sha256').update(bytes).digest('hex') !== row.sha256) throw new Error('Text input changed during validation: ' + row.path);
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

// Validate build metadata, not the text of legitimate executable runtime scripts
// or redistribution notices. The Windows certification kit is authoritative.
export async function verifyRuntimePayloadMetadata({ root, files }) {
  let scannedMetadataFiles = 0;
  const blocked = /(?:^|[^a-z0-9_])(?:powershell|pwsh|msbuild)(?:\.exe)?(?=$|[^a-z0-9_])/i;
  const extraBuildMetadata = /(?:^|\/)[^/]*(?:provenance|build[-_. ]?(?:receipt|metadata))[^/]*\.(?:md|txt|log|ya?ml|csv|ini)$/i;
  for (const row of files) {
    if (isSourceBuildMetadataPath(row.path)) throw new Error('Build-only metadata is not permitted in the runtime payload: ' + row.path);
    if (/(?:^|\/)(?:powershell|pwsh|msbuild)\.exe$/i.test(row.path)) throw new Error('Blocked executable in runtime payload: ' + row.path);
    if (!/\.(?:json|jsonl|xml|manifest)$/i.test(row.path) && !extraBuildMetadata.test(row.path)) continue;
    const content = await readVerifiedPayloadText(root, row);
    const visit = value => {
      if (typeof value === 'string') return blocked.test(value);
      if (Array.isArray(value)) return value.some(visit);
      if (value && typeof value === 'object') return Object.entries(value).some(([key, item]) => blocked.test(key) || visit(item));
      return false;
    };
    let decodedBlocked = false;
    if (/\.json$/i.test(row.path)) decodedBlocked = visit(JSON.parse(content));
    else if (/\.jsonl$/i.test(row.path)) decodedBlocked = content.split(/\r?\n/).filter(line => line.trim()).some(line => visit(JSON.parse(line)));
    if (blocked.test(content) || decodedBlocked) throw new Error('Runtime metadata contains a blocked build-tool reference: ' + row.path);
    scannedMetadataFiles++;
  }
  return Object.freeze({ scannedMetadataFiles, observedBlockedToolMetadataReferences: 0, buildMetadataExcluded: true, actualWackExecuted: false });
}
