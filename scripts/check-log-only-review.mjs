// The historical scratch profile submitted a raw participant log. Exercise the
// supported organizer receipt flow instead, using isolated synthetic evidence.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const suites = [
  'organizer-log-evidence.test.js',
  'log-result-review-freshness.test.js',
  'python-log-candidate-parser.test.js',
  'replay-submissions.test.js',
].map(name => fileURLToPath(new URL('../tests/' + name, import.meta.url)));

const result = spawnSync(process.execPath, ['--test', ...suites], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
