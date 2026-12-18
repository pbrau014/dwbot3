import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReplayParser } from '../src/replay/parser.js';

const fixtureRoot = path.join(os.tmpdir(), 'dwbot-replay-parser-fixture');
const pythonExecutable = path.join(fixtureRoot, 'python', 'python.exe');
const scriptPath = path.join(fixtureRoot, 'replay_parser_bridge.py');
const artifactRoot = path.join(fixtureRoot, 'data', 'artifacts');
const replayPath = path.join(artifactRoot, 'replays', 'sample.wowsreplay');
const outsideReplayPath = path.join(fixtureRoot, 'outside', 'private.wowsreplay');

function fakeSpawn(output, optionsCapture) {
  return (executable, args, options) => {
    optionsCapture.executable = executable;
    optionsCapture.args = args;
    optionsCapture.options = options;
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    let input = '';
    child.stdin = new Writable({ write(chunk, _encoding, callback) { input += chunk.toString(); callback(); } });
    child.kill = () => true;
    if (args[0] === '-c') {
      setImmediate(() => {
        child.stdout.end(JSON.stringify({
          pythonVersion: '3.15.2', parserVersion: '0.1.4', platform: 'win32', pointerBits: 64,
          packages: { 'wows-replay-parser': '0.1.4', construct: '2.10.70', lxml: '6.1.3', pycryptodome: '4.4.0' },
        }));
        child.emit('close', 0, null);
      });
    } else {
      child.stdin.on('finish', () => setImmediate(() => {
        optionsCapture.input = JSON.parse(input);
        child.stdout.end(JSON.stringify(output));
        child.emit('close', 0, null);
      }));
    }
    return child;
  };
}

const parserOutput = {
  parser: { name: 'wows-replay-parser', version: '0.1.4' },
  replay: { complete: true, gameVersion: '15.10.0', mapName: 'spaces/test', battleResultsPacketCount: 1, ownAccountDbId: '123', playerName: 'Synthetic' },
  rawResultBase64: Buffer.from('{"synthetic":true}').toString('base64'),
};

test('runs the replay bridge with a local artifact path through stdin and returns bounded structured output', async () => {
  const capture = {};
  const parser = createReplayParser({
    gameDataRoot: fixtureRoot,
    pythonExecutable,
    scriptPath,
    artifactRoot,
    spawnImpl: fakeSpawn(parserOutput, capture),
  });
  const result = await parser.parse({ replayPath });
  assert.equal(capture.executable, pythonExecutable);
  assert.deepEqual(capture.args, [scriptPath]);
  assert.equal(capture.options.shell, false);
  assert.equal(capture.options.env.DWBOT_GAME_DATA_ROOT, fixtureRoot);
  assert.equal(capture.input.replayPath, replayPath);
  assert.equal(JSON.stringify(capture.options.env).includes('SECRET_VALUE'), false);
  assert.deepEqual(result.rawResultBytes, Buffer.from('{"synthetic":true}'));
  assert.equal(result.replay.gameVersion, '15.10.0');
});

