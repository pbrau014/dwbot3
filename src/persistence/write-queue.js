function isSqliteBusy(error) {
  const code = Number(error?.errcode ?? error?.errno);
  return error?.code === 'SQLITE_BUSY' || (Number.isInteger(code) && (code & 0xff) === 5) ||
    /\bSQLITE_BUSY\b/i.test(String(error?.message || ''));
}

export function createWriteQueue() {
  let tail = Promise.resolve();
  let pending = 0;
  let completedOperations = 0;
  let failedOperations = 0;
  let busyFailures = 0;
  let lastOperationDurationMs = null;
  let maxOperationDurationMs = 0;
  return {
    run(operation) {
      pending += 1;
      const result = tail.then(async () => {
        const startedAt = Date.now();
        try {
          const value = await operation();
          completedOperations += 1;
          return value;
        } catch (error) {
          failedOperations += 1;
          if (isSqliteBusy(error)) busyFailures += 1;
          throw error;
        } finally {
          lastOperationDurationMs = Math.max(0, Date.now() - startedAt);
          maxOperationDurationMs = Math.max(maxOperationDurationMs, lastOperationDurationMs);
        }
      });
      tail = result.catch(() => {}).finally(() => { pending -= 1; });
      return result;
    },
    // Shutdown calls drain only after request/background producers have stopped.
    // The tail absorbs operation errors but still waits for the final pending count update.
    async drain() { await tail; },
    get pending() { return pending; },
    get metrics() {
      return Object.freeze({
        pendingOperations: pending,
        completedOperations,
        failedOperations,
        busyFailures,
        lastOperationDurationMs,
        maxOperationDurationMs,
      });
    },
  };
}
