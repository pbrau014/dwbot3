import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveReplayPythonExecutable } from './runtime-path.js';

const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_BRIDGE_REQUEST_BYTES = 24 * 1024 * 1024;
const MAX_BRIDGE_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_BRIDGE_ERROR_BYTES = 8 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const PARSER_NAME = 'dwbot-python-log-structural';
const PARSER_VERSION = '1';
const MAPPING_VERSION = 'python-log-crosswalk-2026-11-12.v1';
const CANDIDATE_PATHS = new Set([
  'data.battleCreateTime',
  'data.damage',
  'data.shipsKilled',
  'data.winnerTeamId',
  'data.creditsPenalty',
  'data.creditsCompensation',
  'data.expPenalty',
  'data.economicCurrency',
]);
const WARNING_CODES = new Set([
  'message_parse_failed',
  'message_data_missing',
  'message_line_too_large',
  'candidate_value_too_large',
]);

function canonicalArenaId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) value = String(value);
  if (typeof value !== 'string' || !/^[0-9]{1,40}$/.test(value)) throw new Error('A numeric arena ID is required.');
  return value;
}

const FIELD_MAP = Object.freeze([
  Object.freeze({ fieldCode: 'damage', sourcePath: 'data.damage', unit: 'damage' }),
  Object.freeze({ fieldCode: 'kills', sourcePath: 'data.shipsKilled', unit: 'ships' }),
]);
const ECONOMY_MAP = Object.freeze([
  Object.freeze({ fieldCode: 'credits', subtype: 'credits', unit: 'credits' }),
  Object.freeze({ fieldCode: 'ship_xp', subtype: 'exp', unit: 'ship_xp' }),
  Object.freeze({ fieldCode: 'freeXp', subtype: 'freeXP', unit: 'free_xp' }),
]);

function numericCandidate(rawValue, definition, { sourcePath, lineNumber }) {
  const candidate = { fieldCode: definition.fieldCode, rawValue, normalizedValue: null, unit: definition.unit,
    sourcePath, lineNumber, status: 'invalid' };
  if (typeof rawValue !== 'number' || !Number.isSafeInteger(rawValue) || rawValue < 0) return Object.freeze(candidate);
  return Object.freeze({ ...candidate, normalizedValue: rawValue, status: 'mapped' });
}

function missingCandidate(definition) {
  return Object.freeze({ fieldCode: definition.fieldCode, rawValue: null, normalizedValue: null, unit: definition.unit,
    sourcePath: null, lineNumber: null, status: 'missing' });
}

function mapMatchedFields(match) {
  const candidates = match.candidates;
  const mapped = FIELD_MAP.map((definition) => {
    const raw = candidates[definition.sourcePath];
    if (!raw) return missingCandidate(definition);
    return numericCandidate(raw.rawValue, definition, { sourcePath: definition.sourcePath, lineNumber: match.lineNumber });
  });
  const currencyCandidate = candidates['data.economicCurrency'];
  const currencies = Array.isArray(currencyCandidate?.rawValue) ? currencyCandidate.rawValue : null;
  for (const definition of ECONOMY_MAP) {
    const sourcePath = `data.economicCurrency[subtype=${definition.subtype}].amount`;
    if (!currencyCandidate) {
      mapped.push(missingCandidate(definition));
      continue;
    }
    if (!currencies) {
      mapped.push(Object.freeze({ fieldCode: definition.fieldCode, rawValue: currencyCandidate.rawValue,
        normalizedValue: null, unit: definition.unit, sourcePath, lineNumber: match.lineNumber, status: 'invalid' }));
      continue;
    }
    const entries = currencies.filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry) && entry.subtype === definition.subtype);
    if (entries.length === 0) {
      mapped.push(missingCandidate(definition));
      continue;
    }
    if (entries.length !== 1) {
      mapped.push(Object.freeze({ fieldCode: definition.fieldCode, rawValue: entries.map((entry) => entry.amount),
        normalizedValue: null, unit: definition.unit, sourcePath, lineNumber: match.lineNumber, status: 'conflicting' }));
      continue;
    }
    mapped.push(numericCandidate(entries[0].amount, definition, { sourcePath, lineNumber: match.lineNumber }));
  }
  return Object.freeze(mapped);
}

