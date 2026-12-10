import fs from 'node:fs';
import { openDatabase } from '../persistence/database.js';

const opened = openDatabase();
try {
  const schemaVersion = opened.schemaVersion;
  let freeBytes = null;
  try {
    const stats = fs.statfsSync(opened.dataDir);
    freeBytes = Number(stats.bavail) * Number(stats.bsize);
  } catch {}
  const databaseSizeBytes = fs.existsSync(opened.databasePath) ? fs.statSync(opened.databasePath).size : 0;
  const walPath = opened.databasePath + '-wal';
  const walSizeBytes = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
  console.log(JSON.stringify({
    application: 'DWBOT',
    dataDirectory: opened.dataDir,
    databasePath: opened.databasePath,
    sqliteVersion: opened.connection.sqliteVersion,
    schemaVersion,
    journalMode: opened.connection.journalMode,
    foreignKeys: opened.connection.foreignKeys === 1,
    synchronous: opened.connection.synchronous,
    busyTimeoutMs: opened.connection.busyTimeoutMs,
    databaseSizeBytes,
    walSizeBytes,
    freeBytes,
    status: 'ready',
  }, null, 2));
} finally {
  opened.close();
}
