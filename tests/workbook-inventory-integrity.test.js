import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Static source reconciliation; the existing scorer parity tests remain independent.
test('pinned formula inventory matches every stored OOXML cell and formula attribute', () => {
  const verifier = fileURLToPath(new URL('./helpers/verify-workbook-inventory.py', import.meta.url));
  const executable = process.env.DWBOT_TEST_PYTHON_EXECUTABLE || 'python';
  const result = spawnSync(executable, [verifier], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [
    { name: 'Intro', cells: 20, formulas: 0 },
    { name: 'Event1-Damage', cells: 304, formulas: 20 },
    { name: 'Event2-Kills', cells: 304, formulas: 29 },
    { name: 'Event3-Race', cells: 316, formulas: 39 },
    { name: 'Event4-GrandYolo', cells: 439, formulas: 29 },
    { name: 'Tourney Totals', cells: 83, formulas: 74 },
  ]);
});