function parseBridgeResponse(bytes, { expectedArenaId, expectedSourcePath, expectedByteLength, expectedSha256 }) {
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error('python.log parser returned invalid structured output.'); }
  if (value?.error) throw new Error('python.log structural parsing failed locally.');
  if (value?.schemaVersion !== 1 || value?.parser?.name !== PARSER_NAME || value?.parser?.version !== PARSER_VERSION ||
      !value.source || value.source.filename !== 'python.log' || value.source.sourcePath !== expectedSourcePath ||
      value.source.byteLength !== expectedByteLength || value.source.sha256 !== expectedSha256 ||
      value.expectedArenaUniqueId !== expectedArenaId || !['matched', 'unmatched', 'ambiguous'].includes(value.status) ||
      !Array.isArray(value.matches) || value.matches.length > 100 || !Array.isArray(value.warnings) || value.warnings.length > 10_000) {
    throw new Error('python.log parser output failed source identity checks.');
  }
  if ((value.status === 'unmatched' && value.matches.length !== 0) ||
      (value.status === 'matched' && value.matches.length !== 1) ||
      (value.status === 'ambiguous' && value.matches.length < 2)) {
    throw new Error('python.log parser output has an inconsistent match status.');
  }
  for (const match of value.matches) {
    if (!match || typeof match !== 'object' || !Number.isSafeInteger(match.lineNumber) || match.lineNumber < 1 ||
        match.sourcePath !== expectedSourcePath || match.arenaUniqueId !== expectedArenaId ||
        !match.candidates || typeof match.candidates !== 'object' || Array.isArray(match.candidates)) {
      throw new Error('python.log parser output contains an invalid match record.');
    }
    for (const [sourcePath, candidate] of Object.entries(match.candidates)) {
      if (!CANDIDATE_PATHS.has(sourcePath) || candidate?.status !== 'unmapped' ||
          !Object.prototype.hasOwnProperty.call(candidate, 'rawValue')) {
        throw new Error('python.log parser output contains an invalid candidate.');
      }
    }
  }
  const warningCounts = {};
  for (const warning of value.warnings) {
    if (!warning || !WARNING_CODES.has(warning.code) || !Number.isSafeInteger(warning.lineNumber) || warning.lineNumber < 1) {
      throw new Error('python.log parser output contains an invalid warning.');
    }
    warningCounts[warning.code] = (warningCounts[warning.code] ?? 0) + 1;
  }
  const candidatePaths = value.status === 'matched'
    ? Object.keys(value.matches[0].candidates).sort()
    : [];
  const fieldCandidates = value.status === 'matched' ? mapMatchedFields(value.matches[0]) : Object.freeze([]);
  return Object.freeze({
    parser: Object.freeze({ name: PARSER_NAME, version: PARSER_VERSION }),
    mappingVersion: MAPPING_VERSION,
    source: Object.freeze({
      filename: 'python.log',
      sourcePath: expectedSourcePath,
      byteLength: expectedByteLength,
      sha256: expectedSha256,
    }),
    expectedArenaUniqueId: expectedArenaId,
    status: value.status,
    matchCount: value.matches.length,
    candidatePaths: Object.freeze(candidatePaths),
    fieldCandidates,
    warningCounts: Object.freeze(warningCounts),
  });
}

