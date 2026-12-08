import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

const root = process.cwd();
const manifestPath = resolve(root, 'package-manifest.json');
if (!existsSync(manifestPath)) {
  console.error('package-manifest.json not found; run this from the extracted repository root.');
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const problems = [];
for (const [relativePath, expectedHash] of Object.entries(manifest.files ?? {})) {
  const absolute = resolve(root, relativePath);
  if (!absolute.startsWith(root + (process.platform === 'win32' ? '\\' : '/'))) {
    problems.push(`Path escapes root: ${relativePath}`);
    continue;
  }
  if (!existsSync(absolute)) {
    problems.push(`Missing: ${relativePath}`);
    continue;
  }
  const actual = createHash('sha256').update(readFileSync(absolute)).digest('hex');
  if (actual !== expectedHash) problems.push(`Hash mismatch: ${relativePath}`);
}
if (problems.length) {
  console.error('PACKAGE VERIFICATION FAILED:');
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
console.log(`PACKAGE VERIFIED: ${Object.keys(manifest.files ?? {}).length} files match SHA-256.`);
console.log('This verifies package files only; it does not verify your Git repository or application runtime.');
