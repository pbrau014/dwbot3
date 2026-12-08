import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  QUESTIONNAIRE_CATALOG,
  validateQuestionnaireCatalog,
  getQuestionnaireScreens,
  evaluateQuestionnaireAnswers,
  getQuestionnaireDefaultAnswer,
} from '../src/setup/tournament-questionnaire.js';
import { groupQuestionnaireScreens, pruneQuestionnaireAnswers } from '../src/ui/organizer-setup-view.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = path.join(here, '..', 'config', 'tournament-questionnaire.v1.json');

function discoveryAnswers(overrides = {}) {
  return {
    event_shape: { choiceId: 'one_night_pilot' },
    schedule_pattern: { choiceId: 'single_date' },
    phase_profile: { choiceId: 'pilot_only' },
    timezone: 'America/New_York',
    expected_scale: '12 players across two teams',
    uses_training_room: { choiceId: 'no' },
    includes_race: { choiceId: 'no' },
    streaming_enabled: { choiceId: 'no' },
    wants_participant_viewer: { choiceId: 'no' },
    ...overrides,
  };
}

test('catalog is versioned, source-linked, uniquely keyed, and contains no selected defaults', async () => {
  const raw = JSON.parse(await readFile(catalogPath, 'utf8'));
  assert.equal(raw.registryVersion, '2026-11-13.13');
  assert.equal(validateQuestionnaireCatalog(raw), true);
  const containsChoice = (value, choiceId) => value && typeof value === 'object' &&
    (value.id === choiceId || Object.values(value).some((child) => containsChoice(child, choiceId)));
  assert.equal(containsChoice(raw, 'round_scores'), true);
  assert.equal(containsChoice(raw, 'published_round_score'), true);
  assert.equal(containsChoice(raw, 'awards'), true);
  assert.equal(containsChoice(raw, 'public_award_details'), true);
  const tunnelQuestion = raw.screens.find((screen) => screen.id === 'viewer-tunnel-connection').questions.find((question) => question.id === 'managed_tunnel_provider');
  assert.match(tunnelQuestion.options.find((option) => option.id === 'tailscale_funnel').description, /beta/i);
  assert.match(tunnelQuestion.options.find((option) => option.id === 'tailscale_funnel').officialUrl, /^https:\/\//);
  assert.match(tunnelQuestion.options.find((option) => option.id === 'cloudflare_tunnel').description, /domain/i);
  assert.match(tunnelQuestion.options.find((option) => option.id === 'cloudflare_tunnel').description, /copyable cloudflared run command/i);
  assert.equal(QUESTIONNAIRE_CATALOG.screens.find((screen) => screen.id === 'viewer-tunnel-connection').questions.find((question) => question.id === 'cloudflare_tunnel_id').required, false);
  assert.match(tunnelQuestion.options.find((option) => option.id === 'ngrok').description, /interstitial/i);
  assert.match(tunnelQuestion.options.find((option) => option.id === 'ngrok').description, /1 GB.*20,000 HTTP(?:\/S)? requests/i);
  assert.match(tunnelQuestion.options.find((option) => option.id === 'cloudflare_quick_tunnel').status, /development_only/i);
  assert.match(QUESTIONNAIRE_CATALOG.screens.find((screen) => screen.id === 'viewer-tunnel-connection').questions.find((question) => question.id === 'tunnel_account_and_limits_plan').prompt, /free service only/i);
  assert.ok(tunnelQuestion.options.find((option) => option.id === 'tailscale_funnel').setupSteps.length >= 4);
  assert.ok(tunnelQuestion.options.find((option) => option.id === 'cloudflare_tunnel').setupSteps.length >= 3);
  assert.ok(tunnelQuestion.options.find((option) => option.id === 'ngrok').setupSteps.length >= 3);
  assert.match(tunnelQuestion.options.find((option) => option.id === 'tailscale_funnel').setupSteps.join(' '), /do not enter.*password|never enter.*password/i);
  const tunnelProgress = QUESTIONNAIRE_CATALOG.screens.find((screen) => screen.id === 'viewer-tunnel-connection').questions.find((question) => question.id === 'tunnel_provider_setup_progress');
  assert.deepEqual(tunnelProgress.options.map((option) => option.id), ['waiting', 'operator_steps_complete']);
  assert.equal(tunnelProgress.defaultChoiceId, undefined, 'the organizer must explicitly report external setup progress');
  const screenshotPolicy = raw.screens.find((screen) => screen.id === 'evidence-requirements-screenshots');
  for (const id of ['evidence_requirement_personal_score', 'evidence_requirement_team_score', 'evidence_requirement_detailed_report', 'evidence_requirement_credits_xp']) {
    const question = screenshotPolicy.questions.find((item) => item.id === id);
    assert.equal(question.defaultChoiceId, 'optional', `${id} should default to optional evidence`);
    if (id === 'evidence_requirement_team_score' || id === 'evidence_requirement_credits_xp') {
      assert.match(question.prompt, /optional by default/i);
      assert.ok(question.options.some((option) => option.id === 'required'), 'host override remains available');
    }
  }
  assert.equal(QUESTIONNAIRE_CATALOG.discoveryScreenId, 'general-discovery');
  for (const screen of raw.screens) {
    for (const question of screen.questions) {
      assert.ok(question.sourceTopic);
      assert.ok(question.sourceRefs.length > 0);
      for (const option of question.options || []) {
        assert.ok(option.status);
        assert.equal(Object.hasOwn(option, 'default'), false);
        assert.equal(Object.hasOwn(option, 'selectedByDefault'), false);
      }
    }
  }
});

test('general questionnaire defaults to signed updates and keeps live route details conditional', () => {
  const questions = QUESTIONNAIRE_CATALOG.screens.flatMap((screen) => screen.questions);
  const byId = new Map(questions.map((question) => [question.id, question]));
  assert.equal(byId.get('wants_participant_viewer').defaultChoiceId, 'yes');
  assert.deepEqual(getQuestionnaireDefaultAnswer(byId.get('participant_viewer_sync_methods')),
    [{ choiceId: 'signed_update' }]);
  assert.deepEqual(getQuestionnaireDefaultAnswer(byId.get('participant_connection_mode')),
    { choiceId: 'managed_tunnel' });
  assert.deepEqual(getQuestionnaireDefaultAnswer(byId.get('signed_update_formats')),
    [{ choiceId: 'signed_file' }, { choiceId: 'signed_text' }]);
  assert.deepEqual(getQuestionnaireDefaultAnswer(byId.get('signed_update_publish_location')),
    { choiceId: 'public_information_channel' });
  assert.equal(byId.get('managed_tunnel_provider').defaultChoiceId, undefined,
    'the organizer must select and approve an available tunnel provider');
});

test('host must choose appeal, replay, and score-value retention policies without defaults', () => {
  const screen = QUESTIONNAIRE_CATALOG.screens.find((item) => item.id === 'evidence-incidents');
  for (const id of ['evidence_appeal_window', 'replay_retention_period', 'participant_python_log_retention']) {
    const question = screen.questions.find((item) => item.id === id);
    assert.equal(question.answerType, 'choice');
    assert.equal(question.required, true);
    assert.ok(question.options.length >= 4);
    assert.ok(question.options.some((option) => option.id === 'custom' && option.requiresDetail));
    assert.equal(question.options.some((option) => Object.hasOwn(option, 'default') || Object.hasOwn(option, 'selectedByDefault')), false);
  }
  const scoreEvidence = QUESTIONNAIRE_CATALOG.screens.find((item) => item.id === 'evidence-requirements-files')
    .questions.find((item) => item.id === 'evidence_requirement_python_log');
  assert.match(scoreEvidence.prompt, /require only the configured score value/i);
  assert.match(scoreEvidence.prompt, /full file .* never uploaded or retained/i);
  assert.doesNotMatch(screen.questions.find((item) => item.id === 'participant_python_log_retention').prompt, /complete participant python\.log/i);
  const result = evaluateQuestionnaireAnswers(discoveryAnswers());
  for (const id of ['evidence_appeal_window', 'replay_retention_period', 'participant_python_log_retention']) {
    assert.ok(result.missingQuestionIds.includes(id));
  }
  const customAnswers = discoveryAnswers({
    evidence_appeal_window: { choiceId: 'custom', detail: 'Synthetic 3-day appeal window after score posting' },
    replay_retention_period: { choiceId: 'custom', detail: 'Synthetic 30 days after event close, extended for disputes' },
    participant_python_log_retention: { choiceId: 'custom', detail: 'Synthetic 14 days after all disputes close' },
  });
  const custom = evaluateQuestionnaireAnswers(customAnswers);
  assert.equal(custom.invalidAnswers.some((item) => item.questionId.startsWith('evidence_') || item.questionId.includes('retention')), false);
});

test('publication questionnaire uses explicit page and public-field allowlists', async () => {
  const raw = JSON.parse(await readFile(catalogPath, 'utf8'));
  const publication = raw.screens.find((screen) => screen.id === 'publication');
  const pages = publication.questions.find((question) => question.id === 'participant_view_pages');
  const fields = publication.questions.find((question) => question.id === 'participant_public_fields');
  const scoring = raw.screens.find((screen) => screen.id === 'scoring-prizes');
  const requiredScoreFields = scoring.questions.find((question) => question.id === 'required_score_fields');
  const optionalMetricGroups = scoring.questions.find((question) => question.id === 'optional_battleresults_groups');
  assert.ok(pages, 'participant page choices must be present');
  assert.ok(fields, 'participant public-field choices must be present');
  assert.equal(pages.answerType, 'multi');
  assert.equal(pages.required, true);
  assert.ok(pages.options.some((option) => option.id === 'standings'));
  assert.ok(pages.options.some((option) => option.id === 'event_rules'));
  assert.ok(pages.options.some((option) => option.id === 'awards'));
  assert.equal(fields.answerType, 'multi');
  assert.equal(fields.required, true);
  assert.ok(fields.options.some((option) => option.id === 'player_display_name'));
  assert.ok(fields.options.some((option) => option.id === 'published_battle_score'));
  assert.ok(fields.options.some((option) => option.id === 'public_award_details'));
  assert.ok(fields.options.some((option) => option.id === 'damage'));
  assert.equal(requiredScoreFields.answerType, 'multi');
  assert.equal(requiredScoreFields.required, true);
  assert.deepEqual(requiredScoreFields.options.map((option) => option.id), ['result','player','map','mode','battleStart','credits','freeXp','damage','xp','kills']);
  assert.equal(optionalMetricGroups.answerType, 'multi');
  assert.equal(optionalMetricGroups.required, false);
  assert.ok(optionalMetricGroups.options.every((option) => option.status === 'optional_host_choice'));
  assert.ok(optionalMetricGroups.options.some((option) => option.id === 'own_private' && option.adminOnly === true));
  assert.equal(pages.options.some((option) => Object.hasOwn(option, 'default')), false);
  assert.equal(fields.options.some((option) => Object.hasOwn(option, 'default')), false);
  assert.equal(evaluateQuestionnaireAnswers(discoveryAnswers({
    wants_participant_viewer: { choiceId: 'yes' },
    participant_view_pages: [{ choiceId: 'event_overview' }, { choiceId: 'event_rules' }],
    participant_public_fields: [{ choiceId: 'player_display_name' }, { choiceId: 'damage' }],
  })).invalidAnswers.some((item) => item.reason === 'selection_unavailable_in_this_build'), true);
});

test('General Event Discovery is the only screen until every required discovery answer is valid', () => {
  assert.deepEqual(getQuestionnaireScreens({}).map((screen) => screen.id), ['general-discovery']);
  assert.deepEqual(getQuestionnaireScreens({ event_shape: { choiceId: 'one_night_pilot' } }).map((screen) => screen.id), ['general-discovery']);
});

test('discovery answers select the correct event path and only explicitly selected optional screens', () => {
  const answers = discoveryAnswers({
    uses_training_room: { choiceId: 'yes' },
    includes_race: { choiceId: 'yes' },
    wants_participant_viewer: { choiceId: 'yes' },
  });
  const screens = getQuestionnaireScreens(answers).map((screen) => screen.id);
  assert.equal(screens[0], 'general-discovery');
  assert.ok(screens.includes('match-structure'));
  assert.ok(screens.includes('training-room'));
  assert.ok(screens.includes('race'));
  assert.ok(screens.includes('viewer-hosting'));
  assert.equal(screens.includes('advancement'), false);
  assert.equal(screens.at(-1), 'final-review');
});

test('participant viewer setup offers signed and gated live gateway choices', () => {
  const base = discoveryAnswers({ wants_participant_viewer: { choiceId: 'yes' } });
  const viewer = getQuestionnaireScreens(base).map((screen) => screen.id);
  assert.ok(viewer.includes('viewer-hosting'));
  assert.equal(viewer.includes('viewer-signed-updates'), false);
  assert.equal(viewer.includes('viewer-live-connection'), false, 'the gateway route screen appears only after its method is selected');

  const signed = { ...base, participant_viewer_sync_methods: [{ choiceId: 'signed_update' }] };
  const signedScreens = getQuestionnaireScreens(signed).map((screen) => screen.id);
  assert.ok(signedScreens.includes('viewer-signed-updates'));
  assert.equal(signedScreens.includes('viewer-live-connection'), false);

  const direct = { ...base, participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }], participant_connection_mode: { choiceId: 'direct_port_forward' } };
  const directScreens = getQuestionnaireScreens(direct).map((screen) => screen.id);
  assert.ok(directScreens.includes('viewer-live-connection'));
  assert.ok(directScreens.includes('viewer-direct-connection'));
  assert.equal(directScreens.includes('viewer-tunnel-connection'), false);

  const tunnel = { ...base, participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }, { choiceId: 'signed_update' }], participant_connection_mode: { choiceId: 'managed_tunnel' } };
  const combinedScreens = getQuestionnaireScreens(tunnel).map((screen) => screen.id);
  assert.ok(combinedScreens.includes('viewer-signed-updates'));
  assert.ok(combinedScreens.includes('viewer-live-connection'));
  assert.ok(combinedScreens.includes('viewer-tunnel-connection'));
  assert.equal(combinedScreens.includes('viewer-direct-connection'), false);

  const methodQuestion = QUESTIONNAIRE_CATALOG.screens.find((screen) => screen.id === 'viewer-hosting')
    .questions.find((question) => question.id === 'participant_viewer_sync_methods');
  assert.equal(methodQuestion.answerType, 'multi');
  assert.deepEqual(methodQuestion.options.map((option) => option.id), ['live_gateway', 'signed_update']);
  assert.equal(methodQuestion.options.some((option) => Object.hasOwn(option, 'default')), false);
  assert.equal(QUESTIONNAIRE_CATALOG.screens.flatMap((screen) => screen.questions).filter((question) => question.id === 'participant_connection_mode').length, 1);
});

