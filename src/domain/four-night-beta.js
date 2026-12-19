export const FOUR_NIGHT_BETA_FORMAT = 'four_night_beta';

/** Each entry is one night and one scored game in its own round. */
export const FOUR_NIGHT_BETA_SCHEDULE = Object.freeze([
  { roundNumber: 1, scoreKind: 'damage' },
  { roundNumber: 2, scoreKind: 'kills' },
  { roundNumber: 3, scoreKind: 'race' },
  { roundNumber: 4, scoreKind: 'grand' },
].map(night => Object.freeze({ ...night, gamesPerPlayer: 1 })));

export const SINGLE_NIGHT_PILOT_FORMAT = 'single_night_pilot';

// The workbook fixes each equation. A selection changes only its raw input.
export function workbookSlots(kind) {
  return kind === 'grand' ? ['damage','kills'] : ['damage','kills'].includes(kind) ? [kind] : [];
}

export function nightMetricInputs(night) {
  return Object.fromEntries(workbookSlots(night.scoreKind).map(slot=>[slot,night.formulaInputs?.[slot] ?? slot]));
}

/** Resolve stable round identities and an editable schedule from the shared draft. */
export function createFourNightSchedule(draft, overrides = []) {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(draft.date) ? Date.parse(draft.date + 'T12:00:00Z') : NaN;
  return FOUR_NIGHT_BETA_SCHEDULE.map((night, index) => {
    const override = overrides[index] ?? {};
    return {
      ...night,
      ...(override.map!==undefined?{map:override.map}:{}),
      ...(override.mode!==undefined?{mode:override.mode}:{}),
      ...(override.formulaInputs ? {formulaInputs:{...override.formulaInputs}} : {}),
      ...(override.requiredMetrics ? {requiredMetrics:[...override.requiredMetrics]} : {}),
      date: override.date ?? (Number.isFinite(start)
        ? new Date(start + index * 86400000).toISOString().slice(0, 10) : ''),
      time: override.time ?? draft.time,
      room: override.room ?? draft.room,
      roomInstructions: override.roomInstructions ?? draft.roomInstructions,
      pool: override.pool ?? draft.pool,
      coefficients: Object.fromEntries((night.scoreKind === 'grand'
        ? ['multiplier','tierWeight','damageWeight','killsWeight','timeWeight']
        : ['multiplier','tierPower']).map(key => [key, override.coefficients?.[key] ?? draft[key] ?? 1])),
      evidence: { ...draft.evidence, ...override.evidence },
    };
  });
}
