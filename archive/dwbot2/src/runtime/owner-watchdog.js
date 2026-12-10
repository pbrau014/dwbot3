import { fork } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Only supervise a process created by this launcher. The owner's existing
// instance lock arbitrates concurrent launches and recovery after termination.
export async function superviseOwner(entry) {
  let child;
  let stopping = false;
  let restartCount = 0;
  const stop = () => {
    stopping = true;
    if (child?.connected) child.send('shutdown', () => {});
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    while (!stopping) {
      const started = performance.now();
      let lastBeat = started;
      let ready = false;
      let stalled = false;
      let clean = false;
      child = fork(entry, ['--supervised-owner'], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], windowsHide: true });
      child.on('message', message => {
        if (message === 'ready') {
          ready = true;
          if (stopping) stop();
        }
        if (message === 'ready' || message === 'heartbeat') lastBeat = performance.now();
        if (message === 'stopping') clean = true;
        if (message === 'worker-stalled' && !clean && !stopping) { stalled = true; child.kill(); }
      });
      const monitor = setInterval(() => {
        if (performance.now() - lastBeat > (ready ? 120000 : 600000)) {
          stalled = true;
          child.kill();
        }
      }, 5000);
      let result;
      try {
        result = await new Promise((resolve, reject) => {
          child.once('error', reject);
          child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
        });
      } finally { clearInterval(monitor); child = null; }
      if (stopping || clean || (!stalled && (!ready || result === 0))) return result;
      if (performance.now() - started > 600000) restartCount = 0;
      if (++restartCount > 5) return 1;
      await delay(Math.min(30000, 1000 * 2 ** (restartCount - 1)));
    }
    return 0;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}
