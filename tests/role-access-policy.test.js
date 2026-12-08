import test from 'node:test';
import assert from 'node:assert/strict';
import { canAccessOperation, knownOperations, operationRoles } from '../src/application/role-access-policy.js';

test('administrator can perform each explicitly supported DWBOT operation', () => {
  for (const operation of knownOperations()) {
    assert.equal(canAccessOperation({ role: 'administrator' }, operation), true, operation);
  }
});

test('participant access is limited to own-record actions and public tournament information', () => {
  const allowed = new Set([
    'read-submission-evidence', 'read-submission-artifact', 'correct-reconciled-field',
    'submit-screenshot', 'submit-score-collection', 'read-tournament-dashboard',
    'list-public-tournaments',
  ]);
  for (const operation of knownOperations()) {
    assert.equal(canAccessOperation({ role: 'participant' }, operation), allowed.has(operation), operation);
  }
});

test('participants and support roles cannot invoke event administration or private search', () => {
  for (const role of ['participant', 'operator', 'technical_operator']) {
    for (const operation of ['create-event', 'read-event', 'enroll-event-participant', 'manage-direct-communication-devices', 'search-submissions', 'read-participant-action-receipts', 'read-participant-operation-health']) {
      assert.equal(canAccessOperation({ role }, operation), false, role + ':' + operation);
    }
  }
});

test('unknown operations and malformed actors fail closed, including attempts to read secrets', () => {
  for (const actor of [null, {}, { role: 'guest' }, { role: 'administrator' }]) {
    assert.equal(canAccessOperation(actor, 'read-credential-secret'), false);
    assert.equal(canAccessOperation(actor, 'unknown-operation'), false);
  }
  assert.deepEqual(operationRoles('create-event'), ['administrator']);
});
