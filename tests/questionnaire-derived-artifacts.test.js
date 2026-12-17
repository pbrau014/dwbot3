import test from 'node:test';
import assert from 'node:assert/strict';
import { QUESTIONNAIRE_CATALOG, getQuestionnaireScreens, evaluateQuestionnaireAnswers } from '../src/setup/tournament-questionnaire.js';
import { TOURNAMENT_RULE_CATALOG } from '../src/setup/tournament-rule-catalog.js';
import { getDefaultMetricPolicyAnswers, METRIC_CATALOG_VERSION } from '../src/scoring/metric-catalog.js';

async function getBuilder() {
  const module = await import('../src/domain/questionnaire-derived-artifacts.js').catch(() => null);
  assert.ok(module?.buildQuestionnaireDerivedArtifacts, 'questionnaire-derived artifact builder must exist');
  return module.buildQuestionnaireDerivedArtifacts;
}

function completedPilotAnswers({ viewer = true, publicAwards = false, syncMethods = ['signed_update'], connectionMode = 'direct_port_forward' } = {}) {
  const answers = {
    event_shape: { choiceId: 'one_night_pilot' },
    schedule_pattern: { choiceId: 'single_date' },
    phase_profile: { choiceId: 'pilot_only' },
    timezone: 'America/New_York',
    expected_scale: '12 players across two teams',
    uses_training_room: { choiceId: 'no' },
    includes_race: { choiceId: 'no' },
    streaming_enabled: { choiceId: 'no' },
    side_prizes_enabled: { choiceId: 'no' },
    wants_participant_viewer: { choiceId: viewer ? 'yes' : 'no' },
    required_score_fields: [{ choiceId: 'damage' }, { choiceId: 'kills' }],
    optional_battleresults_groups: [{ choiceId: 'player_public' }, { choiceId: 'ribbon' }],
  };
  if (viewer) {
    answers.participant_viewer_sync_methods = syncMethods.map((choiceId) => ({ choiceId }));
    if (syncMethods.includes('live_gateway')) answers.participant_connection_mode = { choiceId: connectionMode };
    answers.participant_view_pages = [
      { choiceId: 'event_overview' }, { choiceId: 'event_schedule' },
      { choiceId: 'standings' }, { choiceId: 'battle_scores' },
      ...(publicAwards ? [{ choiceId: 'awards' }] : []),
    ];
    answers.participant_public_fields = [
      { choiceId: 'player_display_name' }, { choiceId: 'team_label' },
      { choiceId: 'overall_standing' }, { choiceId: 'published_battle_score' },
      ...(publicAwards ? [{ choiceId: 'public_award_details' }] : []),
    ];
  }
  for (let pass = 0; pass < 4; pass++) {
    let added = false;
    for (const screen of getQuestionnaireScreens(answers)) {
      for (const question of screen.questions) {
        if (answers[question.id] !== undefined) continue;
        if (question.answerType === 'choice') {
          const option = question.options.find((item) => !item.requiresDetail) || question.options[0];
          answers[question.id] = { choiceId: option.id, ...(option.requiresDetail ? { detail: 'Synthetic host-defined value' } : {}) };
        } else if (question.answerType === 'multi') {
          const option = question.options.find((item) => !item.requiresDetail) || question.options[0];
          answers[question.id] = [{ choiceId: option.id, ...(option.requiresDetail ? { detail: 'Synthetic host-defined value' } : {}) }];
        } else if (question.answerType === 'metricPolicy') answers[question.id] = { schemaVersion: 1, catalogVersion: METRIC_CATALOG_VERSION,
          scope: 'tournament_wide', defaultPrimaryMetric: 'damage', defaults: { ...getDefaultMetricPolicyAnswers() }, occurrences: [] };
        else if (question.answerType === 'boolean') answers[question.id] = true;
        else if (question.answerType === 'text') answers[question.id] = 'Synthetic answer for ' + question.id;
        added = true;
      }
    }
    if (!added) break;
  }
  answers.rule_summary_reviewed = true;
  return answers;
}

const generalRuleSet = TOURNAMENT_RULE_CATALOG.generalRuleSet;

