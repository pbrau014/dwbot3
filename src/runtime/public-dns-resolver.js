import { Resolver } from 'node:dns';
import { normalizePublicHostname } from '../application/direct-port-forward-guidance.js';

export function createPublicDnsResolver({
  resolverFactory = () => new Resolver(),
  timeoutMs = 2_000,
} = {}) {
  if (typeof resolverFactory !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 10_000) {
    throw new TypeError('Public DNS resolver configuration is invalid.');
  }

  return async function resolveAddresses(hostname, { signal } = {}) {
    const host = normalizePublicHostname(hostname);
    if (!host || signal?.aborted) throw new Error('dns_lookup_invalid');
    const resolver = resolverFactory();
    if (!resolver || typeof resolver.resolve4 !== 'function' ||
        typeof resolver.resolve6 !== 'function' || typeof resolver.cancel !== 'function') {
      throw new TypeError('DNS resolver implementation is invalid.');
    }

    let timer;
    let abortHandler;
    const query = (method) => new Promise((resolve, reject) => {
      resolver[method](host, (error, records) => error ? reject(error) : resolve(records));
    });
    const lookups = Promise.allSettled([query('resolve4'), query('resolve6')]).then((results) => {
      const addresses = [];
      let success = false;
      for (const result of results) {
        if (result.status === 'fulfilled' && Array.isArray(result.value)) {
          success = true;
          addresses.push(...result.value);
        }
      }
      if (!success || addresses.some((address) => typeof address !== 'string')) {
        throw new Error('dns_lookup_failed');
      }
      return addresses;
    });
    const interrupted = new Promise((_, reject) => {
      timer = setTimeout(() => {
        resolver.cancel();
        reject(new Error('dns_lookup_timeout'));
      }, timeoutMs);
      if (signal) {
        abortHandler = () => {
          clearTimeout(timer);
          resolver.cancel();
          reject(new Error('dns_lookup_aborted'));
        };
        signal.addEventListener('abort', abortHandler, { once: true });
      }
    });
    try {
      return await Promise.race([lookups, interrupted]);
    } finally {
      clearTimeout(timer);
      if (abortHandler) signal.removeEventListener('abort', abortHandler);
    }
  };
}
