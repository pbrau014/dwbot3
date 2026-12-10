import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function canonicalPath(value) {
  try { return fs.realpathSync(path.resolve(value)); }
  catch { throw new Error('Synthetic test mode requires an existing disposable data folder.'); }
}

export function assertSyntheticTestDataDirectory({ env = process.env, dataDirectory, temporaryDirectory = os.tmpdir(), homeDirectory = os.homedir() } = {}) {
  if (env?.DWBOT_SIMULATION_MODE === '1' && env?.DWBOT_TEST_MODE !== '1') {
    throw new Error('Simulation mode requires DWBOT_TEST_MODE=1 so it cannot access production credentials or data.');
  }
  if (env?.DWBOT_TEST_MODE !== '1') return null;
  const configuredDataDirectory = dataDirectory || env.DWBOT_DATA_DIR;
  if (typeof configuredDataDirectory !== 'string' || !path.isAbsolute(configuredDataDirectory)) {
    throw new Error('Synthetic test mode requires DWBOT_DATA_DIR to point to an existing folder under the Windows temporary directory.');
  }

  const tempRoot = canonicalPath(temporaryDirectory);
  const canonicalDataDirectory = canonicalPath(configuredDataDirectory);
  if (canonicalDataDirectory === tempRoot || !isWithin(tempRoot, canonicalDataDirectory)) {
    throw new Error('Synthetic test data must be inside a dedicated folder under the Windows temporary directory.');
  }

  const localAppData = typeof env.LOCALAPPDATA === 'string' && path.isAbsolute(env.LOCALAPPDATA)
    ? env.LOCALAPPDATA : path.join(homeDirectory, 'AppData', 'Local');
  const normalDataDirectory = path.resolve(localAppData, 'DWBOT', 'data');
  let canonicalNormalDataDirectory = normalDataDirectory;
  try { canonicalNormalDataDirectory = fs.realpathSync(normalDataDirectory); } catch {}
  if (isWithin(canonicalDataDirectory, canonicalNormalDataDirectory) || isWithin(canonicalNormalDataDirectory, canonicalDataDirectory)) {
    throw new Error('Synthetic test data must not overlap the normal DWBOT data folder.');
  }
  return canonicalDataDirectory;
}
