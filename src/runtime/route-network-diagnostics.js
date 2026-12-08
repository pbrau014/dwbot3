import {
  updateDdnsRecord as submitDdnsUpdate,
  verifyDnsPropagation as checkDnsPropagation,
  verifyExternalVantage as checkExternalVantage,
} from './https-edge-policy.js';
import { createPublicDnsResolver } from './public-dns-resolver.js';

function boundedSleep(milliseconds, { signal } = {}) {
  if (signal?.aborted) return Promise.reject(new Error('diagnostic_wait_aborted'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(new Error('diagnostic_wait_aborted'));
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export function createRouteNetworkDiagnostics({
  resolveAddresses = createPublicDnsResolver(),
  updateRecord,
  probeExternalVantage,
  verifyIndependentEvidence,
  sleep = boundedSleep,
} = {}) {
  if (typeof resolveAddresses !== 'function' || typeof sleep !== 'function' ||
      (updateRecord !== undefined && typeof updateRecord !== 'function') ||
      (probeExternalVantage !== undefined && typeof probeExternalVantage !== 'function') ||
      (verifyIndependentEvidence !== undefined && typeof verifyIndependentEvidence !== 'function')) {
    throw new TypeError('Route network diagnostics configuration is invalid.');
  }
  return Object.freeze({
    verifyDnsPropagation(options = {}) {
      return checkDnsPropagation({ ...options, resolveAddresses, sleep: options.sleep || sleep });
    },
    updateDdnsRecord(options = {}) {
      return submitDdnsUpdate({
        ...options,
        updateRecord,
        resolveAddresses,
        sleep: options.sleep || sleep,
      });
    },
    verifyExternalVantage(options = {}) {
      return checkExternalVantage({
        ...options,
        probeExternalVantage,
        verifyIndependentEvidence,
      });
    },
  });
}
