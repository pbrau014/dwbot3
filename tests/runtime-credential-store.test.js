import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntimeCredentialStore } from '../src/runtime/runtime-credential-store.js';

test('explicit synthetic mode avoids the protected Windows credential store', async () => {
  let protectedStoreFactoryCalls = 0;
  const store = createRuntimeCredentialStore({
    env: { DWBOT_TEST_MODE: '1' },
    protectedStoreFactory: () => {
      protectedStoreFactoryCalls += 1;
      throw new Error('must not access Windows credentials in synthetic mode');
    },
  });

  assert.equal(await store.get('dwbot-backup-encryption-key'), null);
  assert.equal(await store.has('discord-bot-token'), false);
  assert.equal(protectedStoreFactoryCalls, 0);
});

test('the normal runtime still selects the protected credential store by default', () => {
  const protectedStore = Object.freeze({ marker: 'protected' });
  let protectedStoreFactoryCalls = 0;
  const store = createRuntimeCredentialStore({
    env: {},
    protectedStoreFactory: () => {
      protectedStoreFactoryCalls += 1;
      return protectedStore;
    },
  });

  assert.equal(store, protectedStore);
  assert.equal(protectedStoreFactoryCalls, 1);
});
