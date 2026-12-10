import { DatabaseSync, backup } from 'node:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startLocalServer } from '../src/runtime/http-server.js';

const sourcePath = process.argv[2];
if (!sourcePath || !path.isAbsolute(sourcePath)) {
  throw new Error('Pass an absolute path to a saved DWBOT SQLite database.');
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-saved-admin-browser-'));
const dataDir = path.join(root, 'data');
const copyPath = path.join(dataDir, 'db', 'dwbot.sqlite3');
let app;
let stopped = false;

async function stop() {
  if (stopped) return;
  stopped = true;
  try {
    await app?.close();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

try {
  await fs.mkdir(path.dirname(copyPath), { recursive: true });
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    await backup(source, copyPath);
  } finally {
    source.close();
  }

  app = await startLocalServer({
    dataDir,
    port: 0,
    backupDestinationDirectory: path.join(root, 'backups'),
  });

  console.log(JSON.stringify({ url: app.launchUrl, sourceOpenedReadOnly: true, credentials: 'no credential store' }));
  process.once('SIGINT', async () => {
    await stop();
    process.exit(0);
  });
  process.once('SIGTERM', async () => {
    await stop();
    process.exit(0);
  });
  await new Promise(() => {});
} finally {
  await stop();
}
