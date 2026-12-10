const MAX_DEFAULT_ENTRIES = 500;
const MAX_DEFAULT_FILE_BYTES = 64 * 1024 * 1024;

function safeReplayName(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 255 &&
    !/[\\/\0]/.test(value) && value !== '.' && value !== '..' &&
    value.toLowerCase().endsWith('.wowsreplay');
}

export async function listReplayFilesFromDirectory(directoryHandle, {
  maxEntries = MAX_DEFAULT_ENTRIES,
  maxFileBytes = MAX_DEFAULT_FILE_BYTES,
} = {}) {
  if (!directoryHandle || typeof directoryHandle.values !== 'function') {
    throw new TypeError('A directory handle is required.');
  }
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 ||
      !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1) {
    throw new TypeError('Picker bounds must be positive safe integers.');
  }

  const results = [];
  let seen = 0;
  for await (const entry of directoryHandle.values()) {
    seen += 1;
    if (seen > maxEntries) throw new RangeError('Replay directory listing is too large.');
    if (entry?.kind !== 'file' || !safeReplayName(entry.name) || typeof entry.getFile !== 'function') continue;

    const file = await entry.getFile();
    const filename = typeof file?.name === 'string' && safeReplayName(file.name) ? file.name : entry.name;
    const byteLength = Number(file?.size);
    const modified = Number(file?.lastModified);
    let reason = null;
    if (!Number.isSafeInteger(byteLength) || byteLength <= 0) reason = 'Replay file is empty or unreadable.';
    else if (byteLength > maxFileBytes) reason = `Replay exceeds the ${maxFileBytes}-byte limit.`;
    const descriptor = {
      filename,
      byteLength: Number.isSafeInteger(byteLength) && byteLength >= 0 ? byteLength : 0,
      lastModified: Number.isFinite(modified) && modified >= 0 ? modified : 0,
      selectable: reason === null,
      reason,
    };
    Object.defineProperty(descriptor, 'file', { value: file, enumerable: false });
    results.push(descriptor);
  }

  results.sort((left, right) => right.lastModified - left.lastModified || left.filename.localeCompare(right.filename));
  return results;
}

export function listReplayFilesFromFileList(fileList, {
  maxEntries = MAX_DEFAULT_ENTRIES,
  maxFileBytes = MAX_DEFAULT_FILE_BYTES,
} = {}) {
  if (!fileList || typeof fileList[Symbol.iterator] !== 'function') throw new TypeError('A file list is required.');
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 ||
      !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1) throw new TypeError('Picker bounds must be positive safe integers.');
  const results = [];
  let seen = 0;
  for (const file of fileList) {
    seen += 1;
    if (seen > maxEntries) throw new RangeError('Replay directory listing is too large.');
    if (!safeReplayName(file?.name)) continue;
    const byteLength = Number(file.size);
    const modified = Number(file.lastModified);
    const reason = !Number.isSafeInteger(byteLength) || byteLength <= 0 ? 'Replay file is empty or unreadable.' :
      byteLength > maxFileBytes ? `Replay exceeds the ${maxFileBytes}-byte limit.` : null;
    const descriptor = {
      filename: file.name,
      byteLength: Number.isSafeInteger(byteLength) && byteLength >= 0 ? byteLength : 0,
      lastModified: Number.isFinite(modified) && modified >= 0 ? modified : 0,
      selectable: reason === null,
      reason,
    };
    Object.defineProperty(descriptor, 'file', { value: file, enumerable: false });
    results.push(descriptor);
  }
  return results.sort((left, right) => right.lastModified - left.lastModified || left.filename.localeCompare(right.filename));
}
