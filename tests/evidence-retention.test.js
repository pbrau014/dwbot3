import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateEvidenceExpiry } from '../src/domain/evidence-retention.js';

const policy = (replayChoice, logChoice = '7_days_after_resolution') => ({
  status: 'host_selected_draft_policy_not_enforced',
  automaticDeletionEnabled: false,
  appealWindow: { choiceId: '48_hours' },
  replay: { choiceId: replayChoice },
  participantPythonLog: { choiceId: logChoice },
});

test('replay expiry observes both selected retention and the 48-hour governing floor', () => {
  const battleAt = '2026-11-01T12:00:00.000Z';
  const floorOnly = calculateEvidenceExpiry({ evidenceType: 'replay', policy: policy('48_hours_minimum'), battleAt,
    finalResolutionAt: '2026-11-02T12:00:00.000Z' });
  assert.equal(floorOnly.expiryAt, '2026-11-03T12:00:00.000Z');
  const finalResolutionAt = '2026-11-05T12:00:00.000Z';
  const minimum = calculateEvidenceExpiry({ evidenceType: 'replay', policy: policy('48_hours_minimum'), battleAt, finalResolutionAt });
  assert.deepEqual(minimum, { status: 'calculated_not_enforced', expiryAt: finalResolutionAt, blockers: [] });
  const selected = calculateEvidenceExpiry({ evidenceType: 'replay', policy: policy('7_days_after_result'), battleAt,
    resultPostedAt: '2026-11-02T12:00:00.000Z', finalResolutionAt });
  assert.equal(selected.expiryAt, '2026-11-09T12:00:00.000Z');
});

test('new screenshot retention uses the measurement policy and honors active disputes',()=>{
  const policy={status:'host_selected_draft_policy_not_enforced',automaticDeletionEnabled:false,
    appealWindow:{choiceId:'48_hours'},participantPythonLog:null,participantLogScoreRetention:{choiceId:'48_hours_after_resolution'}};
  const input={evidenceType:'participant_screenshot',policy,finalResolutionAt:'2026-11-01T12:00:00.000Z'};
  assert.equal(calculateEvidenceExpiry(input).expiryAt,'2026-11-03T12:00:00.000Z');
  assert.equal(calculateEvidenceExpiry({...input,openHolds:['dispute']}).expiryAt,null);
});

test('python.log retention starts after final appeal and dispute resolution', () => {
  const result = calculateEvidenceExpiry({ evidenceType: 'participant_python_log', policy: policy('48_hours_minimum', '7_days_after_resolution'),
    finalResolutionAt: '2026-11-05T12:00:00.000Z' });
  assert.equal(result.expiryAt, '2026-11-12T12:00:00.000Z');
  assert.equal(result.status, 'calculated_not_enforced');
});

test('one-hour-after-last-game is a recognized appeal policy for retention holds', () => {
  const result = calculateEvidenceExpiry({ evidenceType: 'participant_python_log',
    policy: { ...policy('48_hours_minimum'), appealWindow: { choiceId: 'one_hour_after_last_game' } },
    finalResolutionAt: '2026-11-05T12:00:00.000Z' });
  assert.equal(result.status, 'calculated_not_enforced');
  assert.equal(result.expiryAt, '2026-11-12T12:00:00.000Z');
});

test('open holds and unresolved custom policy do not produce an expiry', () => {
  const held = calculateEvidenceExpiry({ evidenceType: 'replay', policy: policy('48_hours_minimum'),
    battleAt: '2026-11-01T12:00:00.000Z', finalResolutionAt: '2026-11-03T12:00:00.000Z', openHolds: ['appeal'] });
  assert.deepEqual(held, { status: 'held', expiryAt: null, blockers: ['appeal'] });
  const custom = calculateEvidenceExpiry({ evidenceType: 'participant_python_log', policy: policy('48_hours_minimum', 'custom') });
  assert.equal(custom.status, 'policy_unresolved');
  assert.equal(custom.expiryAt, null);
});

test('expiry calculation never treats an unsupported policy or evidence type as deletion authority', () => {
  const unsupportedPolicy = calculateEvidenceExpiry({ evidenceType: 'replay', policy: { status: 'confirmed', automaticDeletionEnabled: true } });
  assert.equal(unsupportedPolicy.status, 'policy_unresolved');
  const unrecognizedAppeal = calculateEvidenceExpiry({ evidenceType: 'replay', policy: { ...policy('48_hours_minimum'), appealWindow: { choiceId: 'custom' } } });
  assert.equal(unrecognizedAppeal.status, 'policy_unresolved');
  assert.equal(unrecognizedAppeal.expiryAt, null);
  const unsupportedType = calculateEvidenceExpiry({ evidenceType: 'screenshot', policy: policy('48_hours_minimum') });
  assert.equal(unsupportedType.status, 'unsupported_evidence_type');
  assert.throws(() => calculateEvidenceExpiry({ evidenceType: 'replay', policy: policy('48_hours_minimum'),
    battleAt: '2026-11-01', finalResolutionAt: '2026-11-03T12:00:00.000Z' }), /normalized UTC/);
  assert.throws(() => calculateEvidenceExpiry({ evidenceType: 'replay', policy: policy('48_hours_minimum'), openHolds: ['unknown'] }), /hold list/);
});