test('live viewer route setup is grouped after its route introduction', () => {
  const base = discoveryAnswers({ wants_participant_viewer: { choiceId: 'yes' } });
  const directScreens = getQuestionnaireScreens({
    ...base,
    participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }, { choiceId: 'signed_update' }],
    participant_connection_mode: { choiceId: 'direct_port_forward' },
  });
  const groups = groupQuestionnaireScreens(directScreens);
  const communicationIndex = groups.findIndex((item) => item.id === 'communication-content');
  assert.notEqual(communicationIndex, -1);
  const communication = groups[communicationIndex];
  const routeScreenIds = communication.screens.map((screen) => screen.id);
  assert.ok(routeScreenIds.indexOf('viewer-live-connection') < routeScreenIds.indexOf('viewer-direct-connection'));
  assert.ok(communication.screens.some((screen) => screen.id === 'viewer-direct-connection'));
  assert.equal(groups.some((item) => item.screens?.some((screen) => screen.id === 'viewer-tunnel-connection')), false);
  const flattened = groups.flatMap((item) => item.screens || []).map((screen) => screen.id);
  assert.deepEqual([...flattened].sort(), directScreens.map((screen) => screen.id).sort());
  assert.equal(new Set(flattened).size, flattened.length);
  assert.equal(communication.type, 'content');
  assert.ok(groups.find((item) => item.id === 'communication-intro')?.intro);
});

