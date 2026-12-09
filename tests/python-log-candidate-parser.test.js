import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPythonLogCandidateParser } from '../src/replay/python-log-candidate-parser.js';

const SCRIPT = fileURLToPath(new URL('../src/replay/python/battle_log_candidates_bridge.py', import.meta.url));
const ROOT = path.resolve(path.dirname(SCRIPT), '..', '..', '..', '..');

function candidateResponse(request, overrides = {}) {
  const bytes = Buffer.from(request.logBase64, 'base64');
  return {
    schemaVersion: 1,
    parser: { name: 'dwbot-python-log-structural', version: '1' },
    source: {
      filename: 'python.log',
      sourcePath: request.sourcePath,
      byteLength: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
    expectedArenaUniqueId: request.expectedArenaId,
    status: 'matched',
    matches: [{
      lineNumber: 9,
      sourcePath: request.sourcePath,
      typeId: '17',
      arenaUniqueId: request.expectedArenaId,
      candidates: {
        'data.damage': { status: 'unmapped', rawValue: 987654 },
        'data.economicCurrency': { status: 'unmapped', rawValue: [{ type: 1, subtype: 2, amount: 3 }] },
      },
    }],
    warnings: [],
    ...overrides,
  };
}

function makeSpawn(responseFactory, observed = {}) {
  return (executable, args, options) => {
    observed.executable = executable;
    observed.args = args;
    observed.options = options;
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    const chunks = [];
    child.stdin.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    child.stdin.on('end', () => {
      observed.request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const response = responseFactory(observed.request);
      child.stdout.end(Buffer.from(JSON.stringify(response)));
      child.stdout.once('end', () => child.emit('close', 0));
    });
    return child;
  };
}

test('local bridge correlates by exact arena and returns only allowlisted mapped values', async () => {
  const bytes = Buffer.from('synthetic python log bytes');
  const observed = {};
  const parser = createPythonLogCandidateParser({
    pythonExecutable: 'python-test',
    scriptPath: SCRIPT,
    spawnImpl: makeSpawn((request) => candidateResponse(request), observed),
  });
  const result = await parser.parse({
    logBytes: bytes,
    expectedArenaId: '12345',
    sourcePath: 'profile/python.log',
  });

  assert.equal(observed.executable, 'python-test');
  assert.deepEqual(observed.args, [SCRIPT]);
  assert.equal(observed.options.shell, false);
  assert.equal(observed.options.windowsHide, true);
  assert.equal(observed.request.expectedArenaId, '12345');
  assert.equal(observed.request.sourcePath, 'profile/python.log');
  assert.equal(Buffer.from(observed.request.logBase64, 'base64').equals(bytes), true);
  assert.equal(result.status, 'matched');
  assert.equal(result.matchCount, 1);
  assert.deepEqual(result.candidatePaths, ['data.damage', 'data.economicCurrency']);
  assert.equal(result.source.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(result.fieldCandidates.find((candidate) => candidate.fieldCode === 'damage'), {
    fieldCode: 'damage', rawValue: 987654, normalizedValue: 987654, unit: 'damage', sourcePath: 'data.damage', lineNumber: 9, status: 'mapped',
  });
  assert.equal(JSON.stringify(result).includes('crewXP'), false);
  assert.equal(JSON.stringify(result).includes('typeId'), false);
});

test('maps only explicitly supported python.log values and keeps Ship XP distinct from Base XP', async () => {
  const bytes = Buffer.from('synthetic python log with matched battle');
  const parser = createPythonLogCandidateParser({
    scriptPath: SCRIPT,
    spawnImpl: makeSpawn((request) => {
      const response = candidateResponse(request);
      response.matches[0].candidates = {
        'data.damage': { status: 'unmapped', rawValue: 25607 },
        'data.shipsKilled': { status: 'unmapped', rawValue: 0 },
        'data.economicCurrency': { status: 'unmapped', rawValue: [
          { subtype: 'credits', amount: 99809 },
          { subtype: 'exp', amount: 9016 },
          { subtype: 'freeXP', amount: 143 },
          { subtype: 'crewXP', amount: 40 },
        ] },
      };
      return response;
    }),
  });
  const result = await parser.parse({ logBytes: bytes, expectedArenaId: '12345', sourcePath: 'profile/python.log' });

  assert.equal(result.mappingVersion, 'python-log-crosswalk-2026-11-12.v1');
  assert.deepEqual(result.fieldCandidates, [
    { fieldCode: 'damage', rawValue: 25607, normalizedValue: 25607, unit: 'damage', sourcePath: 'data.damage', lineNumber: 9, status: 'mapped' },
    { fieldCode: 'kills', rawValue: 0, normalizedValue: 0, unit: 'ships', sourcePath: 'data.shipsKilled', lineNumber: 9, status: 'mapped' },
    { fieldCode: 'credits', rawValue: 99809, normalizedValue: 99809, unit: 'credits', sourcePath: 'data.economicCurrency[subtype=credits].amount', lineNumber: 9, status: 'mapped' },
    { fieldCode: 'ship_xp', rawValue: 9016, normalizedValue: 9016, unit: 'ship_xp', sourcePath: 'data.economicCurrency[subtype=exp].amount', lineNumber: 9, status: 'mapped' },
    { fieldCode: 'freeXp', rawValue: 143, normalizedValue: 143, unit: 'free_xp', sourcePath: 'data.economicCurrency[subtype=freeXP].amount', lineNumber: 9, status: 'mapped' },
  ]);
  assert.equal(result.fieldCandidates.some((candidate) => candidate.fieldCode === 'xp'), false,
    'python.log exp is Ship XP and must not fill the Base XP field');
  assert.equal(JSON.stringify(result).includes('crewXP'), false, 'unmapped economy categories remain excluded');
  assert.equal(JSON.stringify(result).includes('99809'), true, 'the selected log Credits total is retained without subtracting modifiers');
});

test('missing or duplicate mapped python.log values stay unresolved rather than becoming zero', async () => {
  const bytes = Buffer.from('synthetic log');
  const parser = createPythonLogCandidateParser({
    scriptPath: SCRIPT,
    spawnImpl: makeSpawn((request) => {
      const response = candidateResponse(request);
      response.matches[0].candidates = {
        'data.economicCurrency': { status: 'unmapped', rawValue: [
          { subtype: 'credits', amount: 100 },
          { subtype: 'credits', amount: 100 },
          { subtype: 'exp', amount: null },
        ] },
      };
      return response;
    }),
  });
  const result = await parser.parse({ logBytes: bytes, expectedArenaId: '12345' });
  assert.deepEqual(result.fieldCandidates, [
    { fieldCode: 'damage', rawValue: null, normalizedValue: null, unit: 'damage', sourcePath: null, lineNumber: null, status: 'missing' },
    { fieldCode: 'kills', rawValue: null, normalizedValue: null, unit: 'ships', sourcePath: null, lineNumber: null, status: 'missing' },
    { fieldCode: 'credits', rawValue: [100, 100], normalizedValue: null, unit: 'credits', sourcePath: 'data.economicCurrency[subtype=credits].amount', lineNumber: 9, status: 'conflicting' },
    { fieldCode: 'ship_xp', rawValue: null, normalizedValue: null, unit: 'ship_xp', sourcePath: 'data.economicCurrency[subtype=exp].amount', lineNumber: 9, status: 'invalid' },
    { fieldCode: 'freeXp', rawValue: null, normalizedValue: null, unit: 'free_xp', sourcePath: null, lineNumber: null, status: 'missing' },
  ]);
});

test('ambiguous or unmatched results retain status without selecting any values', async () => {
  const bytes = Buffer.from('synthetic');
  for (const status of ['ambiguous', 'unmatched']) {
    const parser = createPythonLogCandidateParser({
      scriptPath: SCRIPT,
      spawnImpl: makeSpawn((request) => candidateResponse(request, {
        status,
        matches: status === 'ambiguous'
          ? [candidateResponse(request).matches[0], candidateResponse(request).matches[0]]
          : [],
      })),
    });
    const result = await parser.parse({ logBytes: bytes, expectedArenaId: '7', sourcePath: 'python.log' });
    assert.equal(result.status, status);
    assert.equal(result.matchCount, status === 'ambiguous' ? 2 : 0);
    assert.deepEqual(result.candidatePaths, []);
  }
});

test('rejects malformed input, unsupported source paths and oversized logs before spawning', async () => {
  let spawnCount = 0;
  const spawnImpl = (...args) => { spawnCount += 1; return makeSpawn(() => ({}))(...args); };
  const parser = createPythonLogCandidateParser({
    scriptPath: SCRIPT,
    maxInputBytes: 3,
    spawnImpl,
  });
  await assert.rejects(() => parser.parse({
    logBytes: Buffer.from('four'), expectedArenaId: '7', sourcePath: 'python.log',
  }), /size limit/);
  await assert.rejects(() => parser.parse({
    logBytes: Buffer.from('ok'), expectedArenaId: '7', sourcePath: '../python.log',
  }), /source path/);
  await assert.rejects(() => parser.parse({
    logBytes: Buffer.from('ok'), expectedArenaId: '7x', sourcePath: 'python.log',
  }), /arena ID/);
  assert.equal(spawnCount, 0);
});

test('rejects parser output whose source hash or arena identity differs', async () => {
  const bytes = Buffer.from('synthetic');
  const parser = createPythonLogCandidateParser({
    scriptPath: SCRIPT,
    spawnImpl: makeSpawn((request) => {
      const response = candidateResponse(request);
      response.source.sha256 = '0'.repeat(64);
      return response;
    }),
  });
  await assert.rejects(() => parser.parse({
    logBytes: bytes, expectedArenaId: '7', sourcePath: 'python.log',
  }), /source identity/);
});

test('defaults supplemental log parsing to the adjacent bundled Python runtime', async () => {
  const previous = process.env.DWBOT_REPLAY_PYTHON_EXECUTABLE;
  delete process.env.DWBOT_REPLAY_PYTHON_EXECUTABLE;
  const observed = {};
  try {
    const parser = createPythonLogCandidateParser({
      scriptPath: SCRIPT,
      spawnImpl: makeSpawn((request) => candidateResponse(request), observed),
    });
    await parser.parse({ logBytes: Buffer.from('synthetic'), expectedArenaId: '8', sourcePath: 'python.log' });
  } finally {
    if (previous === undefined) delete process.env.DWBOT_REPLAY_PYTHON_EXECUTABLE;
    else process.env.DWBOT_REPLAY_PYTHON_EXECUTABLE = previous;
  }
  assert.equal(observed.executable, path.join(path.resolve(path.dirname(SCRIPT), '..', '..', '..'), 'python', process.platform === 'win32' ? 'python.exe' : 'python'));
});
