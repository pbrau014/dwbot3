import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const schema = JSON.parse(readFileSync(resolve(repoRoot, 'schemas/protocol-v1.schema.json'), 'utf8'));
const fixtures = JSON.parse(readFileSync(resolve(repoRoot, 'tests/fixtures/protocol-v1-fixtures.json'), 'utf8'));

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateEnvelope = ajv.compile(schema);

function hasValidChronology(envelope) {
  const created = Date.parse(envelope.createdAt);
  const expires = Date.parse(envelope.expiresAt);
  return Number.isFinite(created) && Number.isFinite(expires) && expires > created;
}

test('protocol schema is Draft 2020-12 and strict at the envelope boundary', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(validateEnvelope.errors, null);
});

for (const fixture of fixtures.valid) {
  test(`accepts valid fixture: ${fixture.name}`, () => {
    assert.equal(validateEnvelope(fixture.envelope), true, JSON.stringify(validateEnvelope.errors));
    assert.equal(hasValidChronology(fixture.envelope), true);
  });
}

for (const fixture of fixtures.invalid) {
  test(`rejects invalid fixture: ${fixture.name}`, () => {
    assert.equal(validateEnvelope(fixture.envelope), false, fixture.reason);
  });
}

for (const fixture of fixtures.semantic_invalid) {
  test(`rejects semantic invalidity: ${fixture.name}`, () => {
    assert.equal(validateEnvelope(fixture.envelope), true,
      'The JSON Schema intentionally cannot compare the two timestamp values');
    assert.equal(hasValidChronology(fixture.envelope), false, fixture.reason);
  });
}

test('MESSAGE_ACK requires correlationId and ackState', () => {
  const missing = {
    protocolVersion: '1.0.0', messageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    senderDeviceId: 'dev_reader_node_01', recipientDeviceId: 'admin_host',
    messageType: 'MESSAGE_ACK', schemaVersion: 1,
    createdAt: '2026-12-08T01:30:00.000Z', expiresAt: '2026-12-08T01:31:00.000Z', payload: {}
  };
  assert.equal(validateEnvelope(missing), false);
});

test('host-originated response envelopes accept admin_host as sender', () => {
  const response = {
    protocolVersion: '1.0.0',
    messageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    senderDeviceId: 'admin_host',
    recipientDeviceId: 'dev_reader_node_01',
    messageType: 'SNAPSHOT_DELIVER',
    schemaVersion: 1,
    createdAt: '2026-12-08T01:30:00.000Z',
    expiresAt: '2026-12-08T01:31:00.000Z',
    correlationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    payload: { signedSnapshot: {} },
  };
  assert.equal(validateEnvelope(response), true, JSON.stringify(validateEnvelope.errors));
});