test('managed-tunnel and direct-forwarding route switching prunes inactive questions', () => {
  const base = discoveryAnswers({ wants_participant_viewer: { choiceId: 'yes' } });
  const tunnelAnswers = {
    ...base,
    participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }, { choiceId: 'signed_update' }],
    participant_connection_mode: { choiceId: 'managed_tunnel' },
  };
  const directAnswers = {
    ...tunnelAnswers,
    participant_connection_mode: { choiceId: 'direct_port_forward' },
    direct_forwarding_method: { choiceId: 'manual_router_forward' },
  };
  const tunnelScreens = getQuestionnaireScreens(tunnelAnswers);
  const directScreens = getQuestionnaireScreens(directAnswers);
  const directIds = new Set(directScreens.flatMap((screen) => screen.questions.map((question) => question.id)));
  const inactiveTunnelIds = tunnelScreens.flatMap((screen) => screen.questions.map((question) => question.id))
    .filter((id) => !directIds.has(id));
  assert.ok(inactiveTunnelIds.length > 0, 'the chosen routes must expose distinct conditional questions');

  const staleAnswers = Object.fromEntries(inactiveTunnelIds.map((id) => [id, { choiceId: 'stale-tunnel-answer' }]));
  const draft = { ...directAnswers, ...staleAnswers };
  const pruned = pruneQuestionnaireAnswers(draft, directScreens);

  for (const id of inactiveTunnelIds) assert.equal(Object.hasOwn(pruned, id), false, `${id} is not active on the direct route`);
  assert.deepEqual(pruned.participant_connection_mode, { choiceId: 'direct_port_forward' });
  assert.deepEqual(pruned.direct_forwarding_method, { choiceId: 'manual_router_forward' });
  assert.deepEqual(draft, { ...directAnswers, ...staleAnswers }, 'pruning must not mutate the saved source object');
});

