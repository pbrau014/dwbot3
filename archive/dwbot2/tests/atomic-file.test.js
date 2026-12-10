import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileAtomically } from '../src/persistence/atomic-file.js';

test('atomic file writes replace only after the complete new file is ready', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-atomic-write-'));
  const target = path.join(directory, 'settings.json');
  try {
    await fs.writeFile(target, 'old settings');
    await writeFileAtomically(target, 'new settings');
    assert.equal(await fs.readFile(target, 'utf8'), 'new settings');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('atomic create-only writes do not overwrite a file created by a concurrent writer', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-atomic-create-'));
  const target = path.join(directory, 'settings.json');
  try {
    await writeFileAtomically(target, 'first value', { replace: false });
    await assert.rejects(writeFileAtomically(target, 'second value', { replace: false }), { code: 'EEXIST' });
    assert.equal(await fs.readFile(target, 'utf8'), 'first value');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('forced termination around publication leaves a complete old or new file', { timeout: 15000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-atomic-crash-'));
  const target = path.join(directory, 'settings.json');
  const helper = new URL('../src/persistence/atomic-file.js', import.meta.url).href;
  const source = `
    import fs from 'node:fs/promises';
    import { writeFileAtomically } from ${JSON.stringify(helper)};
    const [target, boundary] = process.argv.slice(1);
    const rename = fs.rename;
    fs.rename = async (...args) => {
      if (boundary === 'after') await rename(...args);
      process.send(boundary);
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    };
    await writeFileAtomically(target, '{"revision":"new"}');
  `;
  try {
    for (const boundary of ['before', 'after']) {
      await fs.writeFile(target, '{"revision":"old"}');
      const child = spawn(process.execPath, ['--input-type=module', '-e', source, target, boundary],
        { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
      const exited = once(child, 'exit');
      try {
        const reached = AbortSignal.timeout(5000);
        assert.equal(await Promise.race([
          once(child, 'message', { signal: reached }).then(([message]) => message),
          exited.then(() => 'exited early'),
        ]), boundary);
      } finally {
        child.kill('SIGKILL');
        await exited;
      }
      assert.equal(JSON.parse(await fs.readFile(target, 'utf8')).revision, boundary === 'before' ? 'old' : 'new');
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
