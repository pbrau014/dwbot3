import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createWindowsCredentialStore } from '../src/runtime/windows-credential-store.js';

test('stores and retrieves a permitted credential through stdin without placing its value in process arguments', async () => {
  const calls = [];
  const spawnProcess = (command, args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    let stdin = '';
    child.stdin.setEncoding('utf8');
    child.stdin.on('data', (chunk) => { stdin += chunk; });
    child.stdin.on('end', () => {
      calls.push({ command, args, options, stdin });
      queueMicrotask(() => {
        child.stdout.end(JSON.stringify({ ok: true, secretBase64: Buffer.from('synthetic-secret', 'utf8').toString('base64') }));
        child.emit('close', 0, null);
      });
    });
    return child;
  };
  const store = createWindowsCredentialStore({ platform: 'win32', spawnProcess, helperPath: 'C:\\safe\\credential-helper.ps1' });

  await store.set('ocr-space-api-key', 'synthetic-secret');
  const value = await store.get('ocr-space-api-key');

  assert.equal(value, 'synthetic-secret');
  assert.equal(calls.length, 2);
  assert.ok(calls[0].command.toLowerCase().endsWith('\\system32\\windowspowershell\\v1.0\\powershell.exe'));
  assert.deepEqual(calls[0].args.slice(0, 6), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']);
  assert.equal(calls[0].args.includes('synthetic-secret'), false);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(JSON.parse(calls[0].stdin).secret, 'synthetic-secret');
  assert.deepEqual(calls[0].options.stdio, ['pipe', 'pipe', 'pipe']);
});

test('rejects unknown credential names before launching the helper', async () => {
  let launches = 0;
  const store = createWindowsCredentialStore({
    platform: 'win32',
    spawnProcess: () => { launches += 1; throw new Error('unexpected launch'); },
  });
  await assert.rejects(store.get('arbitrary-value'), /credential name/i);
  assert.equal(launches, 0);
});

test('permits only event-scoped signed update sequence counters in protected storage', async () => {
  const calls = [];
  const spawnProcess = (command, args, options) => {
    const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    let input = ''; child.stdin.setEncoding('utf8'); child.stdin.on('data', chunk => { input += chunk; });
    child.stdin.on('end', () => { calls.push(JSON.parse(input)); queueMicrotask(() => { child.stdout.end(JSON.stringify({ ok: true, secretBase64: null })); child.emit('close', 0, null); }); });
    return child;
  };
  const store = createWindowsCredentialStore({ platform: 'win32', spawnProcess, helperPath: 'C:\\safe\\credential-helper.ps1' });
  await store.get('participant-snapshot-sequence-PILOT_1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].key, 'participant-snapshot-sequence-PILOT_1');
  let launches = 0;
  const restrictive = createWindowsCredentialStore({ platform: 'win32', spawnProcess: () => { launches += 1; throw new Error('unexpected launch'); } });
  await assert.rejects(restrictive.get('participant-snapshot-sequence-'), /credential name/i);
  await assert.rejects(restrictive.get('participant-snapshot-sequence-PILOT_1-extra?'), /credential name/i);
  assert.equal(launches, 0);
});

test('rejects oversized credential values before launching the helper', async () => {
  let launches = 0;
  const store = createWindowsCredentialStore({
    platform: 'win32',
    spawnProcess: () => { launches += 1; throw new Error('unexpected launch'); },
  });
  await assert.rejects(store.set('discord-bot-token', 'x'.repeat(2501)), /maximum length/i);
  assert.equal(launches, 0);
});

test('does not fall back to file or environment storage off Windows', async () => {
  let launches = 0;
  const store = createWindowsCredentialStore({
    platform: 'linux',
    spawnProcess: () => { launches += 1; throw new Error('unexpected launch'); },
  });
  await assert.rejects(store.get('discord-bot-token'), /Windows Credential Manager/i);
  assert.equal(launches, 0);
});

test('loads only supported provider credentials into an in-memory registry view', async () => {
  const reads = [];
  const view = await import('../src/runtime/windows-credential-store.js').then(({ loadProviderCredentialSnapshot }) =>
    loadProviderCredentialSnapshot({
      store: { async get(name) { reads.push(name); return name + '-synthetic'; } },
      accountContextInspector: { async inspect() { return { status: 'unavailable' }; } },
    }),
  );
  assert.deepEqual(reads.sort(), ['azure-document-intelligence-key', 'cloudflare-tunnel-token', 'ocr-space-api-key']);
  assert.equal(view.hasCredential('ocr-space'), true);
  assert.equal(await view.getCredential('azure-document-intelligence'), 'azure-document-intelligence-key-synthetic');
  assert.equal(await view.getCredential('cloudflare-tunnel'), 'cloudflare-tunnel-token-synthetic');
  assert.equal(view.hasCredential('unknown-provider'), false);
  assert.equal(await view.getCredential('unknown-provider'), null);
  view.clear();
  assert.equal(view.hasCredential('ocr-space'), false);
});

test('plaintext backup policy rejects a retired backup-encryption credential', async () => {
  const store=createWindowsCredentialStore({platform:'win32',spawnProcess(){throw new Error('must not launch credential helper');}});
  await assert.rejects(store.set('dwbot-backup-encryption-key','synthetic-32-byte-key'),/recognized DWBOT credential/i);
});

test('accepts the separate participant-operation relay credential through the protected store', async () => {
  const requests = [];
  const spawnProcess = (_command, args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    let input = '';
    child.stdin.setEncoding('utf8'); child.stdin.on('data', (chunk) => { input += chunk; });
    child.stdin.on('end', () => {
      requests.push({ args, options, input });
      queueMicrotask(() => { child.stdout.end('{"ok":true}'); child.emit('close', 0, null); });
    });
    return child;
  };
  const store = createWindowsCredentialStore({ platform: 'win32', spawnProcess });
  await store.set('participant-operation-relay-token', 'synthetic-relay-secret');
  assert.equal(JSON.parse(requests[0].input).key, 'participant-operation-relay-token');
  assert.equal(JSON.parse(requests[0].input).secret, 'synthetic-relay-secret');
  assert.equal(requests[0].args.includes('synthetic-relay-secret'), false);
});

test('stores the Cloudflare tunnel credential through the protected Windows helper without putting it in arguments', async () => {
  const requests = [];
  const spawnProcess = (_command, args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    let input = '';
    child.stdin.setEncoding('utf8'); child.stdin.on('data', (chunk) => { input += chunk; });
    child.stdin.on('end', () => {
      requests.push({ args, options, input });
      queueMicrotask(() => { child.stdout.end('{"ok":true}'); child.emit('close', 0, null); });
    });
    return child;
  };
  const store = createWindowsCredentialStore({ platform: 'win32', spawnProcess });
  await store.set('cloudflare-tunnel-token', 'SYNTHETIC_CLOUDFLARE_TUNNEL_TOKEN');
  const request = JSON.parse(requests[0].input);
  assert.equal(request.key, 'cloudflare-tunnel-token');
  assert.equal(request.secret, 'SYNTHETIC_CLOUDFLARE_TUNNEL_TOKEN');
  assert.equal(requests[0].args.includes(request.secret), false);
  const helper = await readFile(fileURLToPath(new URL('../src/runtime/windows-credential-helper.ps1', import.meta.url)), 'utf8');
  assert.match(helper, /'cloudflare-tunnel-token'/);
});

test('checks credential presence without returning the stored credential bytes', async () => {
  const requests = [];
  const spawnProcess = (_command, args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    let input = '';
    child.stdin.setEncoding('utf8'); child.stdin.on('data', (chunk) => { input += chunk; });
    child.stdin.on('end', () => {
      requests.push({ args, options, input });
      queueMicrotask(() => { child.stdout.end('{"ok":true,"present":true}'); child.emit('close', 0, null); });
    });
    return child;
  };
  const store = createWindowsCredentialStore({ platform: 'win32', spawnProcess });
  assert.equal(await store.has('discord-bot-token'), true);
  assert.equal(JSON.parse(requests[0].input).action, 'exists');
  assert.equal(Object.hasOwn(JSON.parse(requests[0].input), 'secret'), false);
  assert.deepEqual(JSON.parse(requests[0].input).key, 'discord-bot-token');
});

test('the protected-store helper accepts the internal Discord verification record', async () => {
  const helperPath = fileURLToPath(new URL('../src/runtime/windows-credential-helper.ps1', import.meta.url));
  const helper = await readFile(helperPath, 'utf8');
  assert.match(helper, /'dwbot-discord-token-verification'/);
  const requests = [];
  const spawnProcess = (_command, args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    let input = '';
    child.stdin.setEncoding('utf8'); child.stdin.on('data', (chunk) => { input += chunk; });
    child.stdin.on('end', () => {
      requests.push({ args, options, input });
      queueMicrotask(() => { child.stdout.end('{"ok":true,"present":true}'); child.emit('close', 0, null); });
    });
    return child;
  };
  const store = createWindowsCredentialStore({ platform: 'win32', spawnProcess });
  assert.equal(await store.has('dwbot-discord-token-verification'), true);
  assert.equal(JSON.parse(requests[0].input).key, 'dwbot-discord-token-verification');
});