test('inactive viewer-route answers are rejected and remain isolated', () => {
  const answers = discoveryAnswers({ wants_participant_viewer: { choiceId: 'yes' } });
  Object.assign(answers, {
    participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }],
    participant_connection_mode: { choiceId: 'managed_tunnel' },
    managed_tunnel_provider: { choiceId: 'tailscale_funnel' },
    direct_forwarding_method: { choiceId: 'manual_router_forward' },
  });
  const result = evaluateQuestionnaireAnswers(answers);
  assert.ok(result.invalidAnswers.some((item) => item.questionId === 'direct_forwarding_method' && item.reason === 'not_applicable'));
  assert.equal(result.screenIds.includes('viewer-direct-connection'), false);
  assert.equal(result.screenIds.includes('viewer-direct-port-forward-steps'), false);
  assert.equal(result.screenIds.includes('viewer-tunnel-connection'), true);
});

test('unsupported router automation remains unavailable while manual route guidance is supported', () => {
  const direct = discoveryAnswers({
    wants_participant_viewer: { choiceId: 'yes' },
    participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }],
    participant_connection_mode: { choiceId: 'direct_port_forward' },
    direct_forwarding_method: { choiceId: 'supported_router_assist' },
  });
  const evaluation = evaluateQuestionnaireAnswers(direct, QUESTIONNAIRE_CATALOG);
  assert.ok(evaluation.invalidAnswers.some((item) => item.questionId === 'direct_forwarding_method' && item.reason === 'selection_unavailable_in_this_build'));
  const question = QUESTIONNAIRE_CATALOG.screens.find((screen) => screen.id === 'viewer-direct-connection')
    .questions.find((item) => item.id === 'direct_forwarding_method');
  assert.equal(question.options.find((item) => item.id === 'supported_router_assist').availability, 'unavailable');
  assert.equal(question.options.find((item) => item.id === 'existing_public_ipv6').availability, 'unavailable');
});

