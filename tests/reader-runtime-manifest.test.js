import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('reader runtime candidate manifest records source-backed versions, settings, and unresolved asset pins', async () => {
  const manifest = JSON.parse(await fs.readFile(
    path.join(root, 'models', 'reader-runtime-candidates-2026-11-11.json'), 'utf8',
  ));
  const packageInfo = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));

  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.status, 'candidate-inventory; release pins pending');
  assert.equal(manifest.manifestId, 'reader-runtime-candidates-2026-11-11');
  assert.equal(manifest.recordedDate, '2026-11-11');
  assert.equal(manifest.target.operatingSystem, 'Windows 11 x64');
  assert.equal(manifest.target.node.version, packageInfo.engines.node);
  assert.equal(manifest.policy.runtimeDownloadsDuringRecognition, false);
  assert.equal(manifest.policy.sha256RequiredBeforeRelease, true);

  const localReaders = ['tesseract-js', 'tesseract-native', 'paddleocr', 'openocr'];
  for (const readerId of localReaders) {
    const reader = manifest.readers[readerId];
    assert.equal(reader.kind, 'local-reader', `${readerId} must be listed as a local reader`);
    assert.ok(reader.adapterPath, `${readerId} must identify its adapter`);
    assert.ok(Array.isArray(reader.settings), `${readerId} must list settings`);
    assert.ok(Array.isArray(reader.packages), `${readerId} must list package/runtime dependencies`);
    assert.ok(Array.isArray(reader.models), `${readerId} must list model or language assets`);
    assert.ok(reader.sources.length > 0, `${readerId} must retain source links`);
  }

  assert.equal(manifest.readers['tesseract-js'].packages.find((item) => item.name === 'tesseract.js').candidateVersion, '7.0.0');
  assert.equal(manifest.readers['tesseract-js'].packages.find((item) => item.name === 'tesseract.js-core').candidateVersion, '7.0.0');
  assert.equal(manifest.readers['tesseract-native'].packages.find((item) => item.name === 'tesseract').candidateVersion, '5.5.4');
  assert.equal(manifest.readers.paddleocr.packages.find((item) => item.name === 'paddleocr').candidateVersion, '3.7.0');
  assert.equal(manifest.readers.paddleocr.models.find((item) => item.role === 'text-detection').candidateName, 'PP-OCRv6_medium_det');
  assert.equal(manifest.readers.paddleocr.models.find((item) => item.role === 'text-recognition').candidateName, 'PP-OCRv6_medium_rec');
  assert.equal(manifest.readers.openocr.packages.find((item) => item.name === 'openocr-python').candidateVersion, '0.1.5');

  const allAssets = localReaders.flatMap((readerId) => manifest.readers[readerId].models);
  assert.ok(allAssets.length >= 6);
  for (const asset of allAssets) {
    assert.ok(asset.status, 'each asset must distinguish candidate/pending state');
    if (asset.status !== 'pinned-and-verified') assert.equal(asset.sha256, null);
  }
  assert.equal(manifest.readers.openocr.compatibilityStatus, 'unverified');
  assert.equal(manifest.readers.openocr.settings.find((item) => item.name === 'backend').value, 'onnx');
});


