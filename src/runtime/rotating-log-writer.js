import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Writable } from 'node:stream';
import { assertLocalDataPath, assertPrivateDataFile } from '../persistence/local-data-path.js';

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

export async function createRotatingLogWriter({ directory, fileName, maxBytes = DEFAULT_MAX_BYTES, fileCount = 3 } = {}) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || typeof fileName !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.(?:log|jsonl)$/.test(fileName) ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1024 || !Number.isSafeInteger(fileCount) || fileCount < 1 || fileCount > 10) {
    throw new TypeError('Rolling log configuration is invalid.');
  }
  const root = assertLocalDataPath(directory);
  const currentPath = path.join(root, fileName);
  const getPath = (index) => index === 0 ? currentPath : `${currentPath}.${index}`;
  function verifyFiles() {
    for (let index = 0; index < fileCount; index += 1) assertPrivateDataFile(getPath(index));
  }
  verifyFiles();
  await mkdir(root, { recursive: true, mode: 0o700 });
  let handle = null;
  let byteCount = 0;

  async function closeCurrent() {
    if (!handle) return;
    const previous = handle;
    handle = null;
    await previous.close();
  }

  async function rotate() {
    await closeCurrent();
    verifyFiles();
    for (let index = fileCount - 1; index >= 1; index -= 1) {
      const source = getPath(index - 1);
      const destination = getPath(index);
      await rm(destination, { force: true });
      try {
        const info = await stat(source);
        if (info.isFile() && info.size <= maxBytes) await rename(source, destination);
        else if (info.isFile()) await rm(source, { force: true });
      } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    }
    handle = await open(currentPath, fileCount === 1 ? 'w' : 'a', 0o600);
    byteCount = 0;
  }

  try {
    const info = await stat(currentPath);
    byteCount = info.isFile() ? info.size : 0;
    if (!info.isFile() || byteCount > maxBytes) await rotate();
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    handle = await open(currentPath, 'a', 0o600);
    byteCount = 0;
  }

  const writer = new Writable({
    write(chunk, encoding, callback) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
      const writeChunk = async () => {
        if (byteCount + bytes.length > maxBytes) await rotate();
        const bounded = bytes.length > maxBytes ? bytes.subarray(bytes.length - maxBytes) : bytes;
        if (!handle) {
          assertPrivateDataFile(currentPath);
          handle = await open(currentPath, 'a', 0o600);
        }
        await handle.writeFile(bounded);
        byteCount += bounded.length;
      };
      writeChunk().then(() => callback(), callback);
    },
    final(callback) {
      closeCurrent().then(() => callback(), callback);
    },
    destroy(error, callback) {
      closeCurrent().then(() => callback(error), callback);
    },
  });

  // The write callback reports I/O failures to the caller. Consume the stream's
  // second notification so a failed log write cannot terminate the application.
  writer.on('error', () => {});

  return Object.freeze({
    stream: writer,
    directory: root,
    close: () => new Promise((resolve, reject) => {
      if (writer.destroyed || writer.writableEnded) { resolve(); return; }
      writer.once('error', reject);
      writer.end(resolve);
    }),
  });
}
