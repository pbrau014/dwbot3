import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const requiredFiles=[
  'src/application/reader-messages.js','src/application/participant-read-only-gateway.js',
  'src/application/participant-tournament-chat.js','src/application/round-calculation.js',
  'src/application/participant-screenshot-evidence.js','src/persistence/migrations/0109_screenshot_receipt_aliases.sql',
  'src/persistence/migrations/0108_reader_messages.sql','src/persistence/participant-appeal-cases-repository.js',
  'src/runtime/communication-settings.js','src/runtime/communication-resume.js',
  'src/runtime/http-server.js','src/runtime/participant-read-only-gateway-server.js',
  'src/participant-viewer/browser-reader.html','src/participant-viewer/browser-transport.js',
  'src/participant-viewer/server.js','src/participant-viewer/viewer.html','src/participant-viewer/viewer.js',
  'src/persistence/runtime-store.js','src/runtime/publication-credential-runtime.js','src/persistence/submissions-repository.js',
  'src/ui/app.js','src/ui/admin-roster-view.js',
  'src/participant-viewer/log-score-extract.js','src/ui/pilot-setup.js'
];
export async function checkStage(root,commit,read=readFile,source=path=>execFileSync('git',['show',commit+':'+path])){
  const manifest=JSON.parse(await read(join(root,'application-stage-manifest.json'),'utf8'));
  if(!/^[a-f0-9]{40}$/.test(commit??'')||manifest.sourceRevision?.commitId!==commit||
    manifest.packageKind!=='windows-application-stage'||manifest.fullInstallerBuilt!==false||
    !/^\d{4}$/.test(manifest.databaseSchemaMigrationVersion)||Number(manifest.databaseSchemaMigrationVersion)<109)
    throw Error('Wrong candidate or obsolete schema');
  const hashes={};
  for(const path of requiredFiles){
    const entries=manifest.files.filter(row=>row.path===path);
    const bytes=await read(join(root,path));
    const hash=createHash('sha256').update(bytes).digest('hex');
    const normalize=b=>b.toString('utf8').replaceAll('\r\n','\n');
    if(normalize(bytes)!==normalize(await source(path)))throw Error('Source mismatch '+path);
    if(entries.length!==1||entries[0].sha256!==hash)throw Error('Missing, duplicate or changed stage entry '+path);
    hashes[path]=hash;
  }
  return {commit,dirty:manifest.sourceRevision.worktreeDirty,schema:manifest.databaseSchemaMigrationVersion,hashes};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [root,commit]=process.argv.slice(2);
  if(!root||!commit)throw Error('Provide the stage directory and full verified commit SHA');
  console.log(JSON.stringify(await checkStage(resolve(root),commit)));
}
