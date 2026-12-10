export function createLocalProcessHealthMonitor({
  check,
  onStatusChange,
  intervalMs = 15000,
  initialStatus = 'connected',
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
} = {}) {
  if (typeof check !== 'function' || typeof onStatusChange !== 'function') {
    throw new TypeError('Local health check and status callback are required.');
  }
  if (!Number.isInteger(intervalMs) || intervalMs < 1000 || intervalMs > 60000) {
    throw new RangeError('Local health check interval is out of range.');
  }
  if (!['connected', 'disconnected'].includes(initialStatus)) {
    throw new TypeError('Initial local process status is invalid.');
  }

  let currentStatus = initialStatus;
  let stopped = false;
  let checking = false;

  const poll = async () => {
    if (stopped || checking) return;
    checking = true;
    let nextStatus = 'connected';
    try {
      await check();
    } catch {
      nextStatus = 'disconnected';
    } finally {
      checking = false;
    }
    if (stopped || nextStatus === currentStatus) return;
    currentStatus = nextStatus;
    onStatusChange(nextStatus);
  };

  const interval = setIntervalImpl(poll, intervalMs);

  return Object.freeze({
    poll,
    stop() {
      if (stopped) return;
      stopped = true;
      clearIntervalImpl(interval);
    },
  });
}