export function createPythonLogCandidateParser({
  pythonExecutable = resolveReplayPythonExecutable(),
  scriptPath = fileURLToPath(new URL('./python/battle_log_candidates_bridge.py', import.meta.url)),
  spawnImpl = spawn,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxInputBytes = MAX_INPUT_BYTES,
  maxOutputBytes = MAX_BRIDGE_OUTPUT_BYTES,
} = {}) {
  if (typeof pythonExecutable !== 'string' || !pythonExecutable.trim() || /[\r\n\0]/.test(pythonExecutable) ||
      typeof scriptPath !== 'string' || !path.isAbsolute(scriptPath) || typeof spawnImpl !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000 ||
      !Number.isSafeInteger(maxInputBytes) || maxInputBytes < 1 || maxInputBytes > MAX_INPUT_BYTES ||
      !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1024 || maxOutputBytes > MAX_BRIDGE_OUTPUT_BYTES) {
    throw new Error('python.log parser runtime configuration is invalid.');
  }
  const absoluteScript = path.resolve(scriptPath);

  async function parse({ logBytes, expectedArenaId, sourcePath = 'profile/python.log' } = {}) {
    if (!Buffer.isBuffer(logBytes) || logBytes.length < 1 || logBytes.length > maxInputBytes) {
      throw new Error('python.log exceeds the configured size limit or is missing.');
    }
    const arenaId = canonicalArenaId(expectedArenaId);
    if (!['python.log', 'profile/python.log'].includes(sourcePath)) {
      throw new Error('python.log source path is not supported.');
    }
    const expectedSha256 = createHash('sha256').update(logBytes).digest('hex');
    const requestBytes = Buffer.from(JSON.stringify({
      logBase64: logBytes.toString('base64'),
      expectedArenaId: arenaId,
      sourcePath,
    }), 'utf8');
    if (requestBytes.length > MAX_BRIDGE_REQUEST_BYTES) throw new Error('python.log parser request exceeds its local size limit.');

    const env = Object.freeze({
      PATH: process.env.PATH || '',
      SystemRoot: process.env.SystemRoot || '',
      WINDIR: process.env.WINDIR || '',
      TEMP: process.env.TEMP || '',
      TMP: process.env.TMP || '',
      PYTHONUTF8: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONNOUSERSITE: '1',
    });

    return await new Promise((resolve, reject) => {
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
      const terminate = () => { try { child?.kill('SIGTERM'); } catch {} };
      const timer = setTimeout(() => {
        terminate();
        finish(new Error('python.log structural parser timed out.'));
      }, timeoutMs);

      try {
        child = spawnImpl(pythonExecutable, [absoluteScript], {
          cwd: path.dirname(path.dirname(absoluteScript)),
          env,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch {
        finish(new Error('Local python.log structural parser could not be started.'));
        return;
      }
      child.stdout.on('data', (chunk) => {
        outputBytes += chunk.length;
        if (outputBytes > maxOutputBytes) {
          terminate();
          finish(new Error('python.log structural parser output exceeded its local size limit.'));
          return;
        }
        output.push(Buffer.from(chunk));
      });
      child.stderr.on('data', (chunk) => { stderrBytes = Math.min(MAX_BRIDGE_ERROR_BYTES, stderrBytes + chunk.length); });
      child.once('error', () => finish(new Error('Local python.log structural parser could not be started.')));
      child.once('close', (code) => {
        if (settled) return;
        if (code !== 0) {
          finish(new Error(stderrBytes ? 'Local python.log structural parsing failed.' : 'Local python.log parser is unavailable.'));
          return;
        }
        try {
          const summary = parseBridgeResponse(Buffer.concat(output), {
            expectedArenaId: arenaId,
            expectedSourcePath: sourcePath,
            expectedByteLength: logBytes.length,
            expectedSha256,
          });
          finish(null, summary);
        } catch (error) {
          finish(error);
        }
      });
      try { child.stdin.end(requestBytes); }
      catch {
        terminate();
        finish(new Error('python.log parser request could not be sent locally.'));
      }
    });
  }

  return Object.freeze({ parse });
}
