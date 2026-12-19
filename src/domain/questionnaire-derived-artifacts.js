import { compileWorkbookProfile } from '../setup/workbook-scoring-profile.js';
import { QUESTIONNAIRE_CATALOG, evaluateQuestionnaireAnswers, getQuestionnaireScreens } from '../setup/tournament-questionnaire.js';
import { SCORING_GOVERNANCE_NOTICE } from '../scoring/governance.js';
import { TOURNAMENT_RULE_CATALOG, getRuleClauseReference } from '../setup/tournament-rule-catalog.js';
import { createScoreFieldPolicy, OPTIONAL_MANUAL_SCREENSHOT_METRICS } from './score-field-policy.js';
import { createMetricCollectionPolicy } from '../scoring/metric-catalog.js';
import { compileTournamentPolicy } from './tournament-policy.js';
import { activeParticipantUpdateMethods, hasHeldParticipantRouteAnswers } from './participant-update-route-policy.js';

const PAGE_QUESTION_ID = 'participant_view_pages';
const FIELD_QUESTION_ID = 'participant_public_fields';
const REQUIRED_SCORE_FIELDS_QUESTION_ID = 'required_score_fields';
const OPTIONAL_METRIC_GROUPS_QUESTION_ID = 'optional_battleresults_groups';
const OPTIONAL_MANUAL_SCREENSHOT_METRICS_QUESTION_ID = 'optional_manual_screenshot_metrics';
const METRIC_POLICY_QUESTION_ID = 'metric_collection_policy';
const PUBLIC_RULE_QUESTION_IDS = new Set([
  'event_shape', 'schedule_pattern', 'phase_profile', 'timezone', 'advancement_policy', 'seeding_and_ties',
  'event_dates', 'session_timing', 'phase_dates_and_order', 'regular_season_weeks',
  'postseason_qualification', 'rounds_and_games', 'series_format', 'placement_games',
  'advancement_policy', 'seeding_and_ties', 'map_selection_method', 'map_pool',
  'map_mode_time_by_game', 'team_format', 'bot_and_roster_rules', 'ship_eligibility',
  'ban_categories', 'allowed_mods', 'eligibility_capacity', 'registration_method',
  'captain_team_identity', 'lineup_visibility', 'scoring_profile', 'prize_policy', 'prize_pool_schedule',
  'side_prizes_enabled', 'side_prize_scopes', 'side_prize_delivery_notes', REQUIRED_SCORE_FIELDS_QUESTION_ID, METRIC_POLICY_QUESTION_ID,
  'race_schedule_eligibility', 'race_rules', 'evidence_policy', 'evidence_appeal_window',
  'replay_retention_period', 'participant_python_log_retention', 'no_show_restart_faults', OPTIONAL_MANUAL_SCREENSHOT_METRICS_QUESTION_ID,
]);
const HELP_TEXT = "For general provisions, see the General Tournament Rule Set. For clarification or additional details about this event, contact the Tournament Administrator through Discord using the event's configured support channel.";

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function selectedOptionRecords(question, answer) {
  const ids = question.answerType === 'choice'
    ? [answer?.choiceId]
    : question.answerType === 'multi' && Array.isArray(answer)
      ? answer.map((item) => item?.choiceId)
      : [];
  return ids.map((id) => question.options.find((option) => option.id === id)).filter(Boolean);
}

function answerText(question, answer) {
  if (question.answerType === 'metricPolicy') {
    const groups = ['required', 'optional', 'not_collected'].map((status) => status + '=' + Object.entries(answer.defaults).filter(([, value]) => value === status).map(([id]) => id).join(','));
    return `scope=${answer.scope}; default primary=${answer.defaultPrimaryMetric}; ${groups.join('; ')}; occurrence overrides=${answer.occurrences?.length || 0}`;
  }
  if (question.answerType === 'text') return answer;
  if (question.answerType === 'number') return String(answer);
  if (question.answerType === 'boolean') return answer ? 'Yes' : 'No';
  const values = question.answerType === 'choice' ? [answer] : answer;
  return values.map((item) => {
    const option = question.options.find((candidate) => candidate.id === item.choiceId);
    return option.label + (item.detail ? ': ' + item.detail : '');
  }).join('; ');
}

