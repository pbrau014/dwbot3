import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** Write a complete sibling file before publishing it at its final path. */
export async function writeFileAtomically(filePath, data, { mode = 0o600, replace = true } = {}) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !Number.isInteger(mode) || mode < 0 || mode > 0o777 ||
      typeof replace !== 'boolean' || !(typeof data === 'string' || Buffer.isBuffer(data) || ArrayBuffer.isView(data))) {
    throw new Error('Atomic file-write settings are invalid.');
  }
  const directory = path.dirname(filePath);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const temporaryPath = path.join(directory, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await fs.open(temporaryPath, 'wx', mode);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = null;
    if (replace) {
      // Windows can hold the previous manifest briefly after a reader closes it.
      for (let attempt = 0; ; attempt++) {
        try { await fs.rename(temporaryPath, filePath); break; }
        catch (error) {
          if (process.platform !== 'win32' || !['EPERM','EBUSY','EACCES'].includes(error.code) || attempt >= 7) throw error;
          await delay(20 * 2 ** attempt);
        }
      }
    }
    else {
      await fs.link(temporaryPath, filePath);
      await fs.unlink(temporaryPath);
    }
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fs.rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
}
