import path from 'node:path';
import { open } from 'node:fs/promises';
import { recoveryLimit } from '../participant-viewer/reader-recovery.js';
import { startParticipantViewer } from '../participant-viewer/server.js';
import { bindParticipantViewerWithFallback } from '../participant-viewer/stable-origin-port.js';

export async function startParticipantViewerWithReplay({ preferredPort, config, initialSignedUpdateEnvelope = null,
  eventProfileStore, diagnosticsLogWriter = null, dataDirectory, discordHistoryPath = null,
  protocolV1Enabled = false, startViewer = startParticipantViewer,
  bindWithFallback = bindParticipantViewerWithFallback } = {}) {
  if (!Number.isSafeInteger(preferredPort) || preferredPort < 0 || preferredPort > 65_535) throw new Error('Participant Viewer port is invalid.');
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Participant Viewer configuration is invalid.');
  if (!eventProfileStore || typeof eventProfileStore.list !== 'function') throw new Error('Participant Viewer profile store is invalid.');
  if (typeof dataDirectory !== 'string' || !path.isAbsolute(dataDirectory)) throw new Error('Participant Viewer data directory must be absolute.');
  if (typeof startViewer !== 'function' || typeof bindWithFallback !== 'function') throw new Error('Participant Viewer startup functions are invalid.');

  const replayOutboxDirectory = path.join(path.resolve(dataDirectory), 'replay-outbox');
  async function loadDiscordHistory() {
    let file;
    try {
      file = await open(discordHistoryPath, 'r');
      const { size } = await file.stat();
      if (size < 1 || size > recoveryLimit) throw new Error('reader_recovery_incompatible');
      const buffer = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await file.read(buffer, offset, size - offset, offset);
        if (!bytesRead) throw new Error('reader_recovery_incompatible');
        offset += bytesRead;
      }
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    finally { await file?.close(); }
  }
  return bindWithFallback(preferredPort, (port) => startViewer({ ...config, initialSignedUpdateEnvelope,
    eventProfileStore, port, diagnosticsLogWriter, includeTraceDiagnostics: true, replayOutboxDirectory,
    protocolV1Enabled,
    ...(discordHistoryPath ? { loadDiscordHistory } : {}) }));
}
