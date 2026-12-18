import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { communicationPolicy, detectCommunicationMode } from '../domain/communication-mode.js';

export async function openCommunicationSettings({ dataDir, defaults, writeQueue }) {
  const filename = join(dataDir, 'communication-mode.json');
  async function load() {
    let raw;
    try { raw = await readFile(filename, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return { revision: 0, ...detectCommunicationMode(defaults) };
      throw error;
    }
    const record = JSON.parse(raw);
    if (record?.version !== 1 || !Number.isSafeInteger(record.revision) || record.revision < 1)
      throw new Error('Invalid communication settings');
    return { revision: record.revision, ...communicationPolicy(record.mode) };
  }
  const active = Object.freeze(await load());
  function describe(record) {
    return Object.freeze({ mode: record.mode, revision: record.revision, activeMode: active.mode,
      restartRequired: record.mode !== active.mode });
  }
  async function save({ mode, revision }) {
    communicationPolicy(mode);
    return writeQueue.run(async () => {
      const current = await load();
      if (current.revision !== revision) throw Object.assign(new Error('Settings changed'), {status:409});
      const next = {version:1, mode, revision:revision+1};
      const temp = filename + '.' + randomUUID();
      try {
        await writeFile(temp, JSON.stringify(next), {flag:'wx', mode:0o600});
        await rename(temp, filename);
      } finally { await unlink(temp).catch(() => {}); }
      return describe(next);
    });
  }
  return Object.freeze({active, read:async () => describe(await load()), save});
}
