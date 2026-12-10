import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(projectRoot, 'tests', 'beta-test-files.json');
const files = JSON.parse(await readFile(manifestPath, 'utf8'));
if (!Array.isArray(files) || files.length === 0 || files.some((file) => typeof file !== 'string' ||
    !/^tests\/[A-Za-z0-9._-]+\.test\.js$/.test(file))) {
  throw new Error('The beta test manifest must contain a nonempty list of test files inside tests/.');
}

const result = spawnSync(process.execPath, ['--test', ...files], {
  cwd: projectRoot,
  stdio: 'inherit',
  windowsHide: true,
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
