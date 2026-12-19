import { spawn } from 'node:child_process';
import path from 'node:path';

export function openInExplorer(directory) {
  if (process.platform !== 'win32' || !/^[A-Za-z]:[\\/]/.test(directory)) throw new Error('Local Windows folder required');
  return new Promise((resolve,reject)=>{
    const child=spawn(path.join(process.env.SystemRoot || 'C:\\Windows','explorer.exe'),[directory],
      {shell:false,windowsHide:true,stdio:'ignore'});
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve();});
  });
}
