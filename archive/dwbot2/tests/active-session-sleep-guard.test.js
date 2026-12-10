import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createActiveSessionSleepGuard } from '../src/runtime/active-session-sleep-guard.js';

function fakeChild() {
  const child = new EventEmitter();
  child.killCalls = 0;
  child.kill = () => { child.killCalls += 1; queueMicrotask(() => child.emit('exit', 0, null)); return true; };
  return child;
}

test('sleep guard starts once for active intake and releases its child when intake ends', async () => {
  const child = fakeChild();
  let calls = 0;
  const guard = createActiveSessionSleepGuard({ platform: 'win32', parentPid: 22, parentStartTicks: 123n,
    spawnImpl: (exe, args, options) => { calls += 1; assert.match(exe, /powershell/i); assert.ok(args.includes('-WindowStyle')); assert.equal(options.windowsHide, true); return child; } });
  await guard.setActive(true);
  child.emit('spawn');
  assert.equal(guard.getStatus().state, 'active');
  await guard.setActive(true);
  assert.equal(calls, 1);
  const stopped = await guard.setActive(false);
  assert.equal(child.killCalls, 1);
  assert.equal(stopped.state, 'idle');
});

test('sleep guard reports unsupported systems and spawn failures without leaking processes', async () => {
  let calls = 0;
  const unsupported = createActiveSessionSleepGuard({ platform: 'linux', spawnImpl: () => { calls += 1; } });
  assert.equal((await unsupported.setActive(true)).state, 'unsupported');
  assert.equal(calls, 0);
  const failed = createActiveSessionSleepGuard({ platform: 'win32', spawnImpl: () => { throw new Error('launch failed'); } });
  assert.equal((await failed.setActive(true)).state, 'unavailable');
  assert.equal((await failed.setActive(false)).state, 'unavailable');
});

test('sleep guard stop is idempotent when no active intake exists', async () => {
  const guard = createActiveSessionSleepGuard({ platform: 'win32', spawnImpl: () => { throw new Error('must not start'); } });
  assert.equal((await guard.stop()).state, 'idle');
  assert.equal((await guard.stop()).state, 'idle');
});
