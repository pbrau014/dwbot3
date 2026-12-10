import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertSyntheticTestDataDirectory } from '../src/runtime/synthetic-test-mode.js';

test('normal DWBOT startup does not require or select synthetic data', () => {
  assert.equal(assertSyntheticTestDataDirectory({ env: {} }), null);
});

test('synthetic mode requires an existing, dedicated folder under the temporary root', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dwbot-synthetic-mode-'));
  try {
    const localAppData = path.join(root, 'profile');
    const candidate = path.join(root, 'simulation');
    fs.mkdirSync(localAppData);
    fs.mkdirSync(candidate);
    assert.throws(() => assertSyntheticTestDataDirectory({ env: { DWBOT_TEST_MODE: '1' }, temporaryDirectory: root,
      homeDirectory: root }), /DWBOT_DATA_DIR/);
    assert.equal(assertSyntheticTestDataDirectory({ env: { DWBOT_TEST_MODE: '1', DWBOT_DATA_DIR: candidate,
      LOCALAPPDATA: localAppData }, temporaryDirectory: root }), candidate);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('synthetic mode rejects the real data directory, its descendants, and paths outside temp', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dwbot-synthetic-mode-'));
  const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dwbot-synthetic-outside-'));
  const home = path.join(root, 'home');
  const localAppData = path.join(home, 'AppData', 'Local');
  const normalData = path.join(localAppData, 'DWBOT', 'data');
  const outside = path.join(outsideRoot, 'Documents', 'dwbot-simulation');
  fs.mkdirSync(normalData, { recursive: true });
  fs.mkdirSync(path.join(normalData, 'nested'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  try {
    const invoke = (candidate) => assertSyntheticTestDataDirectory({ env: {
      DWBOT_TEST_MODE: '1', DWBOT_DATA_DIR: candidate, LOCALAPPDATA: localAppData,
    }, temporaryDirectory: root, homeDirectory: home });
    assert.throws(() => invoke(normalData), /must not overlap/);
    assert.throws(() => invoke(path.join(normalData, 'nested')), /must not overlap/);
    assert.throws(() => invoke(outside), /inside a dedicated folder/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outsideRoot, { recursive: true, force: true });
  }
});

test('synthetic mode rejects a temp-folder junction that resolves into real data', { skip: process.platform !== 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dwbot-synthetic-junction-'));
  const localAppData = path.join(root, 'profile', 'AppData', 'Local');
  const normalData = path.join(localAppData, 'DWBOT', 'data');
  const alias = path.join(root, 'simulation-alias');
  fs.mkdirSync(normalData, { recursive: true });
  try {
    fs.symlinkSync(normalData, alias, 'junction');
    assert.throws(() => assertSyntheticTestDataDirectory({ env: {
      DWBOT_TEST_MODE: '1', DWBOT_DATA_DIR: alias, LOCALAPPDATA: localAppData,
    }, temporaryDirectory: root }), /must not overlap/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