test('side-prize choices add a grouped conditional setup screen only when enabled', () => {
  const base = discoveryAnswers({ side_prizes_enabled: { choiceId: 'no' } });
  const without = getQuestionnaireScreens(base).map((screen) => screen.id);
  assert.equal(without.includes('scoring-side-prizes'), false);
  const withPrizes = getQuestionnaireScreens({ ...base, side_prizes_enabled: { choiceId: 'yes' } }).map((screen) => screen.id);
  assert.equal(withPrizes.includes('scoring-side-prizes'), true);
  assert.ok(withPrizes.indexOf('scoring-side-prizes') > withPrizes.indexOf('scoring-prizes'));
});

test.skip('multi-week season questionnaire is outside the active Pilot scope', () => {
  const answers = discoveryAnswers({ event_shape: { choiceId: 'multi_week_season' }, phase_profile: { choiceId: 'regular_postseason_final' } });
  const screens = getQuestionnaireScreens(answers).map((screen) => screen.id);
  assert.ok(screens.includes('season-structure'));
  assert.ok(screens.includes('advancement'));
  const question = QUESTIONNAIRE_CATALOG.screens.find((screen) => screen.id === 'advancement')
    .questions.find((item) => item.id === 'advancement_policy');
  assert.equal(question.options.length, 4);
  assert.equal(question.options.find((option) => option.id === 'score_derived_v322').status, 'governing_source_rule_requires_host_confirmation');
  assert.equal(question.options.find((option) => option.id === 'match_result_v317').status, 'historical_conflict_unapproved_event_exception_requires_review');
  assert.equal(question.options.find((option) => option.id === 'damage_summary').status, 'conflicting_secondary_summary_not_governing');
  assert.equal(question.options.some((option) => Object.hasOwn(option, 'default')), false);
});

test('incomplete discovery remains incomplete and never enables event readiness', () => {
  const result = evaluateQuestionnaireAnswers({ event_shape: { choiceId: 'one_night_pilot' } });
  assert.equal(result.status, 'incomplete');
  assert.ok(result.missingQuestionIds.includes('schedule_pattern'));
  assert.equal(result.eventReady, false);
  assert.equal(result.hostApprovalRequired, true);
});