test('arena metadata operation returns only parser provenance and exact numeric arena ID', async () => {
  const capture = {};
  const parser = createReplayParser({
    pythonExecutable,
    scriptPath,
    artifactRoot,
    spawnImpl: (executable, args, options) => {
      capture.executable = executable;
      capture.args = args;
      capture.options = options;
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      let input = '';
      child.stdin = new Writable({ write(chunk, _encoding, callback) { input += chunk.toString(); callback(); } });
      child.kill = () => true;
      if (args[0] === '-c') {
        setImmediate(() => {
          child.stdout.end(JSON.stringify({
            pythonVersion: '3.15.2', parserVersion: '0.1.4', platform: 'win32', pointerBits: 64,
            packages: { 'wows-replay-parser': '0.1.4', construct: '2.10.70', lxml: '6.1.3', pycryptodome: '4.4.0' },
          }));
          child.emit('close', 0, null);
        });
      } else {
        child.stdin.on('finish', () => setImmediate(() => {
          capture.input = JSON.parse(input);
          const occurrence = { accountDbId: '456', realm: 'NA', mapName: 'spaces/test',
            battleMode: 'RandomBattle', battleStartUtc: '2026-11-08T12:00:00.000Z' };
          const response = { parser: { name: 'wows-replay-parser', version: '0.1.4' }, arenaUniqueId: '123456789' };
          if (capture.input.mode === 'organizer-identity-only') response.accountDbId = occurrence.accountDbId;
          if (capture.input.mode === 'organizer-occurrence-only') Object.assign(response, occurrence);
          child.stdout.end(JSON.stringify(response));
          child.emit('close', 0, null);
        }));
      }
      return child;
    },
  });
  assert.deepEqual(await parser.getArenaUniqueId({ replayPath }), {
    parser: { name: 'wows-replay-parser', version: '0.1.4' }, arenaUniqueId: '123456789',
  });
  assert.deepEqual(capture.input, { replayPath, mode: 'arena-id-only' });
  assert.deepEqual(await parser.getOrganizerReplayIdentity({ replayPath }), {
    parser: { name: 'wows-replay-parser', version: '0.1.4' }, arenaUniqueId: '123456789', accountDbId: '456',
  });
  assert.deepEqual(capture.input, { replayPath, mode: 'organizer-identity-only' });
  assert.deepEqual(await parser.getOrganizerReplayOccurrence({ replayPath }), {
    parser: { name: 'wows-replay-parser', version: '0.1.4' }, arenaUniqueId: '123456789', accountDbId: '456',
    realm: 'NA', mapName: 'spaces/test', battleMode: 'RandomBattle', battleStartUtc: '2026-11-08T12:00:00.000Z',
  });
  assert.deepEqual(capture.input, { replayPath, mode: 'organizer-occurrence-only' });
  assert.equal(capture.options.shell, false);
});

test('arena metadata operation rejects malformed and expanded parser outputs', async () => {
  for (const output of [
    { parser: { name: 'wows-replay-parser', version: '0.1.4' }, arenaUniqueId: 'not-numeric' },
    { parser: { name: 'wows-replay-parser', version: '0.1.4' }, arenaUniqueId: '1', replay: { damage: 5 } },
  ]) {
    const parser = createReplayParser({
      pythonExecutable, scriptPath,
      artifactRoot,
      spawnImpl: (executable, args) => {
        const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
        child.stdin = new Writable({ write(_chunk, _encoding, callback) { callback(); } }); child.kill = () => true;
        if (args[0] === '-c') setImmediate(() => { child.stdout.end(JSON.stringify({
          pythonVersion: '3.15.2', parserVersion: '0.1.4', platform: 'win32', pointerBits: 64,
          packages: { 'wows-replay-parser': '0.1.4', construct: '2.10.70', lxml: '6.1.3', pycryptodome: '4.4.0' },
        })); child.emit('close', 0, null); });
        else child.stdin.on('finish', () => setImmediate(() => { child.stdout.end(JSON.stringify(output)); child.emit('close', 0, null); }));
        return child;
      },
    });
    await assert.rejects(() => parser.getArenaUniqueId({ replayPath }), /metadata|arena|output/i);
  }
});

test('refuses replay parser paths outside managed artifact storage', async () => {
  const parser = createReplayParser({
    pythonExecutable: 'python',
    scriptPath,
    artifactRoot,
    spawnImpl: () => { throw new Error('should not start'); },
  });
  await assert.rejects(() => parser.parse({ replayPath: outsideReplayPath }), /managed local artifact/i);
});

