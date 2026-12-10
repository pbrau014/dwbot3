import test from 'node:test';
import assert from 'node:assert/strict';
import { createTailscaleFunnelCommandRunner } from '../src/runtime/tailscale-funnel-command-runner.js';

test('Tailscale command runner uses fixed executable, no shell, bounded timeout, and allowlisted arguments', async () => {
  const calls = [];
  const run = createTailscaleFunnelCommandRunner({ execFileImpl: (...args) => {
    calls.push(args);
    args.at(-1)(null, args[1][1] === '--bg' ? 'Available on the internet: https://event-machine.example-tailnet.ts.net\nprivate token must not leak' : 'stopped', 'ignored');
  } });
  assert.deepEqual(await run('tailscale.exe', ['funnel', '--bg', '--https=443', 'http://127.0.0.1:43123']), { ok: true, publicUrl: 'https://event-machine.example-tailnet.ts.net' });
  assert.deepEqual(await run('tailscale.exe', ['funnel', '--https=443', 'off']), { ok: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[0][2].timeout, 180_000);
  assert.equal(calls[0][2].windowsHide, true);
  await assert.rejects(run('powershell.exe', ['-Command', 'anything']));
  await assert.rejects(run('tailscale.exe', ['funnel', '--bg', '--https=443', 'http://127.0.0.1:80']));
  assert.equal(calls.length, 2);
});
