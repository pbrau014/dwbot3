import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {checkStage,requiredFiles} from '../scripts/check-communication-stage.mjs';

test('communication preflight checks the candidate, migration and every required file without building',async()=>{
  const commit='a'.repeat(40);
  const dir='src/persistence/migrations/';
  const files=[...new Set([...requiredFiles,...(await readdir(dir)).filter(name=>name.endsWith('.sql')).map(name=>dir+name)])];
  const manifest={packageKind:'windows-application-stage',fullInstallerBuilt:false,sourceRevision:{commitId:commit,worktreeDirty:false},
    databaseSchemaMigrationVersion:'0112',files:await Promise.all(files.map(async path=>({path,
      sha256:createHash('sha256').update(await readFile(path)).digest('hex')})))};
  const read=path=>path.endsWith('manifest.json')?JSON.stringify(manifest):readFile(path);
  const pin=JSON.parse(await readFile('packaging/windows/runtime-lock.json'));
  manifest.runtimes={node:'v'+pin.runtime.version,python:pin.replayParser.python.version};
  const hash=p=>manifest.files.find(row=>row.path===p).sha256;
  manifest.dependencies={runtimeLockSha256:hash('packaging/windows/runtime-lock.json'),packageLockSha256:hash('package-lock.json')};
  const migrations=files.filter(p=>p.startsWith(dir));
  const run=()=>checkStage('.',commit,read,readFile,()=>migrations);
  assert.equal(Object.keys((await run()).hashes).length,files.length);
  for(const path of ['src/replay/python/wows_ingestion.py','src/application/tournament-publication-worker.js',
    'src/participant-viewer/reader-match.js','src/scoring/round-input-mapping.js','src/setup/organizer-rulebooks.json']){
    const index=manifest.files.findIndex(row=>row.path===path);
    assert.ok(index>=0,path);
    const [previous]=manifest.files.splice(index,1);
    await assert.rejects(run(),/Missing or duplicate stage entry/);
    manifest.files.splice(index,0,previous);
  }
  migrations.push(dir+'0110_missing.sql');
  await assert.rejects(run(),/inventory/);
  migrations.pop();
  for(const key of ['node','python']){
    const version=manifest.runtimes[key];
    manifest.runtimes[key]='0.0.0';
    await assert.rejects(run(),/Runtime pin/);
    manifest.runtimes[key]=version;
  }
  manifest.dependencies.packageLockSha256='0'.repeat(64);
  await assert.rejects(run(),/Dependency lock/);
  manifest.dependencies.packageLockSha256=hash('package-lock.json');
  const old=manifest.files.find(row=>row.path.startsWith(dir+'0001_'));
  manifest.files.push(old);
  await assert.rejects(run(),/duplicate/);
  manifest.files.pop();
  const oldHash=old.sha256;
  old.sha256='0'.repeat(64);
  await assert.rejects(run(),/changed/);
  old.sha256=oldHash;
  await assert.rejects(checkStage('.','b'.repeat(40),read),/candidate/);
  await assert.rejects(checkStage('.',commit,read,()=>Buffer.from('different'),()=>migrations),/Source mismatch/);
  manifest.sourceRevision.worktreeDirty=true;
  await assert.rejects(run(),/Dirty/);
  manifest.sourceRevision.worktreeDirty=false;
  manifest.databaseSchemaMigrationVersion='0108';
  await assert.rejects(run(),/schema/);
  manifest.databaseSchemaMigrationVersion='0112';
  manifest.files[0].sha256='0'.repeat(64);
  await assert.rejects(run(),/changed/);
  manifest.files.shift();
  await assert.rejects(run(),/Missing/);
});
