import { createProviderRegistry } from './provider-registry.js';
import { createOcrSpaceAdapter } from './adapters/ocr-space.js';
import { createAzureDocumentIntelligenceAdapter } from './adapters/azure-document-intelligence.js';

export function createDefaultProviderRegistry(options = {}) {
  const settings = options.settings || {};
  const providerSettings = settings.providerSettings || {};
  const adapters = [createOcrSpaceAdapter({
    fetchImpl: options.fetchImpl,
    timeoutMs: providerSettings['ocr-space']?.timeoutMs,
    engine3Capability: providerSettings['ocr-space']?.engine3Capability,
  })];
  const azureSettings = providerSettings['azure-document-intelligence'] || {};
  if (typeof azureSettings.endpoint === 'string' && azureSettings.endpoint.trim()) {
    adapters.push(createAzureDocumentIntelligenceAdapter({
      endpoint: azureSettings.endpoint,
      apiVersion: azureSettings.apiVersion,
      fetchImpl: options.fetchImpl,
      waitImpl: options.waitImpl,
    }));
  }
  return createProviderRegistry({
    adapters,
    credentialStore: options.credentialStore,
    budgetLedger: options.budgetLedger,
    settings,
  });
}
