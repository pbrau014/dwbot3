import test from 'node:test';
import assert from 'node:assert/strict';
import { createAcceptedPilotAccessCheck, createLocalOwnerActorResolver, isAcceptedPilotAccessReady, isAnyAcceptedPilotAccessReady } from '../src/runtime/first-run-local-actor.js';

test('the installing Windows owner is an administrator from the first questionnaire screen', async () => {
  const resolve = createLocalOwnerActorResolver({ userInfo: () => ({ username: 'event-owner' }) });
  assert.deepEqual(await resolve({ operation: 'manage-organizer-setup' }), {
    identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup',
  });
  for (const operation of ['review-organizer-setup', 'read-organizer-setup-readiness', 'confirm-organizer-setup',
    'read-setup-credentials', 'manage-setup-credentials']) {
    assert.deepEqual(await resolve({ operation }), {
      identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup',
    });
  }
});

test('the owner keeps administrator identity while every event operation stays gated before readiness', async () => {
  const resolve = createLocalOwnerActorResolver({ userInfo: () => ({ username: 'event-owner' }) });
  assert.deepEqual(await resolve({ operation: 'create-event' }), {
    identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'setup_incomplete_owner_admin',
  });
  assert.deepEqual(await resolve({ operation: 'read-participant-action-receipts' }), {
    identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'setup_incomplete_owner_admin',
  });
  await assert.rejects(() => resolve({ operation: 'read-secret-token' }), /not a supported DWBOT operation/i);
});

test('completed setup unlocks supported owner-admin operations while unknown operations stay denied', async () => {
  const resolve = createLocalOwnerActorResolver({ userInfo: () => ({ username: 'event-owner' }), isSetupReady: async () => true });
  assert.deepEqual(await resolve({ operation: 'create-event' }), { identity: 'windows:event-owner', role: 'administrator' });
  await assert.rejects(() => resolve({ operation: 'read-secret-token' }), /not a supported DWBOT operation/i);
});

test('an accepted pilot with a saved Discord workspace unlocks owner operations when the legacy draft is stale', async () => {
  const resolve = createLocalOwnerActorResolver({
    userInfo: () => ({ username: 'event-owner' }),
    isSetupReady: async () => false,
    isAcceptedPilotReady: async () => true,
  });
  assert.deepEqual(await resolve({ operation: 'list-events' }), { identity: 'windows:event-owner', role: 'administrator' });
});

test('accepted-pilot access requires saved workspace and a persisted event', () => {
  assert.equal(isAcceptedPilotAccessReady({ accepted: true, workspaceReady: true, event: { status: 'active' } }), true);
  for (const pilot of [
    { accepted: false, workspaceReady: true, event: { status: 'active' } },
    { accepted: true, workspaceReady: false, event: { status: 'active' } },
    { accepted: true, workspaceReady: true, event: null },
    { accepted: true, workspaceReady: true, event: { status: 'draft' } },
  ]) assert.equal(isAcceptedPilotAccessReady(pilot), false);
});

test('a newer accepted setup without a persisted event does not hide an older accepted beta event', () => {
  const history = [
    { accepted: true, workspaceReady: true, event: null },
    { accepted: true, workspaceReady: true, event: { status: 'active' } },
  ];
  assert.equal(isAnyAcceptedPilotAccessReady(history), true);
  assert.equal(isAnyAcceptedPilotAccessReady([
    { accepted: true, workspaceReady: true, event: null },
    { accepted: true, workspaceReady: false, event: { status: 'active' } },
  ]), false);
});

test('accepted-event access checks older accepted events even if the current setup read fails', async () => {
  const check = createAcceptedPilotAccessCheck({
    getCurrentPilot: async () => { throw new Error('latest setup is incomplete'); },
    getAcceptedCandidates: () => [
      { accepted: true, workspaceReady: true, event: { status: 'active' } },
    ],
  });
  assert.equal(await check(), true);
});

test('accepted-event access falls back to the current accepted event if candidate listing fails', async () => {
  const check = createAcceptedPilotAccessCheck({
    getCurrentPilot: async () => ({ accepted: true, workspaceReady: true, event: { status: 'active' } }),
    getAcceptedCandidates: () => { throw new Error('candidate list unavailable'); },
  });
  assert.equal(await check(), true);
});

test('local owner identity rejects missing or unsafe Windows account names', () => {
  assert.throws(() => createLocalOwnerActorResolver({ userInfo: () => ({ username: '' }) }), /Windows account name/i);
  assert.throws(() => createLocalOwnerActorResolver({ userInfo: () => ({ username: 'a'.repeat(110) }) }), /Windows account name/i);
});