function questionSection(question, answer, catalog, audience) {
  const options = selectedOptionRecords(question, answer);
  const refs = new Set(question.sourceRefs || []);
  for (const option of options) for (const sourceRef of option.sourceRefs || []) refs.add(sourceRef);
  const sourceRefs = [...refs].sort();
  const clauseIds = new Set(question.governingClauseRefs || []);
  for (const option of options) for (const id of option.governingClauseRefs || []) clauseIds.add(id);
  const governingClauses = [...clauseIds].map((id) => getRuleClauseReference(id, audience)).filter(Boolean);
  const governingClauseRefs = governingClauses.map((clause) => clause.id);
  const sourceRecords = sourceRefs.map((id) => {
    const source = catalog.sources.find((item) => item.id === id);
    return Object.freeze(source ? { id: source.id, name: source.name, status: source.status } : { id, name: id, status: 'unresolved' });
  });
  const selectedAnswer = answerText(question, answer);
  return Object.freeze({
    questionId: question.id,
    title: question.sourceTopic,
    prompt: question.prompt,
    text: question.sourceTopic + ': ' + selectedAnswer,
    ruleStatement: question.sourceTopic + ': ' + selectedAnswer,
    answer: selectedAnswer,
    statementType: 'host_selected_configuration',
    contentFormat: 'plain_text',
    sourceRefs: Object.freeze(sourceRefs),
    governingClauseRefs: Object.freeze(governingClauseRefs),
    governingClauses: Object.freeze(governingClauses),
    sources: Object.freeze(sourceRecords),
    sourceStatuses: Object.freeze(options.map((option) => option.status)),
  });
}

function getQuestionById(catalog, questionId) {
  for (const screen of catalog.screens) {
    const question = screen.questions.find((item) => item.id === questionId);
    if (question) return question;
  }
  throw new Error('Questionnaire catalog is missing required publication question: ' + questionId);
}

function selectedIds(question, answer) {
  return Array.isArray(answer) ? answer.map((item) => item.choiceId) : [];
}

function selectedPolicyChoice(catalog, answers, questionId) {
  const question = getQuestionById(catalog, questionId);
  const answer = answers[questionId];
  const option = question.options.find((item) => item.id === answer.choiceId);
  return Object.freeze({ choiceId: option.id, label: option.label, detail: answer.detail ?? null });
}

function safeGeneralRuleSet(value, catalog) {
  const current = TOURNAMENT_RULE_CATALOG.generalRuleSet;
  if (value === undefined || value === null) return Object.freeze({
    status: current.status, documentId: current.documentId, version: current.version, title: current.title,
    sourceRefs: Object.freeze([...current.sourceRefs]), clauseIds: Object.freeze([...current.clauseIds]),
  });
  if (!isPlainObject(value) || typeof value.documentId !== 'string' || !value.documentId.trim() ||
      typeof value.version !== 'string' || !value.version.trim() || typeof value.title !== 'string' || !value.title.trim() ||
      !Array.isArray(value.sourceRefs) || value.sourceRefs.length === 0) {
    throw new Error('General Tournament Rule Set reference is invalid.');
  }
  const sourceIds = new Set(catalog.sources.map((source) => source.id));
  if (value.sourceRefs.some((id) => typeof id !== 'string' || !sourceIds.has(id))) throw new Error('General Tournament Rule Set has an unknown source reference.');
  if (value.status === 'unresolved') return Object.freeze({
    status: 'unresolved', documentId: value.documentId, version: value.version, title: value.title,
    sourceRefs: Object.freeze([...new Set(value.sourceRefs)].sort()), clauseIds: Object.freeze([]),
  });
  if (value.documentId !== current.documentId || value.version !== current.version || value.title !== current.title ||
      current.sourceRefs.some((id) => !value.sourceRefs.includes(id))) {
    throw new Error('The designated General Tournament Rule Set cannot be replaced by a secondary or historical source.');
  }
  return Object.freeze({
    status: current.status, documentId: current.documentId, version: current.version, title: current.title,
    sourceRefs: Object.freeze([...current.sourceRefs]), clauseIds: Object.freeze([...current.clauseIds]),
  });
}

function eventLabel(answers) {
  const labels = {
    one_night_pilot: 'Pilot',
    single_event: 'Single Event',
    recurring_series: 'Recurring Tournament',
    multi_week_season: 'Season',
    custom_calendar: 'Tournament',
  };
  return labels[answers.event_shape.choiceId] || 'Tournament';
}

