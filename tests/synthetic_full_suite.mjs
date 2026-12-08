import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;

function run(label, args) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(node, args, {
    cwd: projectRoot,
    stdio: 'inherit',
    windowsHide: true,
    timeout: 10 * 60 * 1000,
  });
  if (result.error) {
    console.error(`${label} could not complete: ${result.error.message}`);
    process.exitCode = 1;
    return false;
  }
  if (result.status !== 0) {
    console.error(`${label} failed with exit code ${result.status ?? 'unknown'}.`);
    process.exitCode = result.status || 1;
    return false;
  }
  return true;
}

const selectedTests = [
  'tests/image-intake.test.js',
  'tests/image-artifact-repository.test.js',
  'tests/replay-contract.test.js',
  'tests/replay-submissions.test.js',
  'tests/replay-result-artifact-verification.test.js',
  'tests/discord-replay-intake.test.js',
  'tests/discord-replay-intake-catchup.test.js',
  'tests/discord-replay-intake-cursors-repository.test.js',
  'tests/submission-upload.test.js',
  'tests/submissions.test.js',
  'tests/submission-artifacts.test.js',
  'tests/submission-repository.test.js',
  'tests/persistence.test.js',
  'tests/persistence-health.test.js',
  'tests/atomic-file.test.js',
  'tests/backup.test.js',
  'tests/backup-restore-cli.test.js',
  'tests/backup-plaintext.test.js',
  'tests/instance-lock-process-identity.test.js',
  'tests/active-session-sleep-guard.test.js',
  'tests/participant-roster-export.test.js',
  'tests/participant-roster-export-api.test.js',
  'tests/support-bundle.test.js',
  'tests/participant-browser-diagnostics.test.js',
  'tests/participant-evidence-tab-sync.test.js',
  'tests/participant-snapshot-persistence.test.js',
  'tests/participant-replay-delivery.test.js',
  'tests/participant-replay-http-integration.test.js',
  'tests/participant-read-only-gateway.test.js',
  'tests/participant-read-only-gateway-server.test.js',
  'tests/participant-event-profile-store.test.js',
  'tests/participant-diagnostics-log.test.js',
  'tests/participant-diagnostics-api.test.js',
  'tests/participant-data-migration.test.js',
  'tests/participant-session-recovery.test.js',
  'tests/participant-feed.test.js',
  'tests/rotating-log-writer.test.js',
  'tests/discord-rest-client.test.js',
  'tests/discord-gateway-sessions-repository.test.js',
  'tests/participant-viewer-gateway-score.test.js',
  'tests/local-api-routes.test.js',
];

if (!run('Generate adversarial intake fixtures', ['tests/generate_synthetic_data.mjs'])) process.exit();
if (!run('Validate every generated intake fixture', ['tests/run_synthetic_sweep.mjs'])) process.exit();
run('Run persistence, concurrency, Discord, and export regressions', [
  '--test', '--test-concurrency=1', ...selectedTests,
]);
