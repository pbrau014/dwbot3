import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderAdminPersistenceHealth } from '../src/ui/admin-health-view.js';

function createElement(tagName) {
  return {
    tagName, children: [],
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    set textContent(value) { this._textContent = value; },
    get textContent() { return this._textContent; },
  };
}

function getRows(target) {
  const rows = [];
  for (let i = 0; i < target.children.length; i += 2) {
    rows.push([target.children[i].textContent, target.children[i + 1].textContent]);
  }
  return rows;
}

test('renders only non-sensitive SQLite, local disk, and write-queue status fields', () => {
  const target = createElement('dl');
  const rendered = renderAdminPersistenceHealth(target, {
    shipCatalogs: 'local_game_data_required',
    sqliteVersion: '3.52.0', schemaVersion: '0017', journalMode: 'wal',
    persistence: {
      databaseIntegrity: 'healthy',
      databaseSizeBytes: 2048, walSizeBytes: 512, shmSizeBytes: 128, freeBytes: 1048576,
      busyTimeoutMs: 5000, dataDirectoryPermissions: 'restricted-to-current-windows-account',
      migrationSafetyCopy: { state: 'created', cleanupWarning: 'Some old migration safety copies could not be removed; the newest five remain available.' },
      walCheckpoint: { mode: 'NOOP', busy: 0, logFrames: 12, checkpointedFrames: 9 },
      writeQueue: { pendingOperations: 1, completedOperations: 24, failedOperations: 2, busyFailures: 1, lastOperationDurationMs: 9, maxOperationDurationMs: 104 },
      databasePath: 'C:\\private\\event.sqlite3',
    },
    databasePath: 'C:\\private\\event.sqlite3',
  }, createElement);
  assert.equal(rendered, 31);
  const rows = getRows(target);
  assert.ok(rows.some(([label, value]) => label === 'Database integrity' && value === 'Healthy'));
  assert.ok(rows.some(([label, value]) => label === 'Replay ship mapping' && value === 'Missing; automatic replay ship class and tier mapping is unavailable'));
  assert.ok(rows.some(([label, value]) => label === 'SQLite version' && value === '3.52.0'));
  assert.ok(rows.some(([label, value]) => label === 'Database file' && value.includes('2 KiB')));
  assert.ok(rows.some(([label, value]) => label === 'Free local disk' && value.includes('1 MiB')));
  assert.ok(rows.some(([label, value]) => label === 'Busy operations' && value === '1'));
  assert.ok(rows.some(([label, value]) => label === 'Data folder access' && value === 'Restricted to current Windows account'));
  assert.ok(rows.some(([label, value]) => label === 'Migration safety copy' && value === 'Created and verified before schema updates'));
  assert.ok(rows.some(([label, value]) => label === 'Migration copy cleanup warning' && /newest five remain/.test(value)));
  assert.ok(rows.some(([label, value]) => label === 'WAL checkpoint' && /9 of 12/.test(value)));
  assert.ok(rows.some(([label, value]) => label === 'Backup status' && /scheduled every 6 hours; retain up to 5 backups/.test(value)));
  assert.ok(rows.some(([label]) => label === 'Last successful backup'));
  assert.ok(rows.some(([label]) => label === 'Last restore recorded'));
  assert.ok(rows.some(([label]) => label === 'Next scheduled backup'));
  assert.ok(rows.some(([label]) => label === 'Retained backup bundles'));
  assert.equal(target.children.map((node) => node.textContent).join(' ').includes('private'), false);
  assert.ok(target.children.every((node) => node.innerHTML === undefined));
});

test('handles incomplete runtime metrics without claiming a backup exists', () => {
  const target = createElement('dl');
  const rendered = renderAdminPersistenceHealth(target, {
    persistence: { freeBytes: null, writeQueue: null },
  }, createElement);
  assert.equal(rendered, 31);
  const rows = getRows(target);
  assert.ok(rows.some(([label, value]) => label === 'Free local disk' && value === 'Unavailable'));
  assert.ok(rows.some(([label, value]) => label === 'Data folder access' && value === 'Unavailable'));
  assert.ok(rows.some(([label, value]) => label === 'Migration safety copy' && value === 'Status unavailable'));
  assert.ok(rows.some(([label, value]) => label === 'WAL checkpoint' && value === 'Unavailable'));
  assert.ok(rows.some(([label, value]) => label === 'Backup status' && /not configured/.test(value)));
});

test('shows bounded Discord Gateway connection health without exposing endpoint or credential data', () => {
  const target = createElement('dl');
  const rendered = renderAdminPersistenceHealth(target, {
    discordGateway: { state: 'connected', lastConnectedAt: '2026-11-14T12:00:00.000Z', reconnectAttempt: 0, replayIntakeCatchup: 'pending', outageTrackingState: 'ready',
      endpoint: 'wss://secret.example/?token=do-not-show', botToken: 'do-not-show' },
  }, createElement);
  assert.equal(rendered, 31);
  const rows = getRows(target);
  assert.ok(rows.some(([label, value]) => label === 'Discord Gateway' && value === 'Connected'));
  assert.ok(rows.some(([label, value]) => label === 'Discord last connected' && value === new Date('2026-11-14T12:00:00.000Z').toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })));
  assert.ok(rows.some(([label, value]) => label === 'Discord reconnect attempts' && value === '0'));
  assert.ok(rows.some(([label, value]) => label === 'Replay intake history' && value === 'More history queued'));
  assert.ok(rows.some(([label, value]) => label === 'Appeal deadline outage tracking' && value === 'Ready'));
  assert.ok(rows.some(([label, value]) => label === 'Replay ship mapping' && value === 'Status unavailable'));
  assert.equal(target.children.map((node) => node.textContent).join(' ').includes('secret.example'), false);
  assert.equal(target.children.map((node) => node.textContent).join(' ').includes('do-not-show'), false);
});

test('renders a saturated Discord retry count as an open-ended total', () => {
  const target = createElement('dl');
  renderAdminPersistenceHealth(target, { discordGateway: {
    state: 'reconnecting', lastConnectedAt: null, reconnectAttempt: 99,
  } }, createElement);
  const rows = getRows(target);
  assert.ok(rows.some(([label, value]) => label === 'Discord Gateway' && value === 'Reconnecting'));
  assert.ok(rows.some(([label, value]) => label === 'Discord reconnect attempts' && value === '99+'));
});

test('owner control page states the selected backup policy and points to live scheduler evidence', async () => {
  const html = await readFile(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  assert.match(html, /<details class="admin-health-details">[\s\S]*?View storage, connection, and backup details[\s\S]*?id="admin-persistence-health"/);
  assert.match(html, /readable, unencrypted backup bundles every six hours/);
  assert.match(html, /every six hours/);
  assert.match(html, /keeps up to five verified managed copies/);
  assert.match(html, /persistence status panel shows the last successful backup/);
  assert.match(html, /last restore record/);
});


