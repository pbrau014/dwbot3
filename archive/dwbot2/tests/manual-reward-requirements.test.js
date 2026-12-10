import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveRequiredManualRewardMetrics } from '../src/domain/manual-reward-requirements.js';

test('maps only missing host-required core fields to manual reward prompts', () => {
  const result = deriveRequiredManualRewardMetrics({
    requiredCoreFields: ['credits', 'freeXp', 'xp', 'kills'],
    fields: [
      { fieldName: 'credits', reviewState: 'populated', value: 71292 },
      { fieldName: 'freeXp', reviewState: 'absent', value: null },
      { fieldName: 'xp', reviewState: 'human_reviewed', value: 9016 },
      { fieldName: 'kills', reviewState: 'absent', value: null },
    ],
  });
  assert.deepEqual(result, ['freeXp']);
});

test('legacy core-field policy does not imply new Damage/Kills manual fallback without the metric catalog', () => {
  assert.deepEqual(deriveRequiredManualRewardMetrics({ requiredCoreFields: ['damage', 'kills'], fields: [] }), []);
});