function checkedIsoTime(value) {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error('Artifact generation time must be normalized UTC.');
  }
  return value;
}

export function buildQuestionnaireDerivedArtifacts({
  answers,
  catalog = QUESTIONNAIRE_CATALOG,
  eventConfigVersion,
  generatedAt,
  generalRuleSet,
  sourceRuleCatalogVersion,
  formulaRequiredFields = [],
} = {}) {
  if (!isPlainObject(answers)) throw new Error('Completed questionnaire answers are required.');
  if (typeof eventConfigVersion !== 'string' || !/^[A-Za-z0-9._:-]{1,100}$/.test(eventConfigVersion)) throw new Error('Event configuration version is invalid.');
  const compiledAt = checkedIsoTime(generatedAt);
  const evaluation = evaluateQuestionnaireAnswers(answers, catalog);
  if (evaluation.status !== 'complete_for_host_review') {
    throw Object.assign(new Error('The questionnaire must be complete before event artifacts can be generated.'), {
      code: 'questionnaire_incomplete', evaluation,
    });
  }

  const screens = getQuestionnaireScreens(answers, catalog);
  const questions = screens.flatMap((screen) => screen.questions);
  const questionById = new Map(questions.map((question) => [question.id, question]));
  const general = safeGeneralRuleSet(generalRuleSet, catalog);
  const resolvedRuleCatalogVersion = sourceRuleCatalogVersion ?? TOURNAMENT_RULE_CATALOG.catalogVersion;
  if (resolvedRuleCatalogVersion !== TOURNAMENT_RULE_CATALOG.catalogVersion) throw new Error('A non-current tournament rule catalog cannot generate event rules.');
  const viewerEnabled = answers.wants_participant_viewer.choiceId === 'yes';
  const storedViewerSyncMethods = viewerEnabled
    ? selectedIds(getQuestionById(catalog, 'participant_viewer_sync_methods'), answers.participant_viewer_sync_methods)
    : [];
  const viewerSyncMethods = viewerEnabled ? activeParticipantUpdateMethods(answers) : [];
  const routeMigrationRequired = hasHeldParticipantRouteAnswers(answers);
  const signedUpdateFormats = viewerSyncMethods.includes('signed_update')
    ? selectedIds(getQuestionById(catalog, 'signed_update_formats'), answers.signed_update_formats)
    : [];
  const liveGatewaySelected = viewerSyncMethods.includes('live_gateway');
  const signedUpdateSelected = viewerSyncMethods.includes('signed_update');
  const participantConnectionMode = liveGatewaySelected ? answers.participant_connection_mode?.choiceId || null : null;
  const selectedPages = selectedIds(getQuestionById(catalog, PAGE_QUESTION_ID), answers[PAGE_QUESTION_ID]);
  const selectedFields = selectedIds(getQuestionById(catalog, FIELD_QUESTION_ID), answers[FIELD_QUESTION_ID]);
  // The event's sanitized Discord information projection is the shared public
  // source. Declining a participant-local browser reader disables only that
  // reader; it must not disable the Discord route selected in General Discovery.
  const publicProjectionEnabled = selectedPages.length > 0 && selectedFields.length > 0;
  const requiredScoreFields = selectedIds(getQuestionById(catalog, REQUIRED_SCORE_FIELDS_QUESTION_ID), answers[REQUIRED_SCORE_FIELDS_QUESTION_ID]);
  const metricPolicyAnswer = answers[METRIC_POLICY_QUESTION_ID];
  const metricCollectionPolicy = createMetricCollectionPolicy({ scope: metricPolicyAnswer.scope, defaults: metricPolicyAnswer.defaults,
    defaultPrimaryMetric: metricPolicyAnswer.defaultPrimaryMetric, occurrences: metricPolicyAnswer.occurrences || [] });
  const optionalMetricQuestion = getQuestionById(catalog, OPTIONAL_METRIC_GROUPS_QUESTION_ID);
  const optionalMetricGroups = selectedIds(optionalMetricQuestion, answers[OPTIONAL_METRIC_GROUPS_QUESTION_ID]);
  const optionalManualScreenshotMetricsQuestion = getQuestionById(catalog, OPTIONAL_MANUAL_SCREENSHOT_METRICS_QUESTION_ID);
  const selectedManualScreenshotMetrics = selectedIds(optionalManualScreenshotMetricsQuestion, answers[OPTIONAL_MANUAL_SCREENSHOT_METRICS_QUESTION_ID]);
  const optionalManualScreenshotMetrics = selectedManualScreenshotMetrics.filter((id) => OPTIONAL_MANUAL_SCREENSHOT_METRICS.includes(id));
  const prizePoolSchedule = selectedPolicyChoice(catalog, answers, 'prize_pool_schedule');
  const sidePrizesEnabled = answers.side_prizes_enabled.choiceId === 'yes';
  const sidePrizeScopes = sidePrizesEnabled
    ? Object.freeze((answers.side_prize_scopes || []).map((item) => Object.freeze({ scopeId: item.choiceId, detail: item.detail })))
    : Object.freeze([]);
  const prizeConfiguration = Object.freeze({
    schemaVersion: 2,
    equationPoolSchedule: prizePoolSchedule,
    actualAwards: answers.prize_policy,
    sidePrizesEnabled,
    sidePrizeScopes,
    sidePrizeDeliveryNotes: sidePrizesEnabled ? answers.side_prize_delivery_notes : null,
    amountBindingStatus: 'questionnaire_selection_only_exact_amounts_must_be_bound_to_scoring_nights_before_calculation',
  });
  const manualMetricPolicy = Object.freeze({ schemaVersion: 1, items: Object.freeze([
    Object.freeze({ id: 'ship_xp', status: metricCollectionPolicy.defaults.ship_xp }),
  ]) });
  const compiledScoringProfile = compileWorkbookProfile(answers);
  const tournamentPolicy = compileTournamentPolicy(answers);
  const evidenceRetentionPolicy = Object.freeze({
    appealWindow: selectedPolicyChoice(catalog, answers, 'evidence_appeal_window'),
    replay: selectedPolicyChoice(catalog, answers, 'replay_retention_period'),
    participantPythonLog: null,
    participantLogScoreRetention: selectedPolicyChoice(catalog, answers, 'participant_python_log_retention'),
    status: 'host_selected_draft_policy_not_enforced',
    automaticDeletionEnabled: false,
    enforcementMode: 'administrator_confirmed_after_archival',
    screenshotRetention: 'same_as_score_evidence',
    deletionHold: 'retain while an appeal, dispute, review, or required scoring operation remains open',
  });
  const evidenceQuestionMap = Object.freeze([
    ['personal_score', 'evidence_requirement_personal_score'], ['team_score', 'evidence_requirement_team_score'],
    ['detailed_report', 'evidence_requirement_detailed_report'], ['credits_xp', 'evidence_requirement_credits_xp'],
    ['replay', 'evidence_requirement_replay'], ['python_log', 'evidence_requirement_python_log'],
  ]);
  const evidenceScope = answers.evidence_policy_scope?.choiceId || null;
  const evidenceCollectionPolicy = Object.freeze({
    schemaVersion: 1,
    scope: evidenceScope,
    items: Object.freeze(evidenceQuestionMap.map(([id, questionId]) => Object.freeze({ id, status: answers[questionId]?.choiceId || null }))),
    status: evidenceScope === 'per_occurrence_override' ? 'host_selected_policy_occurrence_enforced' : 'host_selected_policy_tournament_wide',
    screenshotUploadSupported: true,
    pairedReplayLogUploadSupported: false,
    independentReplayLogUploadSupported: false,
    occurrenceOverrideEnforced: true,
  });
  const scoreFieldPolicy = createScoreFieldPolicy({ requiredCoreFields: requiredScoreFields, formulaRequiredFields, optionalMetricGroups, optionalManualScreenshotMetrics });
  const configVersion = eventConfigVersion;
  const ruleDocumentId = configVersion + ':event-rules';
  const generalRuleSetBlocker = general.status === 'unresolved'
    ? [{ code: 'general_rule_set_unresolved', questionId: null }]
    : [];
  const retentionPolicyBlockers = ['evidence_appeal_window', 'replay_retention_period', 'participant_python_log_retention']
    .filter((questionId) => answers[questionId]?.choiceId === 'custom')
    .map((questionId) => ({ code: 'custom_evidence_retention_requires_validated_rule', questionId, choiceId: 'custom' }));
  const screenshotEvidenceBlockers = [];
  const replayLogPolicyBlockers = [];
  const occurrencePolicyBlockers = [];
  const ruleSourceBlocker = []; // the current user-designated source catalog is bundled and version-checked above.
  const conflictBlockers = evaluation.reviewFlags
    .filter((flag) => /conflict|unapproved/i.test(flag.status))
    .map((flag) => ({ code: 'source_choice_requires_resolution', questionId: flag.questionId, choiceId: flag.choiceId, sourceStatus: flag.status }));
  const blockers = [...generalRuleSetBlocker, ...retentionPolicyBlockers, ...screenshotEvidenceBlockers,
    ...replayLogPolicyBlockers, ...occurrencePolicyBlockers, ...ruleSourceBlocker, ...conflictBlockers];
  const sections = questions
    .filter((question) => answers[question.id] !== undefined)
    .map((question) => questionSection(question, answers[question.id], catalog, 'administrator'));
  const scoringGovernanceSection = Object.freeze({
    questionId: 'scoring-governance-fixed',
    title: 'Scoring rules that cannot be changed by event administrators',
    prompt: 'Use one performance metric per event night, except for the fixed final Grand YOLO formula.',
    text: 'For each event night, use the same single metric (Damage, Kills, or Race) across every match, game, and round. A Pilot night follows this same rule; separate Pilot events may choose different metrics. Each regular/postseason night in a multi-week season may choose a different metric, but all games and rounds within one night must use its single metric. Race uses the corrected shortest-time-highest-points equation. Only the final Grand YOLO after postseason uses the fixed multi-input Grand YOLO equation. The Admiralty cannot override these boundaries. The workbook is a scenario/explanation tool and does not define production authority.',
    ruleStatement: 'Fixed project scoring governance: one metric per night; fixed Race direction; Grand formula only in the final post-season Grand YOLO.',
    statementType: 'user_confirmed_non_overridable_project_rule',
    contentFormat: 'plain_text',
    sourceRefs: Object.freeze(['project-plan', 'user-scoring-governance-2026-11-12']),
    governingClauseRefs: Object.freeze([]),
    sources: Object.freeze(catalog.sources.filter((source) => ['project-plan', 'user-scoring-governance-2026-11-12'].includes(source.id)).map((source) => Object.freeze({ id: source.id, name: source.name, status: source.status }))),
    sourceStatuses: Object.freeze(['current_non_overridable_project_rule']),
  });
  const governedSections = Object.freeze([...sections, scoringGovernanceSection]);
  const participantSections = sections
    .filter((section) => PUBLIC_RULE_QUESTION_IDS.has(section.questionId))
    .map((section) => {
      const question = questionById.get(section.questionId);
      return questionSection(question, answers[section.questionId], catalog, 'participant');
    });
  const governedParticipantSections = Object.freeze([...participantSections, Object.freeze({
    ...scoringGovernanceSection,
    audience: 'participant',
  })]);
  const participantEdition = Object.freeze({
    documentId: ruleDocumentId + ':participant',
    title: eventLabel(answers) + ' — Participant Tournament Rules',
    audience: 'participant',
    status: 'draft',
    eventConfigVersion: configVersion,
    generalRuleSet: general,
    requiredScoreFieldIds: scoreFieldPolicy.requiredCoreFields,
    metricCollectionPolicy,
    manualMetricPolicy,
    prizeConfiguration,
    relationshipToGeneralRuleSet: 'This event-specific draft supplements and does not replace the user-designated General Tournament Rule Set v3.22. Applicable clause references are linked below; host review and event-specific confirmation are still required.',
    sourceMatrix: catalog.sourceMatrix,
    sections: governedParticipantSections,
    scoringGovernance: SCORING_GOVERNANCE_NOTICE,
    guidance: HELP_TEXT,
    contentFormat: 'plain_text',
  });
  const administratorEdition = Object.freeze({
    documentId: ruleDocumentId + ':administrator',
    title: eventLabel(answers) + ' — Administrator Tournament Rules and Operations',
    audience: 'administrator',
    status: 'draft',
    eventConfigVersion: configVersion,
    questionnaireRegistryVersion: catalog.registryVersion,
    authority: 'user_designated_general_rule_catalog_plus_host_confirmed_event_answers',
    questionnaireSourceMatrix: catalog.sourceMatrix,
    sourceRuleCatalogVersion: resolvedRuleCatalogVersion,
    sourceMatrix: catalog.sourceMatrix,
    scoreFieldPolicy,
    metricCollectionPolicy,
    manualMetricPolicy,
    prizeConfiguration,
    compiledScoringProfile,
    tournamentPolicy,
    evidenceRetentionPolicy,
    evidenceCollectionPolicy,
    sections: governedSections,
    scoringGovernance: SCORING_GOVERNANCE_NOTICE,
    reviewFlags: evaluation.reviewFlags,
    blockers: Object.freeze(blockers),
    contentFormat: 'plain_text',
  });
  const rulePackage = Object.freeze({
    schemaVersion: 1,
    status: 'draft',
    eventConfigVersion: configVersion,
    questionnaireRegistryVersion: catalog.registryVersion,
    authority: 'user_designated_general_rule_catalog_plus_host_confirmed_event_answers',
    questionnaireSourceMatrix: catalog.sourceMatrix,
    sourceRuleCatalogVersion: resolvedRuleCatalogVersion,
    generatedAt: compiledAt,
    generalRuleSet: general,
    scoreFieldPolicy,
    metricCollectionPolicy,
    manualMetricPolicy,
    prizeConfiguration,
    compiledScoringProfile,
    tournamentPolicy,
    scoringGovernance: SCORING_GOVERNANCE_NOTICE,
    evidenceRetentionPolicy,
    evidenceCollectionPolicy,
    participantEdition,
    administratorEdition,
    blockers: Object.freeze(blockers),
    reviewFlags: evaluation.reviewFlags,
    hostReviewRequired: true,
    eventReady: false,
  });
  const participantViewManifest = Object.freeze({
    schemaVersion: 1,
    status: 'draft_review',
    eventConfigVersion: configVersion,
    questionnaireRegistryVersion: catalog.registryVersion,
    generatedAt: compiledAt,
    enabled: publicProjectionEnabled,
    participantReaderEnabled: viewerEnabled,
    discordPublication: Object.freeze({
      enabled: publicProjectionEnabled,
      destination: 'discord_tournament_information',
      updateMode: 'bot_managed_in_place',
      centralHub: true,
    }),
    deliveryMethods: Object.freeze(viewerSyncMethods),
    deliveryPriority: liveGatewaySelected
      ? signedUpdateSelected ? 'live_gateway_with_signed_fallback' : 'live_gateway'
      : signedUpdateSelected ? 'signed_manual_only' : 'disabled',
    liveConnectionMode: participantConnectionMode,
    routeMigrationRequired,
    storedDeliveryMethods: Object.freeze(storedViewerSyncMethods),
    signedUpdateFormats: Object.freeze(signedUpdateFormats),
    deliveryActivation: 'not_activated_by_questionnaire',
    pageIds: Object.freeze(publicProjectionEnabled ? selectedPages : []),
    publicFieldIds: Object.freeze(selectedFields),
    requiredScoreFieldIds: scoreFieldPolicy.requiredCoreFields,
    metricCollectionPolicy,
    evidenceRequirements: Object.freeze({ scope: evidenceCollectionPolicy.scope,
      items: evidenceCollectionPolicy.items }),
    publicOptionalMetricGroups: Object.freeze([]),
    eventShape: answers.event_shape.choiceId,
    schedulePattern: answers.schedule_pattern.choiceId,
    phaseProfile: answers.phase_profile.choiceId,
    timezone: answers.timezone,
    generalRuleSet: general,
    eventRulesDocumentId: participantEdition.documentId,
    supportRouteId: 'discord-event-support',
    helpText: HELP_TEXT,
    dataSource: liveGatewaySelected
      ? signedUpdateSelected ? 'owner_local_read_only_gateway_with_signed_fallback' : 'owner_local_read_only_gateway'
      : signedUpdateSelected ? 'signed_public_snapshots' : 'disabled',
    refreshPolicy: liveGatewaySelected
      ? signedUpdateSelected ? 'automatic_gateway_with_manual_signed_fallback' : 'automatic_gateway_when_connected'
      : signedUpdateSelected ? 'manual_signed_import' : 'disabled',
    contentFormat: 'validated_manifest',
  });
  return deepFreeze({ participantViewManifest, rulePackage, evaluation });
}

