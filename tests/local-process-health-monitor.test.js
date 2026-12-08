import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalProcessHealthMonitor } from '../src/ui/local-process-health-monitor.js';

function createIntervalHarness() {
  let tick;
  let cleared = false;
  let intervalMs;
  return {
    setInterval(callback, delay) { tick = callback; intervalMs = delay; return 7; },
    clearInterval(handle) { assert.equal(handle, 7); cleared = true; },
    tick() { return tick(); },
    get intervalMs() { return intervalMs; },
    get cleared() { return cleared; },
  };
}

test('local process monitor reports a lost connection once and reports recovery', async () => {
  const interval = createIntervalHarness();
  const changes = [];
  let attempt = 0;
  const monitor = createLocalProcessHealthMonitor({
    check: async () => {
      attempt += 1;
      if (attempt < 3) throw new Error('local server unavailable');
      return { state: 'ready' };
    },
    onStatusChange: (status) => changes.push(status),
    initialStatus: 'connected',
    setIntervalImpl: interval.setInterval,
    clearIntervalImpl: interval.clearInterval,
  });

  assert.equal(interval.intervalMs, 15000);
  await interval.tick();
  await interval.tick();
  await interval.tick();
  assert.deepEqual(changes, ['disconnected', 'connected']);
  monitor.stop();
  assert.equal(interval.cleared, true);
});

test('local process monitor does not overlap health requests or report after it is stopped', async () => {
  const interval = createIntervalHarness();
  let calls = 0;
  let resolveCheck;
  const changes = [];
  const monitor = createLocalProcessHealthMonitor({
    check: () => { calls += 1; return new Promise((resolve) => { resolveCheck = resolve; }); },
    onStatusChange: (status) => changes.push(status),
    initialStatus: 'disconnected',
    setIntervalImpl: interval.setInterval,
    clearIntervalImpl: interval.clearInterval,
  });

  const first = interval.tick();
  await Promise.resolve();
  await interval.tick();
  assert.equal(calls, 1);
  monitor.stop();
  resolveCheck({ state: 'ready' });
  await first;
  assert.deepEqual(changes, []);
  assert.equal(interval.cleared, true);
});
