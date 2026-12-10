import test from 'node:test';
import assert from 'node:assert/strict';
import { listReplayFilesFromDirectory, listReplayFilesFromFileList } from '../src/ui/replay-folder-picker.js';

function file(name, size, lastModified, extra = {}) {
  return Object.freeze({ name, size, lastModified, type: 'application/octet-stream', ...extra });
}
function entry(name, fileValue, kind = 'file') {
  return Object.freeze({ kind, name, async getFile() { return fileValue; } });
}
function directory(entries) {
  return Object.freeze({ async *values() { for (const value of entries) yield value; } });
}

test('lists only top-level replay files newest-first and exposes no directory path', async () => {
  const newest = file('battle-new.wowsreplay', 300, 200);
  const older = file('battle-old.WOWSREPLAY', 200, 100, { webkitRelativePath: 'private/path/battle-old.WOWSREPLAY' });
  const items = await listReplayFilesFromDirectory(directory([
    entry('subfolder', null, 'directory'),
    entry('notes.txt', file('notes.txt', 40, 500)),
    entry(older.name, older),
    entry(newest.name, newest),
  ]));
  assert.deepEqual(items.map((item) => item.filename), ['battle-new.wowsreplay', 'battle-old.WOWSREPLAY']);
  assert.equal(items[0].file, newest);
  assert.equal(Object.hasOwn(items[1], 'webkitRelativePath'), false);
  assert.equal(JSON.stringify(items).includes('private/path'), false);
});

test('keeps newest first for duplicate timestamps with a stable filename tie-break', async () => {
  const items = await listReplayFilesFromDirectory(directory([
    entry('z.wowsreplay', file('z.wowsreplay', 10, 500)),
    entry('a.wowsreplay', file('a.wowsreplay', 10, 500)),
  ]));
  assert.deepEqual(items.map((item) => item.filename), ['a.wowsreplay', 'z.wowsreplay']);
});

test('marks empty and oversized replay files as unavailable instead of hiding them', async () => {
  const items = await listReplayFilesFromDirectory(directory([
    entry('empty.wowsreplay', file('empty.wowsreplay', 0, 100)),
    entry('huge.wowsreplay', file('huge.wowsreplay', 9_000_000, 200)),
  ]), { maxFileBytes: 1_000_000 });
  assert.deepEqual(items.map((item) => item.selectable), [false, false]);
  assert.match(items.find((item) => item.filename === 'empty.wowsreplay').reason, /empty/i);
  assert.match(items.find((item) => item.filename === 'huge.wowsreplay').reason, /limit|size/i);
});

test('rejects malformed picker inputs, unsafe names, and directory listings over the bound', async () => {
  await assert.rejects(() => listReplayFilesFromDirectory(null), /directory handle/i);
  const unsafe = await listReplayFilesFromDirectory(directory([
    entry('../escape.wowsreplay', file('../escape.wowsreplay', 5, 100)),
  ]));
  assert.equal(unsafe.length, 0);
  await assert.rejects(() => listReplayFilesFromDirectory(directory([
    entry('a.wowsreplay', file('a.wowsreplay', 5, 100)),
    entry('b.wowsreplay', file('b.wowsreplay', 5, 90)),
  ]), { maxEntries: 1 }), /listing is too large/i);
});

test('lists fallback folder-picker files newest-first without exposing relative folder names', () => {
  const files = [
    file('older.wowsreplay', 50, 100, { webkitRelativePath: 'C:/private/Replays/older.wowsreplay' }),
    file('note.txt', 40, 300),
    file('newer.wowsreplay', 60, 200),
  ];
  const descriptors = listReplayFilesFromFileList(files);
  assert.deepEqual(descriptors.map((item) => item.filename), ['newer.wowsreplay', 'older.wowsreplay']);
  assert.equal(descriptors[0].file, files[2]);
  assert.equal(JSON.stringify(descriptors).includes('C:/private'), false);
});

test('stops consuming a fallback file list immediately after the configured limit', () => {
  let consumed = 0;
  const files = {
    *[Symbol.iterator]() {
      while (true) {
        consumed += 1;
        yield file(`battle-${consumed}.wowsreplay`, 10, consumed);
      }
    },
  };
  assert.throws(() => listReplayFilesFromFileList(files, { maxEntries: 2 }), /listing is too large/i);
  assert.equal(consumed, 3);
});
