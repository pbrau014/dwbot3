import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveReplayPythonExecutable } from './runtime-path.js';

const MAX_BRIDGE_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_BRIDGE_ERROR_BYTES = 8 * 1024;
const DEFAULT_TIMEOUT_MS = 45_000;
const RUNTIME_PROBE_TIMEOUT_MS = 3_000;
const MAX_RUNTIME_PROBE_BYTES = 4 * 1024;
const EXPECTED_PARSER_VERSION = '0.1.4';
const EXPECTED_PYTHON_VERSION = '3.15.2';
const EXPECTED_DEPENDENCIES = Object.freeze({ construct: '2.10.70', lxml: '6.1.3', pycryptodome: '4.4.0' });
const RUNTIME_PROBE = "import importlib.metadata as m,json,struct,sys; import wows_replay_parser,construct,lxml,Crypto; print(json.dumps({'pythonVersion':'.'.join(map(str,sys.version_info[:3])),'parserVersion':m.version('wows-replay-parser'),'platform':sys.platform,'pointerBits':struct.calcsize('P')*8,'packages':{name:m.version(name) for name in ['wows-replay-parser','construct','lxml','pycryptodome']}}))";

function isWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function parseBridgeResponse(bytes) {
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error('Replay parser returned invalid structured output.'); }
  if (!value || value.parser?.name !== 'wows-replay-parser' || typeof value.parser.version !== 'string' ||
      !value.replay || typeof value.replay !== 'object' || Array.isArray(value.replay)) {
    throw new Error('Replay parser output is missing its provenance or replay metadata.');
  }
  if (typeof value.rawResultBase64 !== 'string' || value.rawResultBase64.length > 16 * 1024 * 1024) {
    throw new Error('Replay parser output has an invalid raw result artifact.');
  }
  const rawResultBytes = Buffer.from(value.rawResultBase64, 'base64');
  if (rawResultBytes.toString('base64') !== value.rawResultBase64) throw new Error('Replay parser output has invalid base64 data.');
  return Object.freeze({ parser: value.parser, replay: value.replay, rawResultBytes });
}

function parseArenaIdBridgeResponse(bytes, includeAccount = false) {
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error('Replay metadata parser returned invalid structured output.'); }
  const topKeys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join(',') : '';
  const parserKeys = value?.parser && typeof value.parser === 'object' && !Array.isArray(value.parser)
    ? Object.keys(value.parser).sort().join(',') : '';
  if (topKeys !== (includeAccount ? 'accountDbId,arenaUniqueId,parser' : 'arenaUniqueId,parser') ||
      (includeAccount && (typeof value.accountDbId !== 'string' || !/^[1-9][0-9]{0,23}$/.test(value.accountDbId))) || parserKeys !== 'name,version' ||
      value.parser.name !== 'wows-replay-parser' || typeof value.parser.version !== 'string' ||
      !/^\d+\.\d+\.\d+$/.test(value.parser.version) ||
      typeof value.arenaUniqueId !== 'string' || !/^\d{1,40}$/.test(value.arenaUniqueId) || /^0+$/.test(value.arenaUniqueId)) {
    throw new Error('Replay metadata output does not match the requested identity fields.');
  }
  return Object.freeze({ parser: Object.freeze({ name: value.parser.name, version: value.parser.version }), arenaUniqueId: value.arenaUniqueId,
    ...(includeAccount ? { accountDbId: value.accountDbId } : {}) });
}

function parseOrganizerOccurrenceResponse(bytes) {
  const { mapName, battleMode, battleStartUtc, realm, ...identity } = JSON.parse(bytes.toString('utf8'));
  if (!['NA', 'EU', 'ASIA'].includes(realm) || typeof mapName !== 'string' || !/^[A-Za-z0-9_./-]{1,160}$/.test(mapName) ||
      typeof battleMode !== 'string' || !/^[A-Za-z0-9_]{1,80}$/.test(battleMode) ||
      typeof battleStartUtc !== 'string' || !Number.isFinite(Date.parse(battleStartUtc)) ||
      new Date(battleStartUtc).toISOString() !== battleStartUtc) {
    throw new Error('Replay occurrence metadata is invalid.');
  }
  return Object.freeze({ ...parseArenaIdBridgeResponse(Buffer.from(JSON.stringify(identity)), true),
    mapName, battleMode, battleStartUtc, realm });
}

