import { createHash, timingSafeEqual } from 'node:crypto';
import { execFile as defaultExecFile } from 'node:child_process';
import path from 'node:path';

const ACCOUNT_SID_PATTERN = /\bS-\d-(?:\d+-){1,14}\d+\b/g;
const MAX_OUTPUT_BYTES = 2_048;

function digestAccountSid(value) {
  return createHash('sha256').update(value, 'utf8').digest();
}

function equalFingerprint(left, right) {
  if (!Buffer.isBuffer(left) || !Buffer.isBuffer(right) || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function createWindowsAccountContextInspector({
  platform = process.platform,
  systemRoot = process.env.SystemRoot || process.env.WINDIR,
  execFileImpl = defaultExecFile,
  timeoutMs = 2_000,
} = {}) {
  if (typeof platform !== 'string' || typeof execFileImpl !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 10_000) {
    throw new TypeError('Windows account context inspection configuration is invalid.');
  }

  async function inspect() {
    if (platform !== 'win32' || typeof systemRoot !== 'string' || !path.win32.isAbsolute(systemRoot)) {
      return Object.freeze({ status: 'unavailable' });
    }
    const executable = path.win32.join(systemRoot, 'System32', 'whoami.exe');
    let output;
    try {
      output = await new Promise((resolve, reject) => {
        execFileImpl(executable, ['/user', '/fo', 'list'], {
          encoding: 'utf8',
          timeout: timeoutMs,
          maxBuffer: MAX_OUTPUT_BYTES,
          windowsHide: true,
          env: { SystemRoot: systemRoot, WINDIR: systemRoot },
        }, (error, stdout) => {
          if (error) reject(error);
          else resolve(stdout);
        });
      });
    } catch {
      return Object.freeze({ status: 'unavailable' });
    }
    if (typeof output !== 'string' || Buffer.byteLength(output, 'utf8') > MAX_OUTPUT_BYTES) {
      return Object.freeze({ status: 'unavailable' });
    }
    const identifiers = output.match(ACCOUNT_SID_PATTERN) || [];
    if (identifiers.length !== 1) return Object.freeze({ status: 'unavailable' });
    return Object.freeze({ status: 'verified', fingerprint: digestAccountSid(identifiers[0]) });
  }

  return Object.freeze({ inspect });
}

export function createCredentialAccountContextValidator({
  inspector,
  expectedContext,
} = {}) {
  if (typeof inspector?.inspect !== 'function' ||
      expectedContext?.status !== 'verified' || !Buffer.isBuffer(expectedContext.fingerprint)) {
    return async () => false;
  }
  const expectedFingerprint = Buffer.from(expectedContext.fingerprint);
  return async () => {
    let current;
    try { current = await inspector.inspect(); } catch { return false; }
    return current?.status === 'verified' && equalFingerprint(expectedFingerprint, current.fingerprint);
  };
}
