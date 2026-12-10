import { loadProviderCredentialSnapshot } from './windows-credential-store.js';

const PROVIDER_IDS = Object.freeze(['ocr-space', 'azure-document-intelligence']);

function emptyCredentialStore() {
  return Object.freeze({
    hasCredential: () => false,
    getCredential: async () => null,
    clear() {},
  });
}

/** Loads only allowlisted provider credentials into memory; failures keep local UI startup available but block providers. */
export async function createProviderCredentialRuntime({ store } = {}) {
  let credentialStore;
  let storageAvailable = true;
  try {
    credentialStore = await loadProviderCredentialSnapshot({ store });
  } catch {
    storageAvailable = false;
    credentialStore = emptyCredentialStore();
  }

  const configuredCount = PROVIDER_IDS.filter((providerId) => credentialStore.hasCredential(providerId)).length;
  const status = !storageAvailable ? 'unavailable' : configuredCount === 0 ? 'first_run_setup_required' :
    configuredCount === PROVIDER_IDS.length ? 'configured' : 'partially_configured';

  return Object.freeze({
    status,
    credentialStore,
    clear() { credentialStore.clear(); },
  });
}
