/** An isolated, process-local credential store for explicit synthetic runtime mode. */
export function createMemoryCredentialStore() {
  const credentials = new Map();
  return Object.freeze({
    async get(name) { return credentials.get(name) ?? null; },
    async has(name) { return credentials.has(name); },
    async set(name, value) {
      if (typeof name !== 'string' || !name || typeof value !== 'string' || !value) {
        throw new Error('Synthetic credential name and value are required.');
      }
      credentials.set(name, value);
      return true;
    },
    async delete(name) { return credentials.delete(name); },
  });
}
