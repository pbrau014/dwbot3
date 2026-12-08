import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  createCredentialAccountContextValidator,
  createWindowsAccountContextInspector,
} from '../../src/runtime/windows-account-context.js';
import { loadProviderCredentialSnapshot } from '../../src/runtime/windows-credential-store.js';

const SID_A = 'S-1-5-21-111111111-222222222-333333333-1001';
const SID_B = 'S-1-5-21-111111111-222222222-333333333-1002';

function fakeWhoami(sid) {
  return (_executable, args, options, callback) => {
    assert.deepEqual(args, ['/user', '/fo', 'list']);
    assert.equal(options.timeout, 2_000);
    callback(null, `USER INFORMATION\n----------------\nUser Name: TEST\\operator\nSID: ${sid}\n`);
  };
}

test('Windows identity inspection uses an absolute fixed executable and returns only a one-way fingerprint', async () => {
  let command;
  const inspector = createWindowsAccountContextInspector({
    platform: 'win32',
    systemRoot: 'C:\\Windows',
    execFileImpl: (executable, args, options, callback) => {
      command = { executable, args, options };
      fakeWhoami(SID_A)(executable, args, options, callback);
    },
  });
  const result = await inspector.inspect();
  assert.equal(command.executable, 'C:\\Windows\\System32\\whoami.exe');
  assert.equal(command.options.windowsHide, true);
  assert.equal(result.status, 'verified');
  assert.deepEqual(result.fingerprint, createHash('sha256').update(SID_A).digest());
  assert.equal(JSON.stringify(result).includes(SID_A), false);
  assert.equal(JSON.stringify(result).includes('TEST\\operator'), false);
});

test('account-context validation fails closed on identity changes or unavailable inspection', async () => {
  let currentSid = SID_A;
  const inspector = createWindowsAccountContextInspector({
    platform: 'win32',
    systemRoot: 'C:\\Windows',
    execFileImpl: (executable, args, options, callback) => fakeWhoami(currentSid)(executable, args, options, callback),
  });
  const expected = await inspector.inspect();
  const validate = createCredentialAccountContextValidator({ inspector, expectedContext: expected });
  assert.equal(await validate(), true);
  currentSid = SID_B;
  assert.equal(await validate(), false);
  currentSid = null;
  const unavailableInspector = createWindowsAccountContextInspector({
    platform: 'win32',
    systemRoot: 'C:\\Windows',
    execFileImpl: (_executable, _args, _options, callback) => callback(new Error('synthetic_failure')),
  });
  const failClosed = createCredentialAccountContextValidator({
    inspector: unavailableInspector,
    expectedContext: expected,
  });
  assert.equal(await failClosed(), false);
});

test('Cloudflare credential snapshots bind validation to the identity that loaded the token', async () => {
  let currentSid = SID_A;
  const snapshot = await loadProviderCredentialSnapshot({
    store: {
      async get(name) {
        return name === 'cloudflare-tunnel-token' ? 'SYNTHETIC_TUNNEL_TOKEN' : null;
      },
    },
    accountContextInspector: createWindowsAccountContextInspector({
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      execFileImpl: (executable, args, options, callback) => fakeWhoami(currentSid)(executable, args, options, callback),
    }),
  });
  assert.equal(await snapshot.validateCredentialContext('before_lookup'), true);
  assert.equal(await snapshot.getCredential('cloudflare-tunnel'), 'SYNTHETIC_TUNNEL_TOKEN');
  currentSid = SID_B;
  assert.equal(await snapshot.validateCredentialContext('before_use'), false);
  snapshot.clear();
  assert.equal(await snapshot.validateCredentialContext(), false);
  assert.equal(await snapshot.getCredential('cloudflare-tunnel'), null);
});
