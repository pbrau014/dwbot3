import test from 'node:test';
import assert from 'node:assert/strict';
import { adminCorrectionTargets } from '../src/ui/admin-correction-targets.js';

const evidence = (reconciliations, formatVersion = 1) => ({ format: 'dwbot-submission-evidence', formatVersion, reconciliations });

test('correction target selector exposes only valid reconciled record and field pairs', () => {
  const targets = adminCorrectionTargets(evidence([
    { recordId: 'record-1', fields: [{ fieldName: 'player', selectedValue: 'Pilot' }, { fieldName: 'damage', selectedValue: 1234 }] },
    { recordId: 'bad/id', fields: [{ fieldName: 'xp', selectedValue: 20 }] },
  ]));
  assert.deepEqual(targets.map((item) => item.value), ['record-1|player', 'record-1|damage']);
  assert.match(targets[0].label, /current: "Pilot"/);
});

test('correction target selector fails closed on unsupported evidence and caps output', () => {
  assert.deepEqual(adminCorrectionTargets({}), []);
  const fields = Array.from({ length: 200 }, (_, index) => ({ fieldName: 'field' + index, selectedValue: index }));
  const targets = adminCorrectionTargets(evidence([{ recordId: 'record-1', fields }]));
  assert.equal(targets.length, 80);
  assert(Object.isFrozen(targets));
});

test('correction target selector supports the current bounded evidence format version', () => {
  const targets = adminCorrectionTargets(evidence([
    { recordId: 'record-current', fields: [{ fieldName: 'map', selectedValue: 'Estuary' }] },
  ], 3));
  assert.deepEqual(targets.map((item) => item.value), ['record-current|map']);
});
