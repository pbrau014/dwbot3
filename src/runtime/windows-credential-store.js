import { spawn as nodeSpawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createCredentialAccountContextValidator,
  createWindowsAccountContextInspector,
} from './windows-account-context.js';

const CREDENTIAL_NAMES = new Set([
  'discord-bot-token',
  'dwbot-discord-token-verification',
  'ocr-space-api-key',
  'azure-document-intelligence-key',
  'participant-feed-publisher-token',
  'participant-operation-relay-token',
  'discord-replay-intake-webhook-url',
  'participant-snapshot-signing-private-key',
  'cloudflare-tunnel-token',
]);
const MAX_SECRET_LENGTH = 1200;
const HELPER_TIMEOUT_MS = 15000;
const MAX_HELPER_OUTPUT_BYTES = 16384;
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultHelperPath = path.join(moduleDirectory, 'windows-credential-helper.ps1');

function assertCredentialName(name) {
  if (typeof name !== 'string' || (!CREDENTIAL_NAMES.has(name) && !/^participant-snapshot-sequence-[A-Z0-9][A-Z0-9_-]{0,39}$/.test(name))) {
    throw new Error('A recognized DWBOT credential name is required.');
  }
}
function assertSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 1 || secret.length > MAX_SECRET_LENGTH) {
    throw new Error('Credential value must be a non-empty string within the Windows Credential Manager maximum length.');
  }
}
function createPowerShellPath(systemRoot) {
  const root = typeof systemRoot === 'string' && systemRoot.trim() ? systemRoot : 'C:\\Windows';
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}
function runPowerShellRequest({ payload, spawnProcess, helperPath, systemRoot, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const command = createPowerShellPath(systemRoot);
    let child;
    try {
      child = spawnProcess(command, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helperPath], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      reject(new Error('Windows Credential Manager helper could not be started.'));
      return;
    }
    let stdout = '';
    let stdoutBytes = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(new Error('Windows Credential Manager request timed out.'));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_HELPER_OUTPUT_BYTES) {
        try { child.kill(); } catch {}
        finish(new Error('Windows Credential Manager returned an oversized response.'));
        return;
      }
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', () => {});
    child.stdin.on('error', () => {});
    child.once('error', () => finish(new Error('Windows Credential Manager helper could not be started.')));
    child.once('close', (code) => {
      if (settled) return;
      let response;
      try { response = JSON.parse(stdout.trim()); } catch {
        finish(new Error('Windows Credential Manager returned an invalid response.'));
        return;
      }
      if (!response || typeof response.ok !== 'boolean') {
        finish(new Error('Windows Credential Manager returned an invalid response.'));
        return;
      }
      if (!response.ok || code !== 0) {
        const error = new Error('Windows Credential Manager operation failed.');
        error.code = 'credential_manager_operation_failed';
        finish(error);
        return;
      }
      finish(null, response);
    });

    try {
      child.stdin.end(JSON.stringify(payload), 'utf8');
    } catch {
      try { child.kill(); } catch {}
      finish(new Error('Windows Credential Manager request could not be sent.'));
    }
  });
}

/** Windows-only secret storage; values travel to the helper over stdin and are never placed in arguments, env, files, or logs. */
export function createWindowsCredentialStore({
  platform = process.platform,
  spawnProcess = nodeSpawn,
  helperPath = defaultHelperPath,
  systemRoot = process.env.SystemRoot,
  timeoutMs = HELPER_TIMEOUT_MS,
} = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
    throw new Error('Credential helper timeout must be between 1000 and 60000 milliseconds.');
  }
  async function invoke(action, name, secret) {
    if (platform !== 'win32') throw new Error('DWBOT credential storage requires Windows Credential Manager.');
    assertCredentialName(name);
    if (action === 'set') assertSecret(secret);
    return runPowerShellRequest({
      payload: { action, key: name, ...(action === 'set' ? { secret } : {}) },
      spawnProcess, helperPath, systemRoot, timeoutMs,
    });
  }
  return Object.freeze({
    async get(name) {
      const response = await invoke('get', name);
      if (response.secretBase64 === null || response.secretBase64 === undefined) return null;
      if (typeof response.secretBase64 !== 'string' ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(response.secretBase64)) {
        throw new Error('Windows Credential Manager returned an invalid credential payload.');
      }
      return Buffer.from(response.secretBase64, 'base64').toString('utf8');
    },
    async has(name) {
      const response = await invoke('exists', name);
      if (typeof response.present !== 'boolean') throw new Error('Windows Credential Manager returned an invalid presence response.');
      return response.present;
    },
    async set(name, secret) {
      await invoke('set', name, secret);
      return true;
    },
    async delete(name) {
      await invoke('delete', name);
      return true;
    },
  });
}


const PROVIDER_CREDENTIAL_NAMES = Object.freeze({
  'ocr-space': 'ocr-space-api-key',
  'azure-document-intelligence': 'azure-document-intelligence-key',
  'cloudflare-tunnel': 'cloudflare-tunnel-token',
});

/** Reads supported provider secrets once at startup and exposes the registry interface. */
export async function loadProviderCredentialSnapshot({
  store = createWindowsCredentialStore(),
  accountContextInspector = createWindowsAccountContextInspector(),
} = {}) {
  const credentials = new Map();
  let validateCloudflareContext = async () => false;
  try {
    for (const [providerId, credentialName] of Object.entries(PROVIDER_CREDENTIAL_NAMES)) {
      const value = await store.get(credentialName);
      if (value !== null && value !== undefined && (typeof value !== 'string' || value.length > MAX_SECRET_LENGTH)) {
        throw new Error('Stored provider credential has an invalid value.');
      }
      if (typeof value === 'string' && value.length > 0) credentials.set(providerId, value);
    }
    if (credentials.has('cloudflare-tunnel') && typeof accountContextInspector?.inspect === 'function') {
      let context;
      try { context = await accountContextInspector.inspect(); } catch {}
      validateCloudflareContext = createCredentialAccountContextValidator({
        inspector: accountContextInspector,
        expectedContext: context,
      });
    }
  } catch {
    credentials.clear();
    throw new Error('Protected provider credentials could not be loaded.');
  }
  return Object.freeze({
    hasCredential(providerId) { return typeof credentials.get(providerId) === 'string'; },
    getCredential(providerId) { return credentials.get(providerId) ?? null; },
    validateCredentialContext() { return validateCloudflareContext(); },
    clear() {
      credentials.clear();
      validateCloudflareContext = async () => false;
    },
  });
}