export function createReplayParser({
  gameDataRoot = process.env.DWBOT_GAME_DATA_ROOT,
  pythonExecutable = resolveReplayPythonExecutable(),
  scriptPath = fileURLToPath(new URL('./python/replay_parser_bridge.py', import.meta.url)),
  artifactRoot,
  spawnImpl = spawn,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = MAX_BRIDGE_OUTPUT_BYTES,
} = {}) {
  if (typeof pythonExecutable !== 'string' || !pythonExecutable.trim() || /[\r\n\0]/.test(pythonExecutable) ||
      typeof scriptPath !== 'string' || !path.isAbsolute(scriptPath) ||
      typeof artifactRoot !== 'string' || !path.isAbsolute(artifactRoot) ||
      typeof spawnImpl !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 ||
      !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1024 || maxOutputBytes > MAX_BRIDGE_OUTPUT_BYTES) {
    throw new Error('Replay parser runtime configuration is invalid.');
  }
  const absoluteRoot = path.resolve(artifactRoot);
  const absoluteScript = path.resolve(scriptPath);
  let runtimeStatusPromise = null;

  function getRuntimeStatus() {
    if (runtimeStatusPromise) return runtimeStatusPromise;
    runtimeStatusPromise = new Promise((resolve) => {
      let child;
      let settled = false;
      let outputBytes = 0;
      const output = [];
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(Object.freeze(value));
      };
      const timer = setTimeout(() => {
        try { child?.kill('SIGTERM'); } catch {}
        finish({ state: 'unavailable', pythonVersion: null, parserVersion: null, platform: null, pointerBits: null });
      }, RUNTIME_PROBE_TIMEOUT_MS);
      try {
        child = spawnImpl(pythonExecutable, ['-c', RUNTIME_PROBE], {
          cwd: absoluteRoot,
          env: {
            PATH: process.env.PATH || '',
            SystemRoot: process.env.SystemRoot || '',
            WINDIR: process.env.WINDIR || '',
            TEMP: process.env.TEMP || '',
            TMP: process.env.TMP || '',
            PYTHONUTF8: '1',
            PYTHONDONTWRITEBYTECODE: '1',
            PYTHONNOUSERSITE: '1',
          },
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      } catch {
        finish({ state: 'unavailable', pythonVersion: null, parserVersion: null, platform: null, pointerBits: null });
        return;
      }
      child.stdout.on('data', (chunk) => {
        outputBytes += chunk.length;
        if (outputBytes > MAX_RUNTIME_PROBE_BYTES) {
          try { child.kill('SIGTERM'); } catch {}
          finish({ state: 'unavailable', pythonVersion: null, parserVersion: null, platform: null, pointerBits: null });
          return;
        }
        output.push(Buffer.from(chunk));
      });
      child.once('error', () => finish({ state: 'unavailable', pythonVersion: null, parserVersion: null }));
      child.once('close', (code) => {
        if (settled) return;
        if (code !== 0) {
          finish({ state: 'unavailable', pythonVersion: null, parserVersion: null, platform: null, pointerBits: null });
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(output).toString('utf8'));
          const pythonVersion = typeof parsed.pythonVersion === 'string' && /^\d+\.\d+\.\d+$/.test(parsed.pythonVersion) ? parsed.pythonVersion : null;
          const parserVersion = typeof parsed.parserVersion === 'string' && /^\d+\.\d+\.\d+$/.test(parsed.parserVersion) ? parsed.parserVersion : null;
          const platform = parsed.platform === 'win32' ? 'win32' : null;
          const pointerBits = Number.isSafeInteger(parsed.pointerBits) ? parsed.pointerBits : null;
          const packages = parsed.packages && typeof parsed.packages === 'object' && !Array.isArray(parsed.packages) ? parsed.packages : null;
          const parserPackageMatches = packages?.['wows-replay-parser'] === EXPECTED_PARSER_VERSION;
          const dependenciesMatch = Object.entries(EXPECTED_DEPENDENCIES).every(([name, version]) => packages?.[name] === version);
          const supportedRuntime = pythonVersion === EXPECTED_PYTHON_VERSION && platform === 'win32' && pointerBits === 64;
          const state = parserVersion === EXPECTED_PARSER_VERSION && parserPackageMatches && dependenciesMatch && supportedRuntime ? 'ready' : 'version_mismatch';
          finish({ state, pythonVersion, parserVersion, platform, pointerBits });
        } catch {
          finish({ state: 'unavailable', pythonVersion: null, parserVersion: null, platform: null, pointerBits: null });
        }
      });
    });
    return runtimeStatusPromise;
  }

  async function invokeBridge({ replayPath, mode = null } = {}) {
    if (typeof replayPath !== 'string' || !path.isAbsolute(replayPath)) throw new Error('A managed local replay artifact path is required.');
    const absoluteReplay = path.resolve(replayPath);
    if (!isWithin(absoluteReplay, absoluteRoot) || absoluteReplay === absoluteRoot) {
      throw new Error('Replay parser accepts files from managed local artifact storage only.');
    }

    const runtimeStatus = await getRuntimeStatus();
    if (runtimeStatus.state !== 'ready') {
      throw Object.assign(new Error('Pinned replay parser runtime is unavailable or mismatched.'), { code: 'runtime_unavailable' });
    }

    const env = Object.freeze({
      ...(gameDataRoot ? { DWBOT_GAME_DATA_ROOT: gameDataRoot } : {}),
      PATH: process.env.PATH || '',
      SystemRoot: process.env.SystemRoot || '',
      WINDIR: process.env.WINDIR || '',
      TEMP: process.env.TEMP || '',
      TMP: process.env.TMP || '',
      PYTHONUTF8: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONNOUSERSITE: '1',
    });

    return new Promise((resolve, reject) => {
      let child;
      let settled = false;
      let outputBytes = 0;
      let stderrBytes = 0;
      const output = [];
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value);
      };
      const kill = () => { try { child?.kill('SIGTERM'); } catch {} };
      const timer = setTimeout(() => {
        kill();
        finish(new Error('Replay parser timed out.'));
      }, timeoutMs);

      try {
        child = spawnImpl(pythonExecutable, [absoluteScript], {
          cwd: absoluteRoot,
          env,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch {
        finish(new Error('Local replay parser could not be started.'));
        return;
      }
      child.stdout.on('data', (chunk) => {
        outputBytes += chunk.length;
        if (outputBytes > maxOutputBytes) {
          kill();
          finish(new Error('Replay parser output exceeded the local size limit.'));
          return;
        }
        output.push(Buffer.from(chunk));
      });
      child.stderr.on('data', (chunk) => { stderrBytes = Math.min(MAX_BRIDGE_ERROR_BYTES, stderrBytes + chunk.length); });
      child.once('error', () => finish(new Error('Local replay parser could not be started.')));
      child.once('close', (code) => {
        if (settled) return;
        if (code !== 0) {
          finish(new Error(stderrBytes ? 'Local replay parser could not read this replay.' : 'Local replay parser is unavailable.'));
          return;
        }
        try {
          const response = Buffer.concat(output);
          finish(null, mode === 'organizer-occurrence-only' ? parseOrganizerOccurrenceResponse(response) :
            mode ? parseArenaIdBridgeResponse(response, mode === 'organizer-identity-only') : parseBridgeResponse(response));
        }
        catch (error) { finish(error); }
      });
      try { child.stdin.end(JSON.stringify({ replayPath: absoluteReplay, ...(mode ? { mode } : {}) })); }
      catch { kill(); finish(new Error('Replay parser request could not be sent locally.')); }
    });
  }

  async function parse({ replayPath } = {}) {
    return invokeBridge({ replayPath });
  }

  async function getArenaUniqueId({ replayPath } = {}) {
    return invokeBridge({ replayPath, mode: 'arena-id-only' });
  }

  async function getOrganizerReplayIdentity({ replayPath } = {}) {
    return invokeBridge({ replayPath, mode: 'organizer-identity-only' });
  }

  async function getOrganizerReplayOccurrence({ replayPath } = {}) {
    return invokeBridge({ replayPath, mode: 'organizer-occurrence-only' });
  }

  return Object.freeze({ parse, getArenaUniqueId, getOrganizerReplayIdentity, getOrganizerReplayOccurrence, getRuntimeStatus });
}
