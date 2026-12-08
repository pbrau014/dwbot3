import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const browser = process.env.DWBOT_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url));

test('Chromium exercises first setup, returning bypass and repair of a failed prerequisite', {
  skip: browser ? false : 'Set DWBOT_TEST_BROWSER to a local Chromium executable.',
}, async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'dwbot-stage-two-browser-'));
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      if (pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(page());
        return;
      }
      if (!/^\/src\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.js$/i.test(pathname)) {
        res.writeHead(404).end();
        return;
      }
      const asset = await readFile(path.join(sourceRoot, pathname.slice(5)));
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(asset);
    } catch {
      res.writeHead(404).end();
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { stdout } = await promisify(execFile)(browser, [
      '--headless', '--disable-background-networking', '--no-first-run', '--no-default-browser-check',
      '--disable-component-update', '--disable-sync', '--disable-extensions', '--disable-gpu',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--user-data-dir=' + profile, '--virtual-time-budget=5000', '--dump-dom', 'http://127.0.0.1:' + server.address().port,
    ], { timeout: 30_000, windowsHide: true });
    assert.match(stdout, /data-synthetic-result="passed"/, stdout.slice(-1800));
  } finally {
    try {
      await new Promise(resolve => server.close(resolve));
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
});

function page() {
  return `<!doctype html><meta charset="utf-8"><main></main><output></output>
<script type="module">
import { mountPilotSetup } from '/src/ui/pilot-setup.js';
const root = document.querySelector('main');
const output = document.querySelector('output');
const check = (condition, label) => { if (!condition) throw new Error(label); };
const button = text => [...root.querySelectorAll('button')].find(item => item.textContent === text);
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
let preferences = { revision: 0, timezone: 'America/Chicago', publish: true, reader: true,
  startWithWindows: false, signedUpdateFormats: ['signed_file'], signedUpdatePublishLocation: 'public_information_channel' };
let backup = false;
let repairs = 0;
const request = async (url, options) => {
  switch (url) {
    case '/api/setup/pilot': return { revision: 1, draft: {}, applicationReady: backup };
    case '/api/setup/application-preferences':
      if (options?.method === 'POST') preferences = { ...JSON.parse(options.body), revision: 1 };
      return preferences;
    case '/api/setup/application-readiness': return { ready: backup, checks: [{
      id: 'backup-schedule', label: 'Local backup', status: backup ? 'ready' : 'blocked',
      detail: backup ? '' : 'Check available disk space and retry local backup.',
    }] };
    case '/api/admin/backups': return { primary: { backupExists: backup, state: 'scheduled' } };
    case '/api/setup/pilot/backup':
      check(options?.method === 'POST', 'backup repair method'); repairs++; backup = true; return { ready: true };
    case '/api/setup/credentials': return { credentials: [] };
    case '/api/setup/discord-workspace': return { workspaces: [] };
    default: throw new Error('Unexpected request ' + url);
  }
};
try {
  await mountPilotSetup({ root, request });
  await tick();
  const next = 'Continue to tournament selection';
  check(button(next)?.disabled, 'first launch must be gated');
  check(root.textContent.includes('Check available disk space'), 'missing targeted recovery copy');
  check([...root.querySelectorAll('input')].some(input => input.value === 'America/Chicago'), 'missing detected zone');
  await button('Retry local backup').onclick();
  check(button(next).disabled, 'unsaved preferences must block progression');
  await button('Save application defaults').form.onsubmit(new Event('submit', { cancelable: true }));
  check(!button(next).disabled, 'completed prerequisites should allow progression');
  button(next).click();
  await tick();
  check(root.querySelector('h1').textContent === 'One-night or four-night tournament?', 'tournament selection expected');
  await mountPilotSetup({ root, request });
  check(root.querySelector('h1').textContent === 'One-night or four-night tournament?', 'returning admin should bypass setup');
  backup = false;
  await mountPilotSetup({ root, request });
  await tick();
  check(button(next)?.disabled, 'returning admin must see newly failed prerequisite');
  await button('Retry local backup').onclick();
  check(!button(next).disabled && repairs === 2, 'targeted retry must restore progression');
  button(next).click();
  await tick();
  check(root.querySelector('h1').textContent === 'One-night or four-night tournament?', 'recovery should return to selection');
  output.dataset.syntheticResult = 'passed';
} catch (error) {
  output.dataset.syntheticResult = 'failed';
  output.textContent = error.stack;
}
</script>`;
}
