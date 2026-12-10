import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateReplayEligibility, evaluateVerifiedReplayEligibility } from '../src/replay/replay-eligibility.js';
const input = () => ({ result: { status: 'review_required', identity: { accountDbId: '123' }, metadata: { gameVersion: 'verified-build', battleResultsSchemaCompatible: true }, fields: [{ fieldName: 'damage', status: 'candidate', normalizedValue: 0 }] }, verifiedAccountId: '123', eventMatch: true, eventGameMatch: true, requiredFields: ['damage'], supportedVersions: ['verified-build'] });
test('complete verified replay accepts genuine zero without routine field review', () => assert.deepEqual(evaluateReplayEligibility(input()), { eligible: true, reasons: [] }));
test('identity, event and unsupported builds independently prevent acceptance', () => {
  for (const change of [{ verifiedAccountId: '456' }, { eventMatch: false }, { supportedVersions: [] }]) assert.equal(evaluateReplayEligibility({ ...input(), ...change }).eligible, false);
});
test('unknown or mismatched BattleResults schema blocks automatic eligibility', () => {
  for (const compatible of [undefined, false]) {
    const data = input();
    data.result.metadata.battleResultsSchemaCompatible = compatible;
    assert.deepEqual(evaluateReplayEligibility(data).reasons, ['battle_results_schema_not_qualified']);
  }
});
test('missing required evidence is never defaulted to one', () => { const value = input(); value.result.fields[0].normalizedValue = null; assert.equal(evaluateReplayEligibility(value).eligible, false); });
test('Training Room evidence requires explicit verified support', () => { const value = input(); value.result.status = 'training_room_review_required'; assert.equal(evaluateReplayEligibility(value).eligible, false); assert.equal(evaluateReplayEligibility({ ...value, trainingRoomVerified: true }).eligible, true); });

test('invalid required values cannot pass eligibility', () => {
  for (const value of [NaN, Infinity, -1, '   ']) {
    const data = input();
    data.result.fields[0].normalizedValue = value;
    assert.equal(evaluateReplayEligibility(data).eligible, false);
  }
});


test('verified eligibility resolves realm-scoped roster identity and excludes revoked links', () => {
  const data = input();
  data.result.identity.realm = 'NA';
  const seen = [];
  const link = { account_db_id: '123', verification_method: 'administrator_verified', revoked_at: null };
  const request = { ...data, participantId: 'p1', accountRepository: { getActive(value) { seen.push(value); return link; } } };
  assert.equal(evaluateVerifiedReplayEligibility(request).eligible, true);
  assert.deepEqual(seen, [{ participantId: 'p1', realm: 'NA' }]);
  link.account_db_id = '456';
  assert.equal(evaluateVerifiedReplayEligibility(request).eligible, false);
  link.account_db_id = '123'; link.revoked_at = '2026-11-09T12:00:00.000Z';
  assert.equal(evaluateVerifiedReplayEligibility(request).eligible, false);
  data.result.identity.realm = null;
  assert.deepEqual(evaluateVerifiedReplayEligibility(request).reasons, ['account_realm_not_verified']);
});

test('eligibility refuses empty, duplicate and non-core required-field policies', () => {
 for (const requiredFields of [[], ['damage', 'damage'], ['player_public.damage']]) assert.throws(() => evaluateReplayEligibility({ ...input(), requiredFields }), /required-field policy/);
});

test('verified participant and event window still require one exact configured event game', () => {
  const data = input();
  data.eventGameMatch = false;
  assert.deepEqual(evaluateReplayEligibility(data).reasons, ['scheduled_event_game_not_verified']);
});