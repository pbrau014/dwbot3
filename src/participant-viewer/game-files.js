import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { resolveLocalGameDirectory } from '../replay/local-replay-paths.js';
import { openInExplorer } from '../runtime/open-local-folder.js';

export async function openGameFileLocations({env=process.env,openFolder=openInExplorer}={}) {
  const root=await resolveLocalGameDirectory({env});
  const opened={replays:false,profile:false};
  if(!root || !path.isAbsolute(root) || /^[\\/]{2}/.test(root))return opened;
  const base=await realpath(root).catch(()=>null);
  if(!base || path.parse(base).root===base)return opened;
  for(const name of Object.keys(opened)){
    const folder=path.join(base,name);
    try {
      const info=await lstat(folder);
      if(!info.isDirectory() || info.isSymbolicLink() || await realpath(folder)!==folder)continue;
      await openFolder(folder);
      opened[name]=true;
    } catch { /* An unavailable location must not prevent opening the other one. */ }
  }
  return opened;
}
