import { createWindowsCredentialStore } from './windows-credential-store.js';
import { createMemoryCredentialStore } from './memory-credential-store.js';

/** Select a process-local credential store only after an explicit synthetic-mode opt-in. */
export function createRuntimeCredentialStore({
  env = process.env,
  protectedStoreFactory = createWindowsCredentialStore,
  syntheticStoreFactory = createMemoryCredentialStore,
} = {}) {
  if (env?.DWBOT_TEST_MODE === '1') return syntheticStoreFactory();
  return protectedStoreFactory();
}