test('held side prizes cannot generate active pilot artifacts', async () => {
  const build = await getBuilder();
  const answers = completedPilotAnswers();
  answers.side_prizes_enabled = { choiceId: 'yes' };
  const validation = evaluateQuestionnaireAnswers(answers);
  assert.ok(validation.invalidAnswers.some(item => item.questionId === 'side_prizes_enabled' && item.reason === 'selection_unavailable_in_this_build'));
  assert.throws(() => build({ answers, catalog: QUESTIONNAIRE_CATALOG, eventConfigVersion: 'held-prizes', generatedAt: '2026-11-13T12:00:00.000Z', generalRuleSet }), { code: 'questionnaire_incomplete' });
});

test('the xp core field is presented as Base XP, distinct from supplemental Ship XP', () => {
  const option = QUESTIONNAIRE_CATALOG.screens.flatMap((screen) => screen.questions)
    .find((question) => question.id === 'required_score_fields').options.find((item) => item.id === 'xp');
  assert.match(option.label, /^Base XP/i);
  assert.match(option.label, /distinct from Ship XP/i);
});

test('completed questionnaire creates a reviewable rule draft without enabling an event', async () => {
  const build = await getBuilder();
  const answers = completedPilotAnswers();
  assert.equal(evaluateQuestionnaireAnswers(answers).status, 'complete_for_host_review');
  const result = build({
    answers,
    catalog: QUESTIONNAIRE_CATALOG,
    eventConfigVersion: 'event-config-1',
    generatedAt: '2026-11-08T12:00:00.000Z',
    generalRuleSet,
  });
  assert.equal(result.rulePackage.status, 'draft');
  assert.deepEqual(result.rulePackage.scoreFieldPolicy.requiredCoreFields, ['damage', 'kills']);
  assert.deepEqual(result.rulePackage.scoreFieldPolicy.optionalMetricGroups, ['player_public', 'ribbon']);
  assert.deepEqual(result.rulePackage.manualMetricPolicy, {
    schemaVersion: 1,
    items: [{ id: 'ship_xp', status: 'optional' }],
  });
  assert.equal(result.rulePackage.metricCollectionPolicy.defaultPrimaryMetric, 'damage');
  assert.equal(result.rulePackage.metricCollectionPolicy.defaults.damage, 'required');
  assert.equal(result.rulePackage.metricCollectionPolicy.defaults.spotting_damage, 'optional');
  assert.equal(result.rulePackage.scoreFieldPolicy.additionalMetricsCanBeRequired, false);
  assert.deepEqual(result.participantViewManifest.publicOptionalMetricGroups, []);
  assert.equal(result.rulePackage.hostReviewRequired, true);
  assert.equal(result.rulePackage.eventReady, false);
  assert.equal(result.rulePackage.generalRuleSet.documentId, generalRuleSet.documentId);
  assert.equal(result.rulePackage.generalRuleSet.version, 'v3.22');
  assert.equal(result.rulePackage.sourceRuleCatalogVersion, '2026-11-08.3');
  assert.deepEqual(result.rulePackage.evidenceRetentionPolicy, {
    appealWindow: { choiceId: 'one_hour_after_last_game', label: 'Recommended default: until one hour after the last scheduled game actually ends', detail: null },
    replay: { choiceId: '48_hours_minimum', label: 'At least 48 hours after the battle; extend through any unresolved appeal or dispute', detail: null },
    participantPythonLog: null,
    participantLogScoreRetention: { choiceId: '48_hours_after_resolution', label: 'Score value: 48 hours after the final appeal window and all disputes have closed', detail: null },
    status: 'host_selected_draft_policy_not_enforced', automaticDeletionEnabled: false,
    enforcementMode: 'administrator_confirmed_after_archival',
    screenshotRetention: 'same_as_score_evidence',
    deletionHold: 'retain while an appeal, dispute, review, or required scoring operation remains open',
  });
  assert.equal(result.rulePackage.administratorEdition.evidenceRetentionPolicy.automaticDeletionEnabled, false);
  assert.equal(result.rulePackage.participantEdition.title, 'Pilot — Participant Tournament Rules');
  assert.equal(result.rulePackage.administratorEdition.title, 'Pilot — Administrator Tournament Rules and Operations');
});

