import test from 'node:test';
import assert from 'node:assert/strict';
import { previewWorkbookScores } from '../src/application/scoring-preview.js';
const request = { kind: 'damage', players: [{ id: 'p1', games: Array.from({ length: 7 }, () => ({ metric: 100, tier: 5, classWeight: 2 })) }], settings: { multiplier: 1, pool: 100, tierPower: 1 } };
test('administrator preview uses shared scorer and explicitly marks non-authoritative scenario output', () => {
 const result = previewWorkbookScores({ ...request, actor: { role: 'administrator' } });
 assert.equal(result.preview, true); assert.equal(result.authoritative, false);
 // Seven qualifying games each use the current workbook Damage expression;
 // the approved neutral-coefficient scenario totals 400 for this fixture.
 assert.ok(Math.abs(result.calculation.results[0].score - 400) < 1e-9);
 assert.match(result.calculation.inputsHash, /^[a-f0-9]{64}$/);
});
test('participant and unknown roles cannot calculate administrator previews', () => {
 for (const actor of [null, { role: 'participant' }, { role: 'technical_operator' }]) assert.throws(() => previewWorkbookScores({ ...request, actor }), /administrator/);
});
