import { checkWindowsLaunchLocation, openDefaultBrowser } from './launcher.js';
import { startParticipantViewerWithReplay } from './participant-viewer-host.js';
import path from 'node:path';
import { assertLocalDataPath } from '../persistence/local-data-path.js';
import { fileURLToPath } from 'node:url';
import { loadParticipantViewerPackageConfig, resolveParticipantViewerConfigPath } from '../participant-viewer/package-config.js';
import { createParticipantEventProfileStore, resolveLegacyParticipantEventProfileDataDirectory, resolveParticipantEventProfileDataDirectory } from '../participant-viewer/event-profile-store.js';
import { migrateParticipantViewerDataDirectory } from '../participant-viewer/data-migration.js';
import { loadOrCreateParticipantViewerPort, recordActiveLoopbackPort } from '../participant-viewer/stable-origin-port.js';
import { createRotatingLogWriter } from './rotating-log-writer.js';
import { PARTICIPANT_DIAGNOSTICS_FILE_COUNT, PARTICIPANT_DIAGNOSTICS_LOG_NAME, PARTICIPANT_DIAGNOSTICS_MAX_BYTES, resolveParticipantDiagnosticsLogDirectory } from '../participant-viewer/diagnostics-log.js';

checkWindowsLaunchLocation(import.meta.url);
const runtimeDirectory = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(runtimeDirectory, '../..');
const configPath = resolveParticipantViewerConfigPath({ runtimeDirectory, override: process.env.DWBOT_PARTICIPANT_CONFIG_PATH || null });
const config = await loadParticipantViewerPackageConfig({ configPath });
const dataDirectory = assertLocalDataPath(resolveParticipantEventProfileDataDirectory());
await migrateParticipantViewerDataDirectory({ sourceDirectory: resolveLegacyParticipantEventProfileDataDirectory(), targetDirectory: dataDirectory });
const eventProfileStore = createParticipantEventProfileStore({ dataDirectory });
const port = await loadOrCreateParticipantViewerPort({ dataDirectory });
let initialSignedUpdateEnvelope = null;
try { initialSignedUpdateEnvelope = JSON.parse(await (await import('node:fs/promises')).readFile(path.join(packageRoot, 'initial-signed-update.json'), 'utf8')); }
catch (error) { if (error?.code !== 'ENOENT') throw new Error('The participant package initial update is unreadable.'); }
let app;
let diagnosticsLogWriter;
try {
  diagnosticsLogWriter = await createRotatingLogWriter({ directory: assertLocalDataPath(resolveParticipantDiagnosticsLogDirectory()), fileName: PARTICIPANT_DIAGNOSTICS_LOG_NAME, maxBytes: PARTICIPANT_DIAGNOSTICS_MAX_BYTES, fileCount: PARTICIPANT_DIAGNOSTICS_FILE_COUNT });
  app = await startParticipantViewerWithReplay({ preferredPort: port, config, initialSignedUpdateEnvelope,
    eventProfileStore, diagnosticsLogWriter, dataDirectory, discordHistoryPath: path.join(path.dirname(configPath), 'discord-history.json'),
    protocolV1Enabled: process.env.DWBOT_PARTICIPANT_PROTOCOL_V1_ENABLED === '1' });
  const reader = app;
  const clearActivePort = await recordActiveLoopbackPort(dataDirectory, 'reader', Number(new URL(reader.origin).port));
  app = { ...reader, close: async () => { try { await reader.close(); } finally { await clearActivePort(); } } };
  if (Number(new URL(app.origin).port) !== port) {
    console.warn('The usual Participant Reader address is busy. Saved browser drafts and uploads will be available again when you reopen the Reader at its usual address.');
  }
}
catch (error) {
  await app?.close().catch(() => {});
  await diagnosticsLogWriter?.close().catch(() => {});
  throw error;
}
const launchUrl = new URL(app.launchUrl);
if (Number(launchUrl.port) !== port) {
  const launchParameters = new URLSearchParams(launchUrl.hash.slice(1));
  launchParameters.set('temporary-address', '1');
  launchUrl.hash = launchParameters.toString();
}
try { await openDefaultBrowser(launchUrl.href); }
catch {
  await app.close().catch(() => {});
  throw new Error('Windows could not open a browser for the Participant Viewer. Check your default browser, then start the viewer again.');
}
console.log('DWBOT Participant Viewer is running on this computer at ' + app.url);
console.log('The viewer is read-only. It refreshes through an organizer-configured gateway or imports signed update files or text from Discord.');
if (process.env.DWBOT_PARTICIPANT_PROTOCOL_V1_ENABLED === '1') console.log('The opt-in protocol-v1 Reader connection is enabled for profiles with a pinned snapshot key.');
console.log('Press Ctrl+C to close the viewer and clear its in-memory session.');
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await app.close();
  process.exit(0);
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
