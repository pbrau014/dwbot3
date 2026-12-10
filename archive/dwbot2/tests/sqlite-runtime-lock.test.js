import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(fs.readFileSync(path.join(repoRoot, 'packaging', 'windows', 'runtime-lock.json'), 'utf8'));
const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const packageLock = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'));
const nvmrc = fs.readFileSync(path.join(repoRoot, '.nvmrc'), 'utf8').trim();

test('SQLite development runtime lock matches the package pin and active runtime major', () => {
  assert.equal(lock.runtime.version, '26.15.0');
  assert.equal(lock.runtime.version, packageJson.engines.node);
  assert.equal(lock.runtime.version, packageLock.packages[''].engines.node);
  assert.equal(lock.runtime.version, nvmrc);
  assert.equal(process.versions.node.split('.')[0], lock.runtime.version.split('.')[0]);
  assert.equal(lock.sqlite.library, 'node:sqlite');
  assert.equal(lock.sqlite.api, 'DatabaseSync');
  assert.match(lock.sqlite.engineVersion, /^\d+\.\d+\.\d+$/);
  assert.match(process.versions.sqlite, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.sqlite.apiStability, '1.2 release candidate');
  assert.match(lock.runtime.sha256FromOfficialSignedShasums, /^[a-f0-9]{64}$/);
  assert.equal(lock.runtime.locallyDownloaded, false);
  assert.equal(lock.runtime.runtimeArtifactBuilt, false);
  assert.equal(lock.runtime.officialShasumsSignatureIndependentlyVerified, true);
  assert.equal(lock.replayParser.python.pythonExeSha256, 'd4e19e9a33268fb0ce575a24ab2d4b85972524f1933df008a6befc14dce19fbd');
  assert.equal(lock.runtime.archiveSha256FromOfficialSignedShasums, '879421a4c4fc4c77a55c8e12ac1e1dadb3c4d4a52292d89d86a853468ba97f53');
  assert.match(lock.source.sqliteReleaseHistory, /^https:\/\/www\.sqlite\.org\//);
});


