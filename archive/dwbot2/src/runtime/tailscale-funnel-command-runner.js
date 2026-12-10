import { execFile } from 'node:child_process';

const START_ARGS = /^funnel,--bg,--https=443,http:\/\/127\.0\.0\.1:(?:4[2-9]\d{3}|5\d{4}|6[01]\d{3})$/;

export function createTailscaleFunnelCommandRunner({ execFileImpl = execFile } = {}) {
  if (typeof execFileImpl !== 'function') throw new Error('A process execution function is required.');
  return (executable, args) => new Promise((resolve, reject) => {
    const validStart = Array.isArray(args) && START_ARGS.test(args.join(','));
    const validStop = Array.isArray(args) && args.length === 3 && args[0] === 'funnel' && args[1] === '--https=443' && args[2] === 'off';
    if (executable !== 'tailscale.exe' || (!validStart && !validStop)) { reject(new Error('Unsupported Tailscale Funnel operation.')); return; }
    execFileImpl(executable, args, { timeout: 180_000, maxBuffer: 16 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) { reject(new Error('Tailscale Funnel command failed.')); return; }
      const host = typeof stdout === 'string' ? stdout.match(/https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net\b/i)?.[0] : null;
      resolve(Object.freeze({ ok: true, ...(host ? { publicUrl: host } : {}) }));
    });
  });
}
