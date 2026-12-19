import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduleLines, publicStandingColumns, visiblePublicStandingFields, formatScore, submissionScore, standingColumns } from '../src/participant-viewer/public-standings.js';

test('both Readers preserve Discord microunits, status and selected score detail',()=>{
  assert.equal(formatScore(0),'0.000000');
  assert.equal(formatScore(-1),'-0.000001');
  assert.equal(formatScore(Number.MAX_SAFE_INTEGER),'9007199254.740991');
  assert.equal(submissionScore({scoreStatus:'needs_review',totalMicrounits:12}),'Score needs review');
  assert.equal(submissionScore({scoreStatus:'current',totalMicrounits:19151253505}),'Score 19151.253505');
  const view={pageIds:['standings','round_scores'],publicFieldIds:['total_score','published_round_score']};
  const row={displayName:'Hidden',scoreTotalMicrounits:2,battleScores:[{scoreMicrounits:99}],
    roundScores:[{roundNumber:2,scoreMicrounits:1}]};
  assert.deepEqual(standingColumns(view,row).map(c=>c.value),['0.000002','Round 2: 0.000001']);
  assert.deepEqual(standingColumns({},row),[]);
});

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

test('Reader schedule respects published pages and fields independently',()=>{
  const schedule=[{title:'Night 1',startsAt:'2026-08-01T20:00:00-05:00',status:'active',description:'private'}];
  const view={pageIds:['event_schedule'],publicFieldIds:['scheduled_at','event_status']};
  assert.deepEqual(scheduleLines({view,schedule}),['2026-08-02 01:00:00 UTC · active']);
  view.publicFieldIds=['phase_name'];
  assert.deepEqual(scheduleLines({view,schedule}),['Night 1']);
  view.pageIds=[];
  assert.deepEqual(scheduleLines({view,schedule}),[]);
  assert.deepEqual(scheduleLines({}),[]);
});
