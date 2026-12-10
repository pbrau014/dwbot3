import { resolveDataDirectory } from '../persistence/database.js';
import { requestOwnerInstanceStop } from './owner-interface-activation.js';

const result = await requestOwnerInstanceStop({ dataDir: resolveDataDirectory() });
if (result.state === 'stop_requested') {
  console.log('DWBOT is closing safely. Its local database and background services are being shut down.');
} else if (result.state === 'not_running') {
  console.log('DWBOT is not running.');
} else {
  console.error('DWBOT could not be stopped safely. No process was terminated. Close the current DWBOT window normally or restart Windows, then try again.');
  process.exitCode = 1;
}
