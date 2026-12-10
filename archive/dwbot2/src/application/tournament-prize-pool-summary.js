const ID = /^[A-Za-z0-9_-]{1,80}$/;
const SCORE_KINDS = new Set(['damage', 'kills', 'race', 'grand']);
const POOL_PHASES = new Set(['pilot', 'single_event', 'regular_season', 'postseason', 'custom']);

function validNight(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value + 'T00:00:00.000Z')) &&
    new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value;
}

export function createTournamentPrizePoolSummaryService({ eventGamesRepository, eventConfigurationsRepository, eventScoringCoefficientsRepository }) {
  if (typeof eventGamesRepository?.list !== 'function' || typeof eventConfigurationsRepository?.getLatest !== 'function' ||
      typeof eventScoringCoefficientsRepository?.getLatest !== 'function') {
    throw new Error('Tournament score-pool summary dependencies are required.');
  }

  function get({ eventId, actor } = {}) {
    if (actor?.role !== 'administrator') throw new Error('Tournament score-pool summaries require an administrator.');
    if (!ID.test(eventId || '')) throw new Error('Event identity is invalid.');

    const configuration = eventConfigurationsRepository.getLatest({ eventId });
    const rulePackage = configuration?.configuration?.rulePackage;
    const compiled = rulePackage?.compiledScoringProfile;
    const poolScheduleChoice = rulePackage?.prizeConfiguration?.equationPoolSchedule?.choiceId;
    const games = eventGamesRepository.list({ eventId }).filter(game => game.status !== 'void');
    const groups = new Map();
    const blockers = [];
    if (!['same_each_night', 'amount_by_night', 'amount_by_phase', 'set_before_scoring'].includes(poolScheduleChoice)) {
      blockers.push(Object.freeze({ code: 'equation_pool_schedule_choice_missing' }));
    }

    for (const game of games) {
      if (!validNight(game.scoring_night_key) || !SCORE_KINDS.has(game.score_kind)) {
        blockers.push(Object.freeze({ code: 'scheduled_game_pool_context_incomplete', gameId: game.game_id }));
        continue;
      }
      const group = groups.get(game.scoring_night_key) || { scoringNightKey: game.scoring_night_key, scoreKinds: new Set(), tournamentPhases: new Set(), games: [] };
      group.scoreKinds.add(game.score_kind);
      if (game.tournament_phase) group.tournamentPhases.add(game.tournament_phase);
      group.games.push(game);
      groups.set(game.scoring_night_key, group);
    }

    const nights = [...groups.values()].sort((left, right) => left.scoringNightKey.localeCompare(right.scoringNightKey)).map(group => {
      if (group.scoreKinds.size !== 1) {
        blockers.push(Object.freeze({ code: 'scoring_night_has_multiple_formula_families', scoringNightKey: group.scoringNightKey }));
        return Object.freeze({ scoringNightKey: group.scoringNightKey, gameCount: group.games.length, scoreKind: null, poolAmount: null, poolStatus: 'blocked' });
      }
      const scoreKind = [...group.scoreKinds][0];
      if (poolScheduleChoice === 'amount_by_phase' && (group.tournamentPhases.size !== 1 || !POOL_PHASES.has([...group.tournamentPhases][0]))) {
        blockers.push(Object.freeze({ code: 'scoring_night_phase_missing_or_ambiguous', scoringNightKey: group.scoringNightKey }));
        return Object.freeze({ scoringNightKey: group.scoringNightKey, gameCount: group.games.length, scoreKind, poolAmount: null, poolStatus: 'blocked' });
      }
      if (scoreKind === 'grand') return Object.freeze({ scoringNightKey: group.scoringNightKey, gameCount: group.games.length,
        scoreKind, poolAmount: null, poolStatus: 'not_used_by_fixed_grand_formula', profileVersion: null });

      const gameConfigurationIds = new Set(group.games.map(game => game.event_configuration_id));
      if (!configuration || gameConfigurationIds.size !== 1 || !gameConfigurationIds.has(configuration.event_configuration_id)) {
        blockers.push(Object.freeze({ code: 'scoring_night_configuration_not_current', scoringNightKey: group.scoringNightKey }));
        return Object.freeze({ scoringNightKey: group.scoringNightKey, gameCount: group.games.length, scoreKind, poolAmount: null, poolStatus: 'blocked' });
      }
      const profile = eventScoringCoefficientsRepository.getLatest({ eventId, scoringNightKey: group.scoringNightKey,
        eventConfigurationId: configuration.event_configuration_id });
      if (profile && profile.scoreKind !== scoreKind) {
        blockers.push(Object.freeze({ code: 'saved_scoring_profile_formula_mismatch', scoringNightKey: group.scoringNightKey }));
        return Object.freeze({ scoringNightKey: group.scoringNightKey, gameCount: group.games.length, scoreKind, poolAmount: null, poolStatus: 'blocked' });
      }
      const tournamentPhase = poolScheduleChoice === 'amount_by_phase' ? [...group.tournamentPhases][0] : null;
      const phasePool = tournamentPhase && typeof eventScoringCoefficientsRepository.getLatestPhasePool === 'function'
        ? eventScoringCoefficientsRepository.getLatestPhasePool({ eventId, tournamentPhase, eventConfigurationId: configuration.event_configuration_id }) : null;
      const settings = profile?.settings || compiled?.profile?.[scoreKind];
      const phaseDefaultApplies = poolScheduleChoice === 'amount_by_phase' && !profile;
      const poolAmount = profile?.settings?.pool ?? phasePool?.poolAmount ?? settings?.pool;
      const requiresNightProfile = poolScheduleChoice === 'amount_by_night';
      const missingPhaseDefault = phaseDefaultApplies && !phasePool;
      if (!compiled?.profile || (requiresNightProfile && !profile) || missingPhaseDefault ||
          typeof poolAmount !== 'number' || !Number.isFinite(poolAmount) || poolAmount < 0 || poolAmount > 1_000_000_000) {
        blockers.push(Object.freeze({ code: missingPhaseDefault ? 'scoring_phase_pool_unassigned' : 'scoring_night_pool_unassigned', scoringNightKey: group.scoringNightKey,
          ...(tournamentPhase ? { tournamentPhase } : {}) }));
        return Object.freeze({ scoringNightKey: group.scoringNightKey, gameCount: group.games.length, scoreKind, poolAmount: null, poolStatus: 'unassigned', profileVersion: profile?.profileVersion ?? null });
      }
      return Object.freeze({ scoringNightKey: group.scoringNightKey, gameCount: group.games.length, scoreKind, poolAmount,
        tournamentPhase, poolStatus: 'assigned', poolSource: profile ? 'night_override' : phaseDefaultApplies ? 'phase_default' : 'event_default',
        profileVersion: profile?.profileVersion ?? 0, phasePoolVersion: phasePool?.profileVersion ?? null });
    });

    const poolNights = nights.filter(night => night.poolStatus === 'assigned');
    if (poolScheduleChoice === 'same_each_night' && new Set(poolNights.map(night => night.poolAmount)).size > 1) {
      blockers.push(Object.freeze({ code: 'same_each_night_pool_mismatch' }));
    }
    const totalEquationPool = blockers.length === 0 && nights.length > 0
      ? poolNights.reduce((total, night) => total + night.poolAmount, 0)
      : null;
    return Object.freeze({ schemaVersion: 1, eventId, configurationId: configuration?.event_configuration_id || null, poolScheduleChoice,
      status: totalEquationPool === null ? 'incomplete' : 'ready', nights: Object.freeze(nights),
      totalEquationPool, equationPoolNightCount: poolNights.length,
      actualAwards: Object.freeze({ status: 'separate_and_not_calculated', total: null }),
      blockers: Object.freeze(blockers) });
  }

  return Object.freeze({ get });
}