test('independent replay and python.log statuses do not block a host rule draft', async () => {
  const build = await getBuilder();
  const answers = completedPilotAnswers();
  answers.evidence_requirement_replay = { choiceId: 'optional' };
  answers.evidence_requirement_python_log = { choiceId: 'required' };
  const result = build({ answers, catalog: QUESTIONNAIRE_CATALOG, eventConfigVersion: 'independent-evidence-config',
    generatedAt: '2026-11-13T12:00:00.000Z', generalRuleSet });
  assert.equal(result.rulePackage.evidenceCollectionPolicy.items.find((item) => item.id === 'replay').status, 'optional');
  assert.equal(result.rulePackage.evidenceCollectionPolicy.items.find((item) => item.id === 'python_log').status, 'required');
  assert.equal(result.rulePackage.blockers.some((item) => item.code === 'paired_replay_log_policy_unsupported'), false);
});

test('host Ship XP policy is carried into the generated event configuration', async () => {
  const build = await getBuilder();
  const answers = completedPilotAnswers();
  answers.metric_collection_policy.defaults.ship_xp = 'required';
  const result = build({ answers, catalog: QUESTIONNAIRE_CATALOG, eventConfigVersion: 'event-config-ship-xp-required',
    generatedAt: '2026-11-12T12:00:00.000Z', generalRuleSet });
  assert.deepEqual(result.rulePackage.manualMetricPolicy.items, [{ id: 'ship_xp', status: 'required' }]);
  assert.deepEqual(result.rulePackage.administratorEdition.manualMetricPolicy, result.rulePackage.manualMetricPolicy);
});

test('custom evidence retention stays a blocker until converted to a validated duration', async () => {
  const build = await getBuilder();
  const answers = completedPilotAnswers();
  answers.evidence_appeal_window = { choiceId: 'custom', detail: 'Synthetic custom appeal period' };
  answers.replay_retention_period = { choiceId: 'custom', detail: 'Synthetic custom replay period' };
  answers.participant_python_log_retention = { choiceId: 'custom', detail: 'Synthetic custom log period' };
  const result = build({ answers, catalog: QUESTIONNAIRE_CATALOG, eventConfigVersion: 'event-config-custom-retention',
    generatedAt: '2026-11-11T12:00:00.000Z', generalRuleSet });
  const blockers = result.rulePackage.blockers.filter((item) => item.code === 'custom_evidence_retention_requires_validated_rule');
  assert.deepEqual(blockers.map((item) => item.questionId).sort(), [
    'evidence_appeal_window', 'participant_python_log_retention', 'replay_retention_period',
  ]);
  assert.equal(result.rulePackage.eventReady, false);
  assert.equal(result.rulePackage.evidenceRetentionPolicy.automaticDeletionEnabled, false);
});

test('participant manifest uses only the selected pages and questionnaire public-field allowlist', async () => {
  const build = await getBuilder();
  const answers = completedPilotAnswers({ publicAwards: true });
  const result = build({
    answers, catalog: QUESTIONNAIRE_CATALOG, eventConfigVersion: 'event-config-1',
    generatedAt: '2026-11-08T12:00:00.000Z', generalRuleSet,
  });
  assert.equal(result.participantViewManifest.enabled, true);
  assert.deepEqual(result.participantViewManifest.pageIds, [
    'event_overview', 'event_schedule', 'standings', 'battle_scores', 'awards',
  ]);
  assert.deepEqual(result.participantViewManifest.publicFieldIds, [
    'player_display_name', 'team_label', 'overall_standing', 'published_battle_score', 'public_award_details',
  ]);
  assert.equal(result.participantViewManifest.eventConfigVersion, 'event-config-1');
  assert.deepEqual(result.participantViewManifest.deliveryMethods, ['signed_update']);
  assert.deepEqual(result.participantViewManifest.signedUpdateFormats, ['signed_file']);
  assert.equal(result.participantViewManifest.deliveryActivation, 'not_activated_by_questionnaire');
  assert.equal(result.participantViewManifest.dataSource, 'signed_public_snapshots');
  assert.match(result.participantViewManifest.helpText, /General Tournament Rule Set/);
  assert.match(result.participantViewManifest.helpText, /Tournament Administrator through Discord/);
});

