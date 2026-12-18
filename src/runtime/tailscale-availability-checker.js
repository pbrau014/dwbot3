import { execFile } from 'node:child_process';
import path from 'node:path';

function normalizedInstallPaths(values) {
  if (!Array.isArray(values) || values.length < 1 || values.some((value) => typeof value !== 'string' || !path.win32.isAbsolute(value))) {
    throw new Error('Tailscale install-path configuration is invalid.');
  }
  return [...new Set(values.map((value) => path.win32.resolve(value, 'Tailscale', 'tailscale.exe').toLowerCase()))];
}

export function createTailscaleAvailabilityChecker({
  execFileImpl = execFile,
  systemRoot = process.env.SystemRoot || 'C:\\Windows',
  programFilesRoots = [process.env.ProgramFiles || 'C:\\Program Files', process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'],
} = {}) {
  if (typeof execFileImpl !== 'function' || typeof systemRoot !== 'string' || !path.win32.isAbsolute(systemRoot)) {
    throw new Error('Tailscale availability-check configuration is invalid.');
  }
  const expectedPaths = normalizedInstallPaths(programFilesRoots);
  const whereExe = path.win32.join(path.win32.resolve(systemRoot), 'System32', 'where.exe');

  return ({discover=false}={}) => new Promise((resolve) => {
    execFileImpl(whereExe, ['tailscale.exe'], { timeout: 5_000, maxBuffer: 4_096, windowsHide: true }, (error, stdout) => {
      if (error) {
        resolve(Object.freeze({ status: error.code === 1 ? 'not_found' : 'unavailable' }));
        return;
      }
      const found = typeof stdout === 'string' && stdout.split(/\r?\n/).find((line) => {
        const candidate = line.trim();
        return path.win32.isAbsolute(candidate) && expectedPaths.includes(path.win32.resolve(candidate).toLowerCase());
      });
      if(found && discover){
        const executable=path.win32.resolve(found.trim());
        const query=args=>new Promise(done=>execFileImpl(executable,args,
          {timeout:5000,maxBuffer:1024*1024,windowsHide:true},(err,text)=>{
            try{done(err?null:JSON.parse(text));}catch{done(null);}
          }));
        Promise.all([query(['status','--json']),query(['serve','status','--json'])])
          .then(([state,serve])=>resolve({status:'installed',...localRoute(state,serve)}))
          .catch(()=>resolve({status:'installed'}));
        return;
      }
      resolve(Object.freeze({ status: found ? 'installed' : 'unavailable' }));
    });
  });
}

function localRoute(state,serve){
  if(state?.BackendState!=='Running'||state.Self?.Online!==true)return {};
  const name=state.Self.DNSName;
  if(typeof name!=='string')return {};
  const host=name.toLowerCase().replace(/\.$/,'');
  if(host.length>253||!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net$/.test(host))return {};
  const route=host+':443';
  const proxy=serve?.Web?.[route]?.Handlers?.['/']?.Proxy;
  const serving=serve?.TCP?.['443']?.HTTPS===true&&typeof proxy==='string'&&/^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}\/?$/.test(proxy);
  return {suggestedUrl:'https://'+host,routeState:serving?
    (serve?.AllowFunnel?.[route]===true?'funnel_configured':'serve_only'):'unverified'};
}
