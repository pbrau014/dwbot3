import test from 'node:test';
import assert from 'node:assert/strict';
import { publicStandingColumns, visiblePublicStandingFields } from '../src/participant-viewer/public-standings.js';

test('standings render only columns selected for the visible tournament pages', () => {
  const selection = { pageIds: ['standings'], publicFieldIds: ['overall_standing', 'player_display_name', 'total_score'] };
  const columns = publicStandingColumns({ ...selection, values: {
    overall_standing: 1, player_display_name: 'Synthetic Participant', team_label: 'Hidden team',
    total_score: '1.25', published_battle_score: 'Hidden battle score', published_round_score: 'Hidden round score',
  } });
  assert.deepEqual(columns, [
    { field: 'overall_standing', value: 1 },
    { field: 'player_display_name', value: 'Synthetic Participant' },
    { field: 'total_score', value: '1.25' },
  ]);
  assert.deepEqual(visiblePublicStandingFields(selection), ['overall_standing', 'player_display_name', 'total_score']);
});

test('battle and round scores require both their page and their public-field approval', () => {
  assert.deepEqual(visiblePublicStandingFields({
    pageIds: ['battle_scores'], publicFieldIds: ['player_display_name', 'published_battle_score', 'published_round_score'],
  }), ['player_display_name', 'published_battle_score']);
  assert.deepEqual(publicStandingColumns({
    pageIds: ['standings'], publicFieldIds: ['published_battle_score'], values: { published_battle_score: 'private' },
  }), []);
});
