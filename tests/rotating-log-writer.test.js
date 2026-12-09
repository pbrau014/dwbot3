import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createRotatingLogWriter } from '../src/runtime/rotating-log-writer.js';
import { setupRotatingConsoleLogs } from '../src/runtime/console-log-setup.js';

async function withDirectory(run) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-logs-'));
  try { await run(directory); } finally { await fs.rm(directory, { recursive: true, force: true }); }
}

function write(stream, value) {
  return new Promise((resolve, reject) => stream.write(value, (error) => error ? reject(error) : resolve()));
}

test('startup logs roll at the configured size and retain only the configured file count', async () => {
  await withDirectory(async (directory) => {
    const logger = await createRotatingLogWriter({ directory, fileName: 'startup.log', maxBytes: 1024, fileCount: 3 });
    await write(logger.stream, Buffer.alloc(700, 0x61));
    await write(logger.stream, Buffer.alloc(700, 0x62));
    await write(logger.stream, Buffer.alloc(700, 0x63));
    await write(logger.stream, Buffer.alloc(700, 0x64));
    await logger.close();
    const files = await fs.readdir(directory);
    assert.deepEqual(files.sort(), ['startup.log', 'startup.log.1', 'startup.log.2']);
    for (const file of files) assert.ok((await fs.stat(path.join(directory, file))).size <= 1024);
  });
});

test('single-file logs replace old data on rotation', async () => {
  await withDirectory(async (directory) => {
    const logger = await createRotatingLogWriter({ directory, fileName: 'startup.log', maxBytes: 1024, fileCount: 1 });
    const newest = Buffer.alloc(700, 0x62);
    try {
      await write(logger.stream, Buffer.alloc(700, 0x61));
      await write(logger.stream, newest);
    } finally {
      await logger.close();
    }
    assert.deepEqual(await fs.readdir(directory), ['startup.log']);
    assert.deepEqual(await fs.readFile(path.join(directory, 'startup.log')), newest);
  });
});

test('rolling logs reject unsafe filenames, directories, and size limits', async () => {
  await assert.rejects(createRotatingLogWriter({ directory: os.tmpdir(), fileName: '..\\outside.log' }), /configuration is invalid/);
  await assert.rejects(createRotatingLogWriter({ directory: 'relative', fileName: 'startup.log' }), /configuration is invalid/);
  await assert.rejects(createRotatingLogWriter({ directory: os.tmpdir(), fileName: 'startup.log', maxBytes: 1 }), /configuration is invalid/);
});

test('rolling logs refuse hard-linked files before opening or rotating them', async () => {
  await withDirectory(async (directory) => {
    const original = path.join(directory, 'protected-original');
    const file = path.join(directory, 'startup.log');
    await fs.writeFile(original, 'protected contents');
    await fs.link(original, file);
    await assert.rejects(createRotatingLogWriter({ directory, fileName: 'startup.log' }), /private regular file/);
    assert.equal(await fs.readFile(original, 'utf8'), 'protected contents');
    assert.equal((await fs.stat(original)).nlink, 2);
  });
});

test('rotation blocked by the filesystem reports the write failure and closes the stream', async () => {
  await withDirectory(async (directory) => {
    const logger = await createRotatingLogWriter({ directory, fileName: 'startup.log', maxBytes: 1024, fileCount: 2 });
    try {
      const first = Buffer.alloc(700, 0x61);
      await write(logger.stream, first);
      await fs.mkdir(path.join(directory, 'startup.log.1'));
      const closed = new Promise((resolve) => logger.stream.once('close', resolve));
      await assert.rejects(write(logger.stream, Buffer.alloc(700, 0x62)));
      await closed;
      assert.deepEqual(await fs.readFile(path.join(directory, 'startup.log')), first);
    } finally {
      await logger.close();
    }
  });
});

test('partial startup log initialization closes the first stream and continues on the original console', async () => {
  let closeCount = 0;
  const output = { stdout: { write() { return true; } }, stderr: { write() { return true; } } };
  const originalStdoutWrite = output.stdout.write;
  const originalStderrWrite = output.stderr.write;
  let fallback = '';
  const setup = await setupRotatingConsoleLogs({
    directory: os.tmpdir(), output,
    createWriter: async ({ fileName }) => {
      if (fileName === 'startup-errors.log') throw new Error('synthetic second-stream failure');
      return { stream: { on() {}, write() { return true; } }, async close() { closeCount += 1; } };
    },
    reportFallback: (message) => { fallback += message; },
  });
  assert.equal(setup.enabled, false);
  assert.equal(closeCount, 1);
  assert.equal(output.stdout.write, originalStdoutWrite);
  assert.equal(output.stderr.write, originalStderrWrite);
  assert.match(fallback, /continuing without file logging/);
});

test('startup logging rejects a relative folder with an actionable console notice', async () => {
  let fallback = '';
  const setup = await setupRotatingConsoleLogs({ directory: 'relative-log-folder', reportFallback: (message) => { fallback += message; } });
  assert.equal(setup.enabled, false);
  assert.match(fallback, /must be an absolute path/);
});

test('startup console redirection restores both streams after idempotent close', async () => {
  const output = { stdout: { write() { return true; } }, stderr: { write() { return true; } } };
  const originalStdoutWrite = output.stdout.write;
  const originalStderrWrite = output.stderr.write;
  const writes = [];
  const closes = [];
  const setup = await setupRotatingConsoleLogs({
    directory: os.tmpdir(), output,
    createWriter: async ({ fileName }) => ({
      stream: { on() {}, write(...args) { writes.push([fileName, ...args]); return true; } },
      async close() { closes.push(fileName); },
    }),
  });
  assert.equal(setup.enabled, true);
  output.stdout.write('start');
  output.stderr.write('error');
  await setup.close();
  await setup.close();
  assert.deepEqual(writes, [['startup.log', 'start'], ['startup-errors.log', 'error']]);
  assert.deepEqual(closes.sort(), ['startup-errors.log', 'startup.log']);
  assert.equal(output.stdout.write, originalStdoutWrite);
  assert.equal(output.stderr.write, originalStderrWrite);
});
