import { METRIC_CATALOG, METRIC_CATALOG_VERSION } from '../scoring/metric-catalog.js';

function choice(choiceId, detail) {
  return detail === undefined ? { choiceId } : { choiceId, detail };
}

export function getPilotStarterEventTimes(now = new Date()) {
  const startsAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const endsAt = new Date(Date.parse(startsAt) + 2 * 60 * 60 * 1000).toISOString();
  const local = (iso) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(iso)).map(({ type, value }) => [type, value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  };
  return Object.freeze({ start: local(startsAt), end: local(endsAt), startsAt, endsAt });
}

/** Owner-authorized starter selections. Runtime approvals are recorded against their exact artifact hash. */
export function createPilotStarterAnswers(now = new Date()) {
  const times = getPilotStarterEventTimes(now);
  const date = times.start.slice(0, 10);
  const metricDefaults = Object.fromEntries(METRIC_CATALOG.map(({ id }) => [id, 'optional']));
  metricDefaults.damage = 'required';
  const answers = {
    event_shape: choice('one_night_pilot'),
    schedule_pattern: choice('single_date'),
    phase_profile: choice('pilot_only'),
    timezone: 'America/New_York',
    expected_scale: '8 participants; 2 teams of 4; 2 waitlist places; one organizer/referee.',
    uses_training_room: choice('yes'),
    includes_race: choice('no'),
    streaming_enabled: choice('no'),
    wants_participant_viewer: choice('yes'),

    event_dates: `${times.start} through ${times.end}, America/New_York. First match is scheduled exactly 24 hours after this starter was prepared. Setup 30 minutes before; check-in 15 minutes before; briefing 5 minutes before.`,
    registration_checkin: 'Registration opens on setup and closes 15 minutes before the scheduled first match. Check-in and roster lock are 10 minutes before start. Late arrivals use the two-place waitlist.',
    session_timing: `One 20-minute game within the two-hour event window ${times.start} to ${times.end} America/New_York; allow 10 minutes for setup and 10 minutes for contingency.`,

    rounds_and_games: 'One round and one game per participant; all scheduled players play the same game. One match is planned for this pilot; no multi-game series.',
    series_format: choice('host_defined', 'Owner-selected best of one: one round, one match, no deciding rematch.'),
    placement_games: 'No separate placement game in this one-night pilot.',

    map_selection_method: choice('per_game'),
    map_pool: [choice('host_defined', 'Estuary is the owner-authorized starter map.')],
    map_mode_time_by_game: `Game 1: Estuary, Standard Battle, Training Room, 20-minute limit; scheduled ${times.start} America/New_York.`,

    team_format: choice('host_defined', 'Two teams of four human participants; no bots. Assign teams by the organizer before the game.'),
    bot_and_roster_rules: '8 active players maximum, 4 per team; no bots. Up to 2 reserves on a first-come waitlist. No substitutions after the game begins. Organizer assigns balanced teams and records the final roster before room launch.',

    ship_eligibility: 'Tier VI researchable Destroyers, Cruisers and Battleships. No carriers, submarines, unreleased ships or test ships. Same eligibility on both teams.',
    ban_categories: [choice('no_additional_bans', 'No additional bans beyond the stated Tier VI researchable surface-ship eligibility.')],
    allowed_mods: 'No gameplay-affecting mods. Cosmetic-only client modifications are allowed if they do not reveal hidden information or alter battle behavior.',

    eligibility_capacity: 'Open registration for 8 players, plus 2 waitlist places. One account per participant. The organizer confirms eligibility, final roster, and substitutions before locking teams.',
    registration_method: choice('one_time_registration'),
    captain_team_identity: 'Sample roster: Blue 01, Blue 02, Blue 03, Blue 04; Gold 01, Gold 02, Gold 03, Gold 04. Blue 01 and Gold 01 are captains. These are unlinked local sample players, not Discord accounts. Replace or link them when real participants join.',

    room_configuration: 'Selected Training Room: YOLO Starter Pilot; sample password: yolo-pilot. Organizer hosts. Map Estuary; Standard Battle; 20 minutes; Blue and Gold teams of four; no bots; no spectators. Join your assigned side and wait for the organizer readiness signal. These saved instructions do not create a room in the game client.',
    lineup_visibility: choice('host_defined', 'Show the Blue and Gold lineups five minutes before the first match after the organizer assigns the sides.'),

    scoring_profile: 'One-night standard single-metric score: Damage is the required primary metric for every player and game. Coefficients begin at neutral 1.0. Kills and all other measures are optional and do not replace Damage. Score-pool values are equation scaling points only, not prizes.',
    required_score_fields: [choice('damage')],
    optional_battleresults_groups: [choice('player_public')],
    metric_collection_policy: {
      schemaVersion: 1,
      catalogVersion: METRIC_CATALOG_VERSION,
      scope: 'tournament_wide',
      defaultPrimaryMetric: 'damage',
      defaults: metricDefaults,
      occurrences: [],
    },
    optional_manual_screenshot_metrics: [choice('spotting_damage'), choice('potential_damage'), choice('fires')],
    additional_log_keys_for_consideration: [choice('battle_create_time'), choice('ship_id')],
    prize_policy: 'No cash, doubloon, or in-game prizes are offered by this starter draft. The score-pool number below is only an equation scale and creates no award or fulfillment promise.',
    prize_pool_schedule: choice('set_before_scoring'),
    side_prizes_enabled: choice('no'),

    score_damage_pool: 1000,
    score_damage_multiplier: 1,
    score_damage_tierPower: 1,
    score_kills_pool: 1000,
    score_kills_multiplier: 1,
    score_kills_tierPower: 1,
    score_class_Destroyer: 1,
    score_class_Cruiser: 1,
    score_class_Battleship: 1,

    evidence_policy_scope: choice('tournament_wide'),
    evidence_requirement_personal_score: choice('optional'),
    evidence_requirement_team_score: choice('optional'),
    evidence_requirement_detailed_report: choice('optional'),
    evidence_requirement_credits_xp: choice('optional'),
    evidence_requirement_replay: choice('optional'),
    evidence_requirement_python_log: choice('required'),
    manual_reward_evidence_notice: choice('understood'),
    evidence_policy: 'Read the matching battle locally and confirm the requested measurements. Keep python.log on the participant device. The organizer reviews Damage before it counts. Screenshots and replay are optional supporting evidence. Participants manually enter any required values without a verified log mapping. Keep evidence private, allow corrections and appeals, and delete it after the selected retention period once disputes are resolved.',
    evidence_appeal_window: choice('one_hour_after_last_game'),
    replay_retention_period: choice('48_hours_minimum'),
    participant_python_log_retention: choice('48_hours_after_resolution'),
    no_show_restart_faults: 'Wait 10 minutes after the scheduled start for a no-show. The organizer may restart once for a verified technical fault before the match becomes official. Record the reason and decision; participants may appeal within the selected appeal window.',

    discord_channel_role_plan: 'Use the DWBOT workspace defaults: #tournament-information, #tournament-chat, #tournament-help, private #admin-operations, and private #replay-intake (reserved only; file relay remains off). Organizer and administrator role IDs are entered during setup; do not expose private evidence in public channels.',
    staff_schedule: 'Organizer/referee briefing 15 minutes before the scheduled start; roster lock 10 minutes before; lineup release and voice/room check 5 minutes before. The organizer records decisions and does not review their own disputed claim.',

    participant_view_pages: [choice('event_overview'), choice('event_schedule'), choice('standings'), choice('round_scores')],
    participant_public_fields: [choice('event_name'), choice('event_status'), choice('event_timezone'), choice('scheduled_at'), choice('phase_name'), choice('player_display_name'), choice('overall_standing'), choice('total_score'), choice('published_round_score')],
    public_fields_and_cadence: 'Publish the schedule before the event and approved standings after each reviewed score update. Only the selected public fields may appear. Never publish tokens, Discord IDs, private evidence, credentials, or unapproved claims.',
    viewer_hosting_details: 'Signed update file and signed text are shared manually through the public tournament-information Discord channel. No live gateway, hosted feed, tunnel, or external hosting is used.',

    participant_viewer_sync_methods: [choice('signed_update')],
    viewer_deployment_plan: 'Organizer generates and reviews a signed public snapshot, then shares its file or text in #tournament-information. Participants import it into the read-only viewer. No live feed or participant write connection is enabled.',
    signed_update_formats: [choice('signed_file'), choice('signed_text')],
    signed_update_publish_location: choice('public_information_channel'),

    rule_summary_reviewed: true,
    unresolved_items: 'Tournament defaults selected and authorized by the owner. Only missing Discord bot credentials, server/organizer identity and channel/command permissions remain to be configured. Sample players are unlinked and no battle has been played.',
  };

  return Object.freeze(answers);
}
