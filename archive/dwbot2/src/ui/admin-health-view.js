function safeText(value, maxLength = 80) {
  return typeof value === 'string' && value.trim()
    ? value.trim().slice(0, maxLength)
    : 'Unavailable';
}

function safeLocalDateTime(value) {
  if (typeof value !== 'string' || !value.trim()) return 'Unavailable';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return 'Unavailable';
  return new Date(timestamp).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0
    ? value.toLocaleString('en-US')
    : 'Unavailable';
}

function safeDuration(value) {
  return Number.isFinite(value) && value >= 0
    ? Math.round(value).toLocaleString('en-US') + ' ms'
    : 'Unavailable';
}

function formatDataDirectoryPermissions(value) {
  if (value === 'restricted-to-current-windows-account') return 'Restricted to current Windows account';
  if (value === 'not-applied-not-windows') return 'Windows ACL not applied on this platform';
  return 'Unavailable';
}
function formatWalCheckpoint(value) {
  if (!value || value.mode !== 'NOOP' ||
      !Number.isSafeInteger(value.busy) ||
      !Number.isSafeInteger(value.logFrames) || value.logFrames < 0 ||
      !Number.isSafeInteger(value.checkpointedFrames) || value.checkpointedFrames < 0) {
    return 'Unavailable';
  }
  const busy = value.busy === 0 ? 'clear' : 'busy';
  return value.checkpointedFrames.toLocaleString('en-US') + ' of ' +
    value.logFrames.toLocaleString('en-US') + ' WAL frames checkpointed; ' +
    'read-only NOOP snapshot, ' + busy;
}
function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return 'Unavailable';
  const bytes = Math.floor(value);
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let scaled = bytes;
  let unit = 0;
  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  const readable = unit === 0
    ? bytes.toLocaleString('en-US') + ' B'
    : scaled.toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' ' + units[unit];
  return readable + ' (' + bytes.toLocaleString('en-US') + ' bytes)';
}

