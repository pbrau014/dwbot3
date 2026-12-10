import path from 'node:path';
import { startLocalServer } from './http-server.js';
import { checkWindowsLaunchLocation, openDefaultBrowser, startDWBOTWithBrowser } from './launcher.js';
import { createRuntimeCredentialStore } from './runtime-credential-store.js';
import { resolveDataDirectory } from '../persistence/database.js';
import { getOwnerBuild, requestOwnerInterfaceActivation } from './owner-interface-activation.js';
import { setupRotatingConsoleLogs } from './console-log-setup.js';
import { assertSyntheticTestDataDirectory } from './synthetic-test-mode.js';
import { superviseOwner } from './owner-watchdog.js';
import { createMsixStartupPreference } from './msix-startup-preference.mjs';

const originalStdoutWrite = process.stdout.write.bind(process.stdout);
const originalStderrWrite = process.stderr.write.bind(process.stderr);
let runtimeConsoleLogs = null;

async function enableRotatingConsoleLogs() {
  runtimeConsoleLogs = await setupRotatingConsoleLogs({
    structured: true,
    directory: resolveDataDirectory({ dataDir: process.env.DWBOT_LOG_DIRECTORY || path.join(resolveDataDirectory(), 'logs') }),
    reportFallback: (message) => originalStderrWrite(message),
  });
}

async function closeRotatingConsoleLogs() {
  await runtimeConsoleLogs?.close();
  process.stdout.write = originalStdoutWrite;
  process.stderr.write = originalStderrWrite;
}

async function startNewOwnerInstance(ownerBuild) {
  const syntheticMode = process.env.DWBOT_TEST_MODE === '1';
  const simulationMode = process.env.DWBOT_SIMULATION_MODE === '1';
  const credentialStore = simulationMode ? null : createRuntimeCredentialStore({ env: process.env });
  let app;
  let stopping = false;
  let heartbeat;
  let shutdownRequested = false;
  const requestStop = () => {
    shutdownRequested = true;
    if (app) void stop();
  };
  if (process.connected) {
    process.on('message', message => { if (message === 'shutdown') requestStop(); });
    process.once('disconnect', requestStop);
  }

  async function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(heartbeat);
    if (process.connected) process.send('stopping', () => {});
    try {
      await app?.close();
    } catch (error) {
      console.error('DWBOT could not shut down every service cleanly.', error?.code || error?.name || 'shutdown_error');
      process.exitCode = 1;
    } finally {
      await closeRotatingConsoleLogs();
      if (process.connected) process.disconnect();
    }
  }

  app = await startDWBOTWithBrowser({
    startServer: async () => {
      const local = await startLocalServer({
        ownerBuild,
        trackSessionLifecycle: true,
        onPublicationStall: () => { if (process.connected) process.send('worker-stalled', () => {}); },
        publicationCredentialStore: credentialStore,
        credentialStore,
        ...(['DWBOT_MSIX_PACKAGE_FAMILY', 'DWBOT_MSIX_MODE', 'DWBOT_MSIX_LAUNCHER_ROLE'].some(key => process.env[key] !== undefined) ?
          { windowsStartupPreference: createMsixStartupPreference() } : {}),
        openOwnerInterface: (url) => openDefaultBrowser(url),
        requestOwnerShutdown: () => { setImmediate(() => { void stop(); }); },
      });
      try {
        const response = await fetch(local.origin + '/api/health', { signal: AbortSignal.timeout(15000) });
        if (!response.ok || (await response.json()).state !== 'ready') throw new Error('Invalid local health response.');
        return local;
      } catch (error) {
        await local.close();
        throw new Error('DWBOT could not verify its local connection. Reopen DWBOT and check startup.log if it still fails.', { cause: error });
      }
    },
    openBrowser: (url) => openDefaultBrowser(url),
  });

  console.log('Image recognition and all OCR readers/providers remain on indefinite hold. OCR provider credentials are not queried, configured, or called. Screenshots are supporting evidence only.');
  console.log('Local data backups are written every six hours. DWBOT checks their presence and age and applies the configured retention count.');
  if (syntheticMode) console.log('Synthetic test mode: Windows Credential Manager is not read.');
  if (simulationMode) console.log('Simulation mode: live Discord integrations and external update checks are disabled; data is temporary.');
  console.log('Use the installed Stop DWBOT shortcut to close the local service safely, or press Ctrl+C in this window.');
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (shutdownRequested) { await stop(); return; }
  if (process.connected) {
    process.send('ready', () => {});
    heartbeat = setInterval(() => { if (process.connected) process.send('heartbeat', () => {}); }, 5000);
    heartbeat.unref();
  }
}

async function launchOwner() {
  await enableRotatingConsoleLogs();
  const ownerBuild = await getOwnerBuild();
  const activation = await requestOwnerInterfaceActivation({ dataDir: resolveDataDirectory(), ownerBuild });
  if (activation.state === 'not_running') {
    await startNewOwnerInstance(ownerBuild);
  } else if (activation.state === 'requested') {
    const message = 'DWBOT is already running. Requested that it reopen the owner interface in your default browser.';
    console.log(message);
    if (runtimeConsoleLogs?.enabled) originalStdoutWrite(message + '\n');
  } else {
    console.error(activation.state === 'incompatible_build'
      ? 'A different DWBOT build is already running. Use its Stop DWBOT shortcut or close its console, then reopen this copy.'
      : activation.state === 'legacy_running'
      ? 'An older DWBOT process is already running and cannot reopen its browser automatically. Stop that copy before updating or restarting DWBOT.'
      : activation.state === 'browser_unavailable'
        ? 'DWBOT is running, but Windows could not open its browser. Check your default browser and try the DWBOT shortcut again.'
        : 'DWBOT is already starting or its local launcher is unavailable. Wait a moment and try the shortcut again. The existing process was left running.');
    process.exitCode = 1;
  }
  if (activation.state !== 'not_running') await closeRotatingConsoleLogs();
}

checkWindowsLaunchLocation(import.meta.url);
assertSyntheticTestDataDirectory({ env: process.env });
if (process.argv[2] === '--supervised-owner' && process.send) await launchOwner();
else process.exitCode = await superviseOwner(new URL(import.meta.url));