test('Pilot custom ban choice requires details and remains flagged for host review', () => {
  const answers = discoveryAnswers();
  answers.ban_categories = [{ choiceId: 'host_defined' }];
  const result = evaluateQuestionnaireAnswers(answers);
  assert.ok(result.invalidAnswers.some((item) => item.questionId === 'ban_categories' && item.reason === 'choice_detail_required'));
  assert.equal(result.eventReady, false);
});

test('answers for a conditional screen that the host declined are rejected as inapplicable', () => {
  const answers = discoveryAnswers({ room_configuration: 'This should not be accepted.' });
  const result = evaluateQuestionnaireAnswers(answers);
  assert.ok(result.invalidAnswers.some((item) => item.questionId === 'room_configuration' && item.reason === 'not_applicable'));
});

test('unknown questions and invalid or duplicate multi-select values are reported rather than ignored', () => {
  const answers = discoveryAnswers({
    unknown_rule: 'ignored?',
    event_shape: { choiceId: 'one_night_pilot' },
    schedule_pattern: { choiceId: 'invalid' },
  });
  const result = evaluateQuestionnaireAnswers(answers);
  assert.ok(result.invalidAnswers.some((item) => item.questionId === 'unknown_rule' && item.reason === 'unknown_question'));
  assert.ok(result.invalidAnswers.some((item) => item.questionId === 'schedule_pattern' && item.reason === 'unknown_choice'));
  assert.equal(result.eventReady, false);
});

test('multi-select values reject duplicate choices instead of double-counting them', () => {
  const answers = discoveryAnswers({
    ban_categories: [{ choiceId: 'unobtainable' }, { choiceId: 'unobtainable' }],
  });
  const result = evaluateQuestionnaireAnswers(answers);
  assert.ok(result.invalidAnswers.some((item) => item.questionId === 'ban_categories' && item.reason === 'duplicate_choice'));
});

test('team format is one explicit choice and the host can state a complete no-additional-bans policy', () => {
  const teamFormat = QUESTIONNAIRE_CATALOG.screens.find((screen) => screen.id === 'teams-bots')
    .questions.find((item) => item.id === 'team_format');
  assert.equal(teamFormat.answerType, 'choice');
  const banCategories = QUESTIONNAIRE_CATALOG.screens.find((screen) => screen.id === 'ships-mods')
    .questions.find((item) => item.id === 'ban_categories');
  assert.equal(banCategories.answerType, 'multi');
  assert.ok(banCategories.options.some((option) => option.id === 'no_additional_bans' && option.requiresDetail));
});

test.skip('historical regular-season advancement option is outside the active Pilot scope', () => {
  const answers = discoveryAnswers({
    event_shape: { choiceId: 'multi_week_season' },
    phase_profile: { choiceId: 'regular_postseason_final' },
    advancement_policy: { choiceId: 'score_derived_v322' },
  });
  const result = evaluateQuestionnaireAnswers(answers);
  assert.equal(result.invalidAnswers.some((item) => item.questionId === 'advancement_policy'), false);
  assert.equal(result.reviewFlags.some((flag) => flag.questionId === 'advancement_policy'), false);
  assert.equal(result.eventReady, false, 'questionnaire completion still requires host review');
});

test.skip('historical regular-season advancement exception is outside the active Pilot scope', () => {
  const answers = discoveryAnswers({
    event_shape: { choiceId: 'multi_week_season' },
    phase_profile: { choiceId: 'regular_postseason_final' },
    advancement_policy: { choiceId: 'match_result_v317' },
  });
  const result = evaluateQuestionnaireAnswers(answers);
  assert.ok(result.reviewFlags.some((flag) => flag.questionId === 'advancement_policy' && flag.status === 'historical_conflict_unapproved_event_exception_requires_review'));
  assert.equal(result.eventReady, false);
  assert.equal(result.status, 'incomplete');
});

test('final review requires affirmative host acknowledgement', () => {
  const answers = discoveryAnswers({ event_shape: { choiceId: 'one_night_pilot' } });
  answers.rule_summary_reviewed = false;
  const result = evaluateQuestionnaireAnswers(answers);
  assert.ok(result.invalidAnswers.some((item) => item.questionId === 'rule_summary_reviewed' && item.reason === 'confirmation_required'));
  assert.equal(result.eventReady, false);
});