function formatBackupStatus(value) {
  const backup = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const state = new Set(['scheduled', 'running', 'error', 'stopped', 'not_configured', 'first_run_setup_required', 'unavailable', 'invalid_credential']).has(backup.state)
    ? backup.state.replaceAll('_', ' ')
    : 'not configured';
  const present = backup.backupExists === true ? 'backup found' : backup.backupExists === false ? 'no backup found' : 'presence unknown';
  const age = Number.isFinite(backup.backupAgeMs) && backup.backupAgeMs >= 0
    ? Math.floor(backup.backupAgeMs / 3600000).toLocaleString('en-US') + (Math.floor(backup.backupAgeMs / 3600000) === 1 ? ' hour old' : ' hours old')
    : 'age unavailable';
  const invalid = Number.isSafeInteger(backup.invalidManagedCount) && backup.invalidManagedCount > 0
    ? '; ' + backup.invalidManagedCount.toLocaleString('en-US') + (backup.invalidManagedCount === 1 ? ' backup folder needs review' : ' backup folders need review')
    : '';
  return state + '; ' + present + '; ' + age + '; scheduled every 6 hours; retain up to 5 backups' + invalid;
}
function formatDiscordGatewayState(value) {
  const labels = {
    connected: 'Connected', connecting: 'Connecting', reconnecting: 'Reconnecting', unavailable: 'Unavailable',
    stopped: 'Stopped', not_started: 'Not started', not_enabled: 'Not enabled', configuration_required: 'Setup required',
    not_configured: 'Not configured', status_unavailable: 'Status unavailable',
  };
  return labels[value] || 'Status unavailable';
}
function formatDiscordReconnectAttempts(value) {
  if (!Number.isSafeInteger(value) || value < 0) return 'Unavailable';
  return value >= 99 ? '99+' : value.toLocaleString('en-US');
}
function formatReplayCatchup(value) {
  const labels = { ready: 'Up to date', syncing: 'Catching up', pending: 'More history queued', blocked: 'Needs attention' };
  return labels[value] || 'Not configured';
}
function formatAppealOutageTracking(value) {
  const labels = { ready: 'Ready', degraded: 'Needs attention', unavailable: 'Unavailable' };
  return labels[value] || 'Status unavailable';
}
function formatShipCatalogState(value) {
  if (value === 'ready') return 'Ready';
  if (value === 'local_game_data_required') return 'Missing; automatic replay ship class and tier mapping is unavailable';
  return 'Status unavailable';
}
function formatDatabaseIntegrity(value) {
  if (value === 'healthy') return 'Healthy';
  if (value === 'problem_detected') return 'Problem detected';
  return 'Unavailable';
}
function formatMigrationSafetyCopy(value) {
  if (value?.state === 'created') return 'Created and verified before schema updates';
  if (value?.state === 'not_required') return 'Not needed on the latest startup';
  return 'Status unavailable';
}
export function renderAdminPersistenceHealth(target, health, createElement = (tag) => document.createElement(tag)) {
  if (!target || typeof target.replaceChildren !== 'function' || typeof createElement !== 'function') {
    throw new Error('A local health display target is required.');
  }
  const source = health && typeof health === 'object' && !Array.isArray(health) ? health : {};
  const persistence = source.persistence && typeof source.persistence === 'object' && !Array.isArray(source.persistence)
    ? source.persistence
    : {};
  const queue = persistence.writeQueue && typeof persistence.writeQueue === 'object' && !Array.isArray(persistence.writeQueue)
    ? persistence.writeQueue
    : {};
  const discordGateway = source.discordGateway && typeof source.discordGateway === 'object' && !Array.isArray(source.discordGateway)
    ? source.discordGateway : {};
  const rows = [
    ['Database integrity', formatDatabaseIntegrity(persistence.databaseIntegrity)],
    ['Discord Gateway', formatDiscordGatewayState(discordGateway.state)],
    ['Discord last connected', safeLocalDateTime(discordGateway.lastConnectedAt)],
    ['Discord reconnect attempts', formatDiscordReconnectAttempts(discordGateway.reconnectAttempt)],
    ['Appeal deadline outage tracking', formatAppealOutageTracking(discordGateway.outageTrackingState)],
    ['Replay intake history', formatReplayCatchup(discordGateway.replayIntakeCatchup)],
    ['Replay ship mapping', formatShipCatalogState(source.shipCatalogs)],
    ['SQLite version', safeText(source.sqliteVersion)],
    ['Schema version', safeText(source.schemaVersion)],
    ['Journal mode', safeText(source.journalMode ?? persistence.journalMode)],
    ['Busy timeout', Number.isSafeInteger(persistence.busyTimeoutMs) && persistence.busyTimeoutMs >= 0 ? persistence.busyTimeoutMs.toLocaleString('en-US') + ' ms' : 'Unavailable'],
    ['Data folder access', formatDataDirectoryPermissions(persistence.dataDirectoryPermissions)],
    ['Migration safety copy', formatMigrationSafetyCopy(persistence.migrationSafetyCopy)],
    ['Migration copy cleanup warning', persistence.migrationSafetyCopy?.cleanupWarning ? safeText(persistence.migrationSafetyCopy.cleanupWarning, 240) : 'None'],
    ['Database file', formatBytes(persistence.databaseSizeBytes)],
    ['WAL file', formatBytes(persistence.walSizeBytes)],
    ['WAL checkpoint', formatWalCheckpoint(persistence.walCheckpoint)],
    ['Shared memory file', formatBytes(persistence.shmSizeBytes)],
    ['Free local disk', formatBytes(persistence.freeBytes)],
    ['Pending writes', safeCount(queue.pendingOperations)],
    ['Completed writes', safeCount(queue.completedOperations)],
    ['Failed writes', safeCount(queue.failedOperations)],
    ['Busy operations', safeCount(queue.busyFailures)],
    ['Last / longest write duration', safeDuration(queue.lastOperationDurationMs) + ' / ' + safeDuration(queue.maxOperationDurationMs)],
    ['Backup status', formatBackupStatus(persistence.backup)],
    ['Latest backup file', safeText(persistence.backup?.latestBackupName, 100)],
    ['Last successful backup', safeLocalDateTime(persistence.backup?.lastSuccessAt)],
    ['Last restore recorded', safeLocalDateTime(persistence.backup?.lastRestoreAt)],
    ['Next scheduled backup', safeLocalDateTime(persistence.backup?.nextRunAt)],
    ['Retained backup bundles', safeCount(persistence.backup?.retainedBundleCount)],
    ['Backup check warning', safeText(persistence.backup?.lastFailureMessage, 240)],
  ];
  const nodes = [];
  for (const [label, value] of rows) {
    const term = createElement('dt');
    term.textContent = label;
    const detail = createElement('dd');
    detail.textContent = value;
    nodes.push(term, detail);
  }
  target.replaceChildren(...nodes);
  return rows.length;
}
