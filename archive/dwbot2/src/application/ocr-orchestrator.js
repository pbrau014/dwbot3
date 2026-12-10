import { createDefaultProviderRegistry } from '../ocr/default-provider-registry.js';
import { createTesseractJsReader } from '../ocr/adapters/tesseract-js.js';
import { createNativeTesseractReader } from '../ocr/adapters/native-tesseract.js';
import { createPaddleOcrReader, createOpenOcrReader } from '../ocr/adapters/python-bridge.js';

export function createOcrOrchestrator({
  readerRunService,
  fieldCandidateService,
  credentialStore,
  providerAuthorizationService,
  budgetLedger,
  settings = {},
  fetchImpl,
  pythonExecutable,
  dataDirectory,
  runner,
  engineLoader,
} = {}) {
  if (typeof readerRunService?.runReader !== 'function') throw new Error('Reader run persistence service is required.');

  const providerRegistry = createDefaultProviderRegistry({
    credentialStore,
    budgetLedger,
    settings,
    fetchImpl,
  });
  const providerIds = new Set(['ocr-space', 'azure-document-intelligence']);
  const localSettings = settings.localReaders || {};
  const readers = new Map([
    ['tesseract-js', createTesseractJsReader({
      version: localSettings['tesseract-js']?.version || null,
      engineLoader,
      langPath: localSettings['tesseract-js']?.langPath,
      workerOptions: localSettings['tesseract-js']?.workerOptions,
    })],
    ['tesseract-native', createNativeTesseractReader({
      executable: localSettings['tesseract-native']?.executable,
      dataDirectory,
      version: localSettings['tesseract-native']?.version || null,
      runner,
    })],
    ['paddleocr', createPaddleOcrReader({
      pythonExecutable,
      dataDirectory,
      version: localSettings.paddleocr?.version || null,
      runner,
    })],
    ['openocr', createOpenOcrReader({
      pythonExecutable,
      dataDirectory,
      version: localSettings.openocr?.version || null,
      runner,
    })],
  ]);

  function readiness() {
    const providerReadiness = providerRegistry.readiness();
    return [
      ...providerReadiness.map((item) => ({
        id: item.id,
        kind: 'online_provider',
        enabledByDefault: item.enabledByDefault,
        enabled: item.enabled,
        adapterRegistered: item.adapterRegistered,
        credentialConfigured: item.credentialConfigured,
        budgetControlConfigured: item.budgetControlConfigured,
      })),
      ...Array.from(readers.keys(), (id) => {
        const options = localSettings[id] || {};
        const configured = id === 'tesseract-js' ?
          Boolean(options.langPath && options.workerOptions?.workerPath && options.workerOptions?.corePath) :
          id === 'tesseract-native' ? Boolean(options.executable) :
            id === 'paddleocr' ? Boolean(pythonExecutable && options.textDetectionModelDir && options.textRecognitionModelDir) :
              Boolean(pythonExecutable && options.onnxDetModelPath && options.onnxRecModelPath);
        return {
          id,
          kind: 'local_reader',
          enabledByDefault: false,
          enabled: Boolean(options.enabled),
          configured,
          adapterRegistered: true,
        };
      }),
    ];
  }

  async function runSubmission({
    submissionId,
    originalArtifactId,
    readerIds,
    dispatchMode,
    signal,
  } = {}) {
    if (!Array.isArray(readerIds) || readerIds.length === 0 ||
        readerIds.some((id) => typeof id !== 'string') ||
        new Set(readerIds).size !== readerIds.length) {
      throw new Error('Select an explicit, unique list of reader IDs before dispatch.');
    }
    if (!['ordered', 'concurrent'].includes(dispatchMode)) {
      throw new Error('Select ordered or concurrent dispatch explicitly before processing.');
    }
    const selected = readerIds.map((id) => {
      if (providerIds.has(id)) {
        const providerDefinition = providerRegistry.readiness().find((item) => item.id === id);
        if (!providerDefinition?.adapterRegistered || !providerRegistry.getRequestEndpoint(id)) {
          throw new Error('Selected online provider adapter and HTTPS endpoint must be configured before dispatch.');
        }
        return { id, provider: true };
      }
      if (!readers.has(id)) throw new Error('Unknown OCR reader ID.');
      return { id, provider: false, reader: readers.get(id) };
    });

    const runOne = async ({ id, provider, reader }) => {
      const currentSettings = provider ? settings.providerSettings?.[id] || {} : localSettings[id] || {};
      const engine = currentSettings.engine || currentSettings.model || null;
      const version = currentSettings.version || null;
      const run = await readerRunService.runReader({
        submissionId,
        inputArtifactId: originalArtifactId,
        readerName: id,
        providerEndpoint: provider ? providerRegistry.getRequestEndpoint(id) : null,
        engine,
        version,
        providerId: provider ? id : null,
        settings: currentSettings,
        execute: async (input) => {
          if (!provider) {
            return reader.recognize(input, {
              settings: currentSettings,
              dataDirectory,
              pythonExecutable,
              runner,
              signal,
            });
          }
          const authorization = await providerAuthorizationService?.authorizeProviderRequest?.({
            providerId: id,
            submissionId,
            inputArtifactId: originalArtifactId,
            inputSha256: input.sha256,
            engine,
          });
          return providerRegistry.recognize(id, input, { authorization, signal });
        },
      });
      const resultStatus = run.status || run.result?.status;
      if (run.runId && ['succeeded', 'no_text'].includes(resultStatus) &&
          typeof fieldCandidateService?.processReaderRun === 'function') {
        return { ...run, fieldCandidateReview: await fieldCandidateService.processReaderRun(run.runId) };
      }
      return run;
    };

    if (dispatchMode === 'ordered') {
      const results = [];
      for (const entry of selected) results.push(await runOne(entry));
      return results;
    }
    return Promise.all(selected.map((entry) => runOne(entry)));
  }

  return Object.freeze({
    onlineProvidersEnabledByDefault: true,
    readiness,
    runSubmission,
    get providerRegistry() { return providerRegistry; },
  });
}