test('reports local replay parser readiness without exposing the interpreter path', async () => {
  const capture = {};
  const parser = createReplayParser({
    pythonExecutable,
    scriptPath,
    artifactRoot,
    spawnImpl: (_executable, args, options) => {
      capture.args = args;
      capture.options = options;
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => true;
      setImmediate(() => {
        child.stdout.end(JSON.stringify({ pythonVersion: '3.15.2', parserVersion: '0.1.4', platform: 'win32', pointerBits: 64, packages: { 'wows-replay-parser': '0.1.4', construct: '2.10.70', lxml: '6.1.3', pycryptodome: '4.4.0' } }));
        child.emit('close', 0, null);
      });
      return child;
    },
  });
  assert.deepEqual(await parser.getRuntimeStatus(), { state: 'ready', pythonVersion: '3.15.2', parserVersion: '0.1.4', platform: 'win32', pointerBits: 64 });
  assert.equal(capture.args[0], '-c');
  assert.equal(capture.options.shell, false);
  assert.equal(JSON.stringify(await parser.getRuntimeStatus()).includes(JSON.stringify(fixtureRoot).slice(1, -1)), false);
});
test('rejects replay parser runtime version, platform, architecture, and package mismatches', async () => {
  for (const probe of [
    { pythonVersion: '3.15.1', parserVersion: '0.1.4', platform: 'win32', pointerBits: 64 },
    { pythonVersion: '3.13.17', parserVersion: '0.1.4', platform: 'win32', pointerBits: 64 },
    { pythonVersion: '3.15.2', parserVersion: '0.1.5', platform: 'win32', pointerBits: 64 },
    { pythonVersion: '3.15.2', parserVersion: '0.1.4', platform: 'linux', pointerBits: 64 },
    { pythonVersion: '3.15.2', parserVersion: '0.1.4', platform: 'win32', pointerBits: 32 },
  ]) {
    const parser = createReplayParser({
      pythonExecutable,
      scriptPath,
      artifactRoot,
      spawnImpl: (_executable, _args, _options) => {
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => true;
        setImmediate(() => {
          child.stdout.end(JSON.stringify(probe));
          child.emit('close', 0, null);
        });
        return child;
      },
    });
    assert.equal((await parser.getRuntimeStatus()).state, 'version_mismatch');
  }
});
test('rejects replay parser dependency version and missing package mismatches', async () => {
  for (const packages of [
    { 'wows-replay-parser': '0.1.4', construct: '2.10.71', lxml: '6.1.3', pycryptodome: '4.4.0' },
    { 'wows-replay-parser': '0.1.4', construct: '2.10.70', pycryptodome: '4.4.0' },
  ]) {
    const parser = createReplayParser({
      pythonExecutable,
      scriptPath,
      artifactRoot,
      spawnImpl: (_executable, _args, _options) => {
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => true;
        setImmediate(() => {
          child.stdout.end(JSON.stringify({
            pythonVersion: '3.15.2', parserVersion: '0.1.4', platform: 'win32', pointerBits: 64, packages,
          }));
          child.emit('close', 0, null);
        });
        return child;
      },
    });
    assert.equal((await parser.getRuntimeStatus()).state, 'version_mismatch');
  }
});

test('does not parse replay data when the pinned runtime dependencies mismatch', async () => {
  const invocations = [];
  const parser = createReplayParser({
    pythonExecutable,
    scriptPath,
    artifactRoot,
    spawnImpl: (_executable, args, _options) => {
      invocations.push(args);
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
      child.kill = () => true;
      if (args[0] === '-c') {
        setImmediate(() => {
          child.stdout.end(JSON.stringify({
            pythonVersion: '3.15.2', parserVersion: '0.1.4', platform: 'win32', pointerBits: 64,
            packages: { 'wows-replay-parser': '0.1.4', construct: '2.10.71', lxml: '6.1.3', pycryptodome: '4.4.0' },
          }));
          child.emit('close', 0, null);
        });
      } else {
        child.stdin.on('finish', () => setImmediate(() => {
          child.stdout.end(JSON.stringify(parserOutput));
          child.emit('close', 0, null);
        }));
      }
      return child;
    },
  });
  await assert.rejects(
    () => parser.parse({ replayPath }),
    /pinned replay parser runtime/i,
  );
  assert.equal(invocations.length, 1);
  assert.equal(invocations[0][0], '-c');
});

test('uses the adjacent bundled Python runtime by default instead of PATH lookup', async () => {
  const previous = process.env.DWBOT_REPLAY_PYTHON_EXECUTABLE;
  delete process.env.DWBOT_REPLAY_PYTHON_EXECUTABLE;
  let executable;
  try {
    const parser = createReplayParser({
      scriptPath,
      artifactRoot,
      spawnImpl: (spawnExecutable, _args, _options) => {
        executable = spawnExecutable;
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => true;
        setImmediate(() => {
          child.stdout.end(JSON.stringify({
            pythonVersion: '3.15.2', parserVersion: '0.1.4', platform: 'win32', pointerBits: 64,
            packages: { 'wows-replay-parser': '0.1.4', construct: '2.10.70', lxml: '6.1.3', pycryptodome: '4.4.0' },
          }));
          child.emit('close', 0, null);
        });
        return child;
      },
    });
    await parser.getRuntimeStatus();
  } finally {
    if (previous === undefined) delete process.env.DWBOT_REPLAY_PYTHON_EXECUTABLE;
    else process.env.DWBOT_REPLAY_PYTHON_EXECUTABLE = previous;
  }
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  assert.equal(executable, path.join(projectRoot, 'python', process.platform === 'win32' ? 'python.exe' : 'python'));
});