test('live and combined participant routes remain accurately represented as draft artifacts', async () => {
  const build = await getBuilder();
  for (const syncMethods of [['live_gateway'], ['signed_update', 'live_gateway']]) {
    const answers = completedPilotAnswers({ syncMethods, connectionMode: 'managed_tunnel' });
    assert.deepEqual(evaluateQuestionnaireAnswers(answers).invalidAnswers, []);
    const result = build({ answers, catalog: QUESTIONNAIRE_CATALOG, eventConfigVersion: 'gateway-route', generatedAt: '2026-11-13T12:00:00.000Z', generalRuleSet });
    assert.deepEqual(result.participantViewManifest.deliveryMethods, syncMethods);
    assert.equal(result.participantViewManifest.liveConnectionMode, 'managed_tunnel');
    assert.equal(result.participantViewManifest.deliveryActivation, 'not_activated_by_questionnaire');
    assert.equal(result.participantViewManifest.dataSource,
      syncMethods.includes('signed_update') ? 'owner_local_read_only_gateway_with_signed_fallback' : 'owner_local_read_only_gateway');
  }
});

test('participant rules omit administrator setup answers while admin rules retain source detail', async () => {
  const build = await getBuilder();
  const result = build({
    answers: completedPilotAnswers(), catalog: QUESTIONNAIRE_CATALOG, eventConfigVersion: 'event-config-1',
    generatedAt: '2026-11-08T12:00:00.000Z', generalRuleSet,
  });
  const publicIds = result.rulePackage.participantEdition.sections.map((section) => section.questionId);
  const adminIds = result.rulePackage.administratorEdition.sections.map((section) => section.questionId);
  assert.ok(publicIds.includes('map_mode_time_by_game'));
  assert.ok(publicIds.includes('evidence_appeal_window'));
  assert.ok(publicIds.includes('replay_retention_period'));
  assert.ok(publicIds.includes('participant_python_log_retention'));
  assert.equal(publicIds.includes('advancement_policy'), false, 'single-night Pilot path does not collect bracket advancement');

  assert.equal(publicIds.includes('discord_channel_role_plan'), false);
  assert.ok(publicIds.includes('event_shape'));
  assert.ok(publicIds.includes('timezone'));
  assert.ok(adminIds.includes('discord_channel_role_plan'));
  assert.ok(result.rulePackage.administratorEdition.sections.every((section) => section.sourceRefs.length > 0));
  assert.equal(adminIds.includes('advancement_policy'), false, 'single-night Pilot path does not collect bracket advancement');
  const mapRule = result.rulePackage.participantEdition.sections.find((section) => section.questionId === 'map_pool');
  assert.ok(mapRule.sources.some((source) => source.name === 'yolo_rules_xmpl.docx'));
  assert.equal(mapRule.statementType, 'host_selected_configuration');
  assert.ok(mapRule.ruleStatement.startsWith('Maps and rotation:'));
  assert.equal(result.rulePackage.participantEdition.relationshipToGeneralRuleSet.includes('does not replace'), true);
  assert.match(result.rulePackage.participantEdition.guidance, /General Tournament Rule Set/);
  assert.match(result.rulePackage.participantEdition.guidance, /contact the Tournament Administrator through Discord/);
});

test('source conflicts remain explicit blockers in the generated rule draft', async () => {
  const build = await getBuilder();
  const answers = completedPilotAnswers();
  answers.series_format = { choiceId: 'best_of_one' };
  const result = build({
    answers, catalog: QUESTIONNAIRE_CATALOG, eventConfigVersion: 'season-config-1',
    generatedAt: '2026-11-08T12:00:00.000Z', generalRuleSet,
  });
  assert.equal(result.rulePackage.eventReady, false);
  assert.ok(result.rulePackage.blockers.some((blocker) => blocker.questionId === 'series_format'));
  assert.ok(result.rulePackage.administratorEdition.reviewFlags.some((flag) => flag.questionId === 'series_format'));
});

