import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const requiredFiles=[
  'scripts/participant-viewer-package.js',
  'package-lock.json',
  'package.json',
  'packaging/windows/runtime-lock.json',
  'src/application/organizer-log-evidence.js',
  'src/application/organizer-setup-prerequisites.js',
  'src/application/participant-gateway-route-readiness.js',
  'src/application/participant-log-score-intake.js',
  'src/application/participant-manual-reward-claim-review.js',
  'src/application/participant-read-only-gateway.js',
  'src/application/participant-replay-delivery.js',
  'src/application/participant-screenshot-evidence.js',
  'src/application/participant-tournament-chat.js',
  'src/application/participant-tunnel-control.js',
  'src/application/participant-viewer-package-export.js',
  'src/application/pilot-setup.js',
  'src/application/public-tournament-projection.js',
  'src/application/reader-messages.js',
  'src/application/replay-submissions.js',
  'src/application/round-calculation.js',
  'src/application/submission-evidence.js',
  'src/domain/communication-mode.js',
  'src/domain/participant-endpoint.js',
  'src/participant-viewer/browser-reader.html',
  'src/participant-viewer/browser-transport.js',
  'src/participant-viewer/evidence-recovery.js',
  'src/participant-viewer/log-score-extract.js', 'src/participant-viewer/reader-values.js',
  'src/participant-viewer/reader-recovery.js',
  'src/participant-viewer/server.js',
  'src/participant-viewer/viewer.css',
  'src/participant-viewer/viewer.html',
  'src/participant-viewer/viewer.js',
  'src/persistence/atomic-file.js',
  'src/persistence/database.js',
  'src/persistence/event-games-repository.js',
  'src/persistence/events-repository.js',
  'src/persistence/migrations/0108_reader_messages.sql',
  'src/persistence/migrations/0109_screenshot_receipt_aliases.sql',
  'src/persistence/migrations/0110_reader_publication.sql',
  'src/persistence/participant-action-receipts-repository.js',
  'src/persistence/participant-appeal-cases-repository.js',
  'src/persistence/participant-manual-metric-claims-repository.js',
  'src/persistence/participant-manual-reward-claims-repository.js',
  'src/persistence/participant-replay-delivery-repository.js',
  'src/persistence/replay-artifacts-repository.js',
  'src/persistence/runtime-store.js',
  'src/persistence/submissions-repository.js',
  'src/replay/post-match-watcher.js',
  'src/replay/replay-artifact-storage.js',
  'src/runtime/communication-resume.js',
  'src/runtime/communication-settings.js',
  'src/runtime/http-server.js',
  'src/runtime/participant-read-only-gateway-server.js',
  'src/runtime/publication-credential-runtime.js',
  'src/runtime/tailscale-availability-checker.js',
  'src/ui/admin-correction-targets.js',
  'src/ui/admin-manual-claim-review-view.js',
  'src/ui/admin-roster-view.js',
  'src/ui/app.js',
  'src/ui/index.html',
  'src/ui/pilot-setup.js',
  'src/ui/submission-evidence-view.js',
];
export async function checkStage(root,commit,read=readFile,source=path=>execFileSync('git',['show',commit+':'+path]),
  listMigrations=()=>execFileSync('git',['ls-tree','-r','--name-only',commit,'--','src/persistence/migrations'],{encoding:'utf8'}).trim().split(/\r?\n/).filter(p=>p.endsWith('.sql'))){
  const manifest=JSON.parse(await read(join(root,'application-stage-manifest.json'),'utf8'));
  if(!/^[a-f0-9]{40}$/.test(commit??'')||manifest.sourceRevision?.commitId!==commit||
    manifest.packageKind!=='windows-application-stage'||manifest.fullInstallerBuilt!==false||
    !/^\d{4}$/.test(manifest.databaseSchemaMigrationVersion)||Number(manifest.databaseSchemaMigrationVersion)<110)
    throw Error('Wrong candidate or obsolete schema');
  if(manifest.sourceRevision.worktreeDirty!==false)throw Error('Dirty or unknown worktree state');
  if(!Array.isArray(manifest.files))throw Error('Missing file manifest');
  const migrations=manifest.files.map(row=>row.path).filter(path=>/^src\/persistence\/migrations\//i.test(path)).sort();
  if(migrations.length!==Number(manifest.databaseSchemaMigrationVersion)||migrations.some((path,i)=>
    !/^src\/persistence\/migrations\/\d{4}_[a-zA-Z0-9_-]+\.sql$/.test(path)||
    !path.startsWith('src/persistence/migrations/'+String(i+1).padStart(4,'0')+'_')))
    throw Error('Missing, duplicate or out-of-order migration in stage manifest');
  if(JSON.stringify(migrations)!==JSON.stringify([...(await listMigrations())].sort()))
    throw Error('Migration inventory does not match candidate');
  const hashes={};
  for(const path of new Set([...requiredFiles,...migrations])){
    const entries=manifest.files.filter(row=>row.path===path);
    if(entries.length!==1)throw Error('Missing or duplicate stage entry '+path);
    const bytes=await read(join(root,path));
    const hash=createHash('sha256').update(bytes).digest('hex');
    const normalize=b=>b.toString('utf8').replaceAll('\r\n','\n');
    if(normalize(bytes)!==normalize(await source(path)))throw Error('Source mismatch '+path);
    if(entries[0].sha256!==hash)throw Error('Missing, duplicate or changed stage entry '+path);
    if(path==='packaging/windows/runtime-lock.json'){
      const pin=JSON.parse(bytes);
      if(!pin.runtime?.version||!pin.replayParser?.python?.version||
        ![pin.runtime.version,'v'+pin.runtime.version].includes(manifest.runtimes?.node)||
        manifest.runtimes?.python!==pin.replayParser.python.version)throw Error('Runtime pin mismatch');
    }
    hashes[path]=hash;
  }
  if(manifest.dependencies?.runtimeLockSha256!==hashes['packaging/windows/runtime-lock.json']||
    manifest.dependencies?.packageLockSha256!==hashes['package-lock.json'])throw Error('Dependency lock mismatch');
  return {commit,dirty:manifest.sourceRevision.worktreeDirty,schema:manifest.databaseSchemaMigrationVersion,hashes};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [root,commit]=process.argv.slice(2);
  if(!root||!commit)throw Error('Provide the stage directory and full verified commit SHA');
  console.log(JSON.stringify(await checkStage(resolve(root),commit)));
}
