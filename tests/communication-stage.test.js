import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {checkStage,requiredFiles} from '../scripts/check-communication-stage.mjs';

test('communication preflight checks the candidate, migration and every required file without building',async()=>{
  const commit='a'.repeat(40);
  const manifest={packageKind:'windows-application-stage',fullInstallerBuilt:false,sourceRevision:{commitId:commit,worktreeDirty:false},
    databaseSchemaMigrationVersion:'0109',files:await Promise.all(requiredFiles.map(async path=>({path,
      sha256:createHash('sha256').update(await readFile(path)).digest('hex')})))};
  const read=path=>path.endsWith('manifest.json')?JSON.stringify(manifest):readFile(path);
  const run=()=>checkStage('.',commit,read,readFile);
  assert.equal(Object.keys((await run()).hashes).length,requiredFiles.length);
  await assert.rejects(checkStage('.','b'.repeat(40),read),/candidate/);
  manifest.sourceRevision.worktreeDirty=true;
  await assert.rejects(checkStage('.',commit,read,()=>Buffer.from('different')),/Source mismatch/);
  manifest.sourceRevision.worktreeDirty=false;
  manifest.databaseSchemaMigrationVersion='0108';
  await assert.rejects(run(),/schema/);
  manifest.databaseSchemaMigrationVersion='0109';
  manifest.files[0].sha256='0'.repeat(64);
  await assert.rejects(run(),/changed/);
  manifest.files.shift();
  await assert.rejects(run(),/Missing/);
});