test('the designated General Tournament Rule Set is linked by default and Discord publication remains available when local reader is declined', async () => {
  const build = await getBuilder();
  const result = build({
    answers: completedPilotAnswers({ viewer: false }), catalog: QUESTIONNAIRE_CATALOG,
    eventConfigVersion: 'pilot-config-2', generatedAt: '2026-11-08T12:00:00.000Z',
  });
  assert.equal(result.participantViewManifest.enabled, true, 'the manifest governs the sanitized Discord projection even without a local reader');
  assert.equal(result.participantViewManifest.participantReaderEnabled, false);
  assert.deepEqual(result.participantViewManifest.pageIds, ['event_overview']);
  assert.deepEqual(result.participantViewManifest.publicFieldIds, ['event_name']);
  assert.deepEqual(result.participantViewManifest.discordPublication, {
    enabled: true, destination: 'discord_tournament_information', updateMode: 'bot_managed_in_place', centralHub: true,
  });
  assert.deepEqual(result.participantViewManifest.deliveryMethods, []);
  assert.equal(result.rulePackage.generalRuleSet.status, 'user_designated_current_tournament_rule_source');
  assert.ok(result.rulePackage.generalRuleSet.clauseIds.includes('D21'));
  assert.equal(result.rulePackage.blockers.some((blocker) => blocker.code === 'general_rule_set_unresolved'), false);
  assert.equal(result.rulePackage.eventReady, false);
});
test('secondary or historical rule sources cannot replace the designated v3.22 General Tournament Rule Set', async () => {
  const build = await getBuilder();
  assert.throws(() => build({
    answers: completedPilotAnswers(), catalog: QUESTIONNAIRE_CATALOG, eventConfigVersion: 'event-config-legacy',
    generatedAt: '2026-11-08T12:00:00.000Z',
    generalRuleSet: { documentId: 'legacy-rules', version: 'v3.17', title: 'Legacy Rules', sourceRefs: ['v317-package'] },
  }), /cannot be replaced/);
});

test('generated rules preserve formula-required core inputs', async () => {
  const build = await getBuilder();
  const result = build({
    answers: completedPilotAnswers(),
    catalog: QUESTIONNAIRE_CATALOG,
    eventConfigVersion: 'event-config-formula-required',
    generatedAt: '2026-11-09T12:00:00.000Z',
    generalRuleSet,
    formulaRequiredFields: ['result'],
  });
  assert.deepEqual(result.rulePackage.scoreFieldPolicy.hostSelectedRequiredCoreFields, ['damage', 'kills']);
  assert.deepEqual(result.rulePackage.scoreFieldPolicy.formulaRequiredCoreFields, ['result']);
  assert.deepEqual(result.rulePackage.scoreFieldPolicy.requiredCoreFields, ['result', 'damage', 'kills']);
  assert.deepEqual(result.participantViewManifest.requiredScoreFieldIds, ['result', 'damage', 'kills']);
});


test('host metric choices reach every generated edition and participant manifest without enabling the event', async () => {
  const build = await getBuilder();
  const answers = completedPilotAnswers();
  Object.assign(answers.metric_collection_policy, {
    scope: 'per_occurrence_override',
    occurrences: [{ occurrenceId: '2026-11-10', primaryMetric: 'kills', overrides: { damage: 'not_collected', kills: 'required' } }],
  });
  const result = build({ answers, catalog: QUESTIONNAIRE_CATALOG, eventConfigVersion: 'metric-policy-integration',
    generatedAt: '2026-11-12T12:00:00.000Z', generalRuleSet });
  const policy = result.rulePackage.metricCollectionPolicy;
  assert.equal(policy.scope, 'per_occurrence_override');
  assert.equal(policy.occurrences[0].effective.damage, 'not_collected');
  assert.equal(policy.occurrences[0].effective.kills, 'required');
  for (const consumer of [result.rulePackage.participantEdition, result.rulePackage.administratorEdition, result.participantViewManifest]) {
    assert.deepEqual(consumer.metricCollectionPolicy, policy);
  }
  assert.ok(Object.isFrozen(policy.occurrences[0].effective));
  assert.equal(result.rulePackage.status, 'draft');
  assert.equal(result.rulePackage.eventReady, false);
});

test('questionnaire refuses stale metric catalog versions before deriving rules', async () => {
  const build = await getBuilder();
  const answers = completedPilotAnswers();
  answers.metric_collection_policy.catalogVersion = 'unknown-catalog';
  const evaluation = evaluateQuestionnaireAnswers(answers);
  assert.ok(evaluation.invalidAnswers.some((item) => item.questionId === 'metric_collection_policy'));
  assert.throws(() => build({ answers, catalog: QUESTIONNAIRE_CATALOG, eventConfigVersion: 'stale-policy',
    generatedAt: '2026-11-12T12:00:00.000Z', generalRuleSet }), { code: 'questionnaire_incomplete' });
});
