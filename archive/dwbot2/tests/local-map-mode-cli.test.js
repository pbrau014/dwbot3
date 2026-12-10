import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readLocalMapModeConfiguration } from '../src/runtime/local-map-mode-cli.js';

function configJson(overrides = {}) {
  return JSON.stringify({
    schemaVersion: 1,
    readerVersion: '6.0.1',
    modelVersion: 'local-test-model',
    languages: ['eng'],
    langPath: '../models/tesseract',
    workerOptions: { corePath: '../node_modules/tesseract.js-core', workerPath: '../node_modules/tesseract.js/src/worker-script/node/index.js', gzip: false },
    mapLabels: ['Map Alpha'],
    modeLabels: ['Random Battle'],
    ...overrides,
  });
}

test('resolves relative local OCR assets from the config file location', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-map-mode-config-'));
  try {
    const configDir = path.join(root, 'config');
    await fs.mkdir(configDir);
    const configPath = path.join(configDir, 'map-mode.json');
    await fs.writeFile(configPath, configJson());
    const config = await readLocalMapModeConfiguration(configPath);
    assert.equal(config.langPath.toLowerCase(), path.resolve(configDir, '../models/tesseract').toLowerCase());
    assert.equal(config.workerOptions.corePath.toLowerCase(), path.resolve(configDir, '../node_modules/tesseract.js-core').toLowerCase());
    assert.equal(config.workerOptions.workerPath.toLowerCase(), path.resolve(configDir, '../node_modules/tesseract.js/src/worker-script/node/index.js').toLowerCase());
    assert.equal(config.workerOptions.gzip, false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('rejects provider URLs for all OCR runtime assets', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-map-mode-config-'));
  try {
    const configPath = path.join(root, 'map-mode.json');
    await fs.writeFile(configPath, configJson({ langPath: 'https://example.invalid/eng.traineddata' }));
    await assert.rejects(() => readLocalMapModeConfiguration(configPath), /configuration is invalid/i);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});