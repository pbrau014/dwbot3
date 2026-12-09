import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPythonLogCandidateParser } from '../src/replay/python-log-candidate-parser.js';

const fixturePath = fileURLToPath(new URL('./fixtures/synthetic-route-r78/python.log', import.meta.url));
const bundledPython = fileURLToPath(new URL('../packaging/windows/dist/application-stage-final-candidate/python/python.exe', import.meta.url));

test('clearly synthetic python.log fixture maps supported fields without mislabeling Ship XP as Base XP', async () => {
  const logBytes = await fs.readFile(fixturePath);
  const pythonExecutable = process.env.DWBOT_TEST_PYTHON_EXECUTABLE || bundledPython;
  assert.ok(path.isAbsolute(pythonExecutable), 'The integration test requires an absolute Python executable path.');
  const parser = createPythonLogCandidateParser({ pythonExecutable });
  const parsed = await parser.parse({ logBytes, expectedArenaId: '987654321', sourcePath: 'python.log' });
  assert.equal(parsed.status, 'matched');
  assert.equal(parsed.matchCount, 1);
  assert.equal(parsed.source.sha256.length, 64);
  const byField = Object.fromEntries(parsed.fieldCandidates.map((candidate) => [candidate.fieldCode, candidate]));
  assert.equal(byField.damage.normalizedValue, 31000);
  assert.equal(byField.kills.normalizedValue, 2);
  assert.equal(byField.credits.normalizedValue, 99809);
  assert.equal(byField.ship_xp.normalizedValue, 9016);
  assert.equal(byField.freeXp.normalizedValue, 143);
  assert.equal(Object.hasOwn(byField, 'xp'), false);
  assert.equal(byField.ship_xp.sourcePath, 'data.economicCurrency[subtype=exp].amount');
});
