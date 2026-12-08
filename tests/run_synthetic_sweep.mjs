import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateImageUpload } from '../src/domain/image-contract.js';
import { validateReplayUpload } from '../src/domain/replay-contract.js';

const testsRoot = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.join(testsRoot, 'synthetic_submissions');
const manifest = JSON.parse(await fs.readFile(path.join(fixtureRoot, 'manifest.json'), 'utf8'));
const rows = [];
for (const item of manifest.cases) {
  let actual = 'accept';
  try {
    const bytes = item.options.omitData ? undefined : await fs.readFile(path.join(fixtureRoot, item.dataFile));
    if (item.kind === 'image') validateImageUpload({ bytes, ...item.options });
    else if (item.kind === 'replay') validateReplayUpload({ bytes, ...item.options });
    else throw new Error(`Unsupported synthetic input kind: ${item.kind}`);
  } catch {
    actual = 'reject';
  }
  const passed = actual === item.expected;
  rows.push({ id: item.id, expected: item.expected, actual, status: passed ? 'PASS' : 'FAIL' });
}
for (const row of rows) console.log(`${row.status} ${row.id}: expected ${row.expected}, got ${row.actual}`);
const passed = rows.filter(row => row.status === 'PASS').length;
const failed = rows.length - passed;
console.log(`Synthetic sweep: ${passed}/${rows.length} passed; ${failed} failed.`);
assert.equal(failed, 0, `${failed} synthetic cases did not meet their expected validation result.`);
