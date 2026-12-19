import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { openInExplorer } from './open-local-folder.js';

// Resolve the same fixed folder as the post-match watcher. Never create an
// archive, accept a path from the browser, or follow an archive junction.
export async function openReplayArchive(dataDir,openFolder=openInExplorer) {
  const base=await realpath(dataDir);
  const folder=path.join(base,'archived_replays');
  let stat;
  try {stat=await lstat(folder);}
  catch (error) {
    if(error.code==='ENOENT')return {opened:false,reason:'archive_missing'};
    throw error;
  }
  if(!stat.isDirectory() || stat.isSymbolicLink() || await realpath(folder)!==folder) {
    return {opened:false,reason:'archive_unavailable'};
  }
  await openFolder(folder);
  return {opened:true};
}
