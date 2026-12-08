import test from 'node:test';
import assert from 'node:assert/strict';
import { applyGatewayOutageDeadlineGrace, calculateAppealDeadline } from '../src/domain/appeal-window.js';

test('appeal deadline follows the exact host-selected result-posting window', () => {
  const resultPostedAt = '2026-11-15T23:30:00.000Z';
  assert.equal(calculateAppealDeadline({ choiceId: 'no_fixed_window', resultPostedAt }), null);
  assert.equal(calculateAppealDeadline({ choiceId: '24_hours', resultPostedAt }), '2026-11-16T23:30:00.000Z');
  assert.equal(calculateAppealDeadline({ choiceId: '48_hours', resultPostedAt }), '2026-11-17T23:30:00.000Z');
  assert.equal(calculateAppealDeadline({ choiceId: '7_days', resultPostedAt }), '2026-11-22T23:30:00.000Z');
  assert.equal(calculateAppealDeadline({ choiceId: '14_days', resultPostedAt }), '2026-11-29T23:30:00.000Z');
});

test('recommended default appeal deadline is one hour after the recorded last game end', () => {
  assert.equal(calculateAppealDeadline({ choiceId: 'one_hour_after_last_game', lastGameEndedAt: '2026-11-16T02:14:30.000Z' }), '2026-11-16T03:14:30.000Z');
  assert.throws(() => calculateAppealDeadline({ choiceId: 'one_hour_after_last_game' }), /last game end time.*normalized UTC/);
  assert.throws(() => calculateAppealDeadline({ choiceId: 'one_hour_after_last_game', lastGameEndedAt: '2026-02-30T00:00:00.000Z' }), /last game end time.*normalized UTC/);
});

test('appeal deadline refuses unselected, malformed, and unsupported policies', () => {
  assert.throws(() => calculateAppealDeadline({ choiceId: null, resultPostedAt: '2026-11-15T23:30:00.000Z' }), /host-selected/);
  assert.throws(() => calculateAppealDeadline({ choiceId: '24_hours', resultPostedAt: '2026-11-15' }), /normalized UTC/);
  assert.throws(() => calculateAppealDeadline({ choiceId: 'custom', resultPostedAt: '2026-11-15T23:30:00.000Z' }), /host-selected/);
});

test('appeal deadline extends by the full duration of a Gateway outage that spans its cutoff', () => {
  const result = applyGatewayOutageDeadlineGrace({ deadlineAt: '2026-11-16T12:00:00.000Z', asOf: '2026-11-16T15:00:00.000Z', outages: [
    { outageId: 'dgo_00000000000000000000000000000001', guildId: '12345678901234567', startedAt: '2026-11-16T10:00:00.000Z', endedAt: '2026-11-16T13:00:00.000Z' },
  ] });
  assert.deepEqual(result, { deadlineAt: '2026-11-16T15:00:00.000Z', originalDeadlineAt: '2026-11-16T12:00:00.000Z', graceAppliedMs: 3 * 60 * 60 * 1000,
    outagesApplied: 1, outageIdsApplied: ['dgo_00000000000000000000000000000001'] });
});

test('appeal deadline ignores outages that do not overlap the current cutoff and extends overlapping recovery outages in order', () => {
  const result = applyGatewayOutageDeadlineGrace({ deadlineAt: '2026-11-16T12:00:00.000Z', asOf: '2026-11-16T18:00:00.000Z', outages: [
    { outageId: 'dgo_00000000000000000000000000000001', guildId: '12345678901234567', startedAt: '2026-11-16T09:00:00.000Z', endedAt: '2026-11-16T11:00:00.000Z' },
    { outageId: 'dgo_00000000000000000000000000000002', guildId: '12345678901234567', startedAt: '2026-11-16T14:00:00.000Z', endedAt: '2026-11-16T15:00:00.000Z' },
    { outageId: 'dgo_00000000000000000000000000000003', guildId: '12345678901234567', startedAt: '2026-11-16T11:00:00.000Z', endedAt: '2026-11-16T13:00:00.000Z' },
    { outageId: 'dgo_00000000000000000000000000000004', guildId: '12345678901234567', startedAt: '2026-11-16T14:30:00.000Z', endedAt: '2026-11-16T16:30:00.000Z' },
  ] });
  assert.equal(result.deadlineAt, '2026-11-16T16:30:00.000Z');
  assert.equal(result.outagesApplied, 3);
  assert.equal(result.graceAppliedMs, 4.5 * 60 * 60 * 1000);
  assert.deepEqual(result.outageIdsApplied, [
    'dgo_00000000000000000000000000000003', 'dgo_00000000000000000000000000000002', 'dgo_00000000000000000000000000000004',
  ]);
});

test('appeal deadline includes an outage ending exactly at its cutoff and clips an open outage at evaluation time', () => {
  const result = applyGatewayOutageDeadlineGrace({ deadlineAt: '2026-11-16T12:00:00.000Z', asOf: '2026-11-16T13:00:00.000Z', outages: [
    { outageId: 'dgo_00000000000000000000000000000005', guildId: '12345678901234567', startedAt: '2026-11-16T11:00:00.000Z', endedAt: '2026-11-16T12:00:00.000Z' },
  ] });
  assert.equal(result.deadlineAt, '2026-11-16T13:00:00.000Z');
  const open = applyGatewayOutageDeadlineGrace({ deadlineAt: '2026-11-16T12:00:00.000Z', asOf: '2026-11-16T13:00:00.000Z', outages: [
    { outageId: 'dgo_00000000000000000000000000000006', guildId: '12345678901234567', startedAt: '2026-11-16T11:00:00.000Z', endedAt: null },
  ] });
  assert.equal(open.deadlineAt, '2026-11-16T14:00:00.000Z');
  assert.equal(open.graceAppliedMs, 2 * 60 * 60 * 1000);
});

test('appeal deadline ignores future outage history and rejects duplicated incident identifiers', () => {
  const future = { outageId: 'dgo_00000000000000000000000000000007', guildId: '12345678901234567',
    startedAt: '2026-11-16T16:00:00.000Z', endedAt: '2026-11-16T17:00:00.000Z' };
  const result = applyGatewayOutageDeadlineGrace({ deadlineAt: '2026-11-16T12:00:00.000Z', asOf: '2026-11-16T15:00:00.000Z', outages: [future] });
  assert.equal(result.deadlineAt, '2026-11-16T12:00:00.000Z');
  const current = { ...future, startedAt: '2026-11-16T11:00:00.000Z', endedAt: '2026-11-16T13:00:00.000Z' };
  assert.throws(() => applyGatewayOutageDeadlineGrace({ deadlineAt: '2026-11-16T12:00:00.000Z', asOf: '2026-11-16T15:00:00.000Z',
    outages: [current, current] }), /history is invalid/);
});
