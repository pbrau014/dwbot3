import { isPublicViewSelectionSupported } from './public-view-capabilities.js';
import { isBetaQuestionOptionAvailable, isBetaQuestionVisible, projectBetaQuestionScreen } from './beta-availability.js';
import { createMetricCollectionPolicy, METRIC_CATALOG, METRIC_CATALOG_VERSION, isSupportedPrimaryMetric } from '../scoring/metric-catalog.js';

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function answerChoiceId(answer) {
  return isPlainObject(answer) ? answer.choiceId : null;
}

function validateChoiceAnswer(answer, question) {
  if (!isPlainObject(answer) || Object.keys(answer).some((key) => !['choiceId', 'detail'].includes(key)) || typeof answer.choiceId !== 'string') return 'invalid_shape';
  const option = question.options.find((item) => item.id === answer.choiceId);
  if (!option) return 'unknown_choice';
  if (!isBetaQuestionOptionAvailable(question.id, option)) return 'selection_unavailable_in_this_build';
  if (!isPublicViewSelectionSupported(question.id, option.id)) return 'selection_unavailable_in_this_build';
  if (option.requiresDetail && (typeof answer.detail !== 'string' || !answer.detail.trim())) return 'choice_detail_required';
  if (answer.detail !== undefined && (typeof answer.detail !== 'string' || answer.detail.trim().length > 4000)) return 'invalid_detail';
  return null;
}

function validateAnswer(answer, question) {
  if (question.answerType === 'choice') return validateChoiceAnswer(answer, question);
  if (question.answerType === 'multi') {
    if (!Array.isArray(answer) || answer.length === 0) return 'invalid_shape';
    const ids = answer.map((item) => item?.choiceId);
    if (ids.some((id) => typeof id !== 'string')) return 'invalid_shape';
    if (new Set(ids).size !== ids.length) return 'duplicate_choice';
    for (const item of answer) { const error = validateChoiceAnswer(item, question); if (error) return error; }
    return null;
  }
  if (question.answerType === 'text') {
    if (typeof answer !== 'string' || !answer.trim()) return 'text_required';
    if (Number.isSafeInteger(question.maxLength) && answer.trim().length > question.maxLength) return 'text_too_long';
    return null;
  }
  if (question.answerType === 'number') {
    if (typeof answer !== 'number' || !Number.isFinite(answer)) return 'invalid_number';
    if (Number.isFinite(question.minimum) && answer < question.minimum) return 'number_below_minimum';
    if (Number.isFinite(question.maximum) && answer > question.maximum) return 'number_above_maximum';
    return null;
  }
  if (question.answerType === 'boolean') {
    if (typeof answer !== 'boolean') return 'invalid_boolean';
    if (question.mustBeTrue === true && answer !== true) return 'confirmation_required';
    return null;
  }
  if (question.answerType === 'metricPolicy') {
    if (!isPlainObject(answer) || Object.keys(answer).some((key) => !['schemaVersion','catalogVersion','scope','defaultPrimaryMetric','defaults','occurrences'].includes(key))) return 'invalid_shape';
    if (answer.schemaVersion !== 1 || answer.catalogVersion !== METRIC_CATALOG_VERSION || !isSupportedPrimaryMetric(answer.defaultPrimaryMetric)) return 'invalid_metric_policy_version_or_primary';
    try {
      createMetricCollectionPolicy({ scope: answer.scope, defaults: answer.defaults, defaultPrimaryMetric: answer.defaultPrimaryMetric,
        occurrences: (answer.occurrences || []).map((item) => ({ occurrenceId: item.occurrenceId,
          primaryMetric: item.primaryMetric, overrides: item.overrides, formulaInputs:item.formulaInputs })) });
    } catch (error) { return 'invalid_metric_policy:' + error.message; }
    const catalogIds = new Set(METRIC_CATALOG.map(({ id }) => id));
    const occurrenceIds = new Set();
    if (!Array.isArray(answer.occurrences || [])) return 'invalid_metric_policy_occurrences';
    for (const item of answer.occurrences || []) {
      if (!isPlainObject(item) || Object.keys(item).some((key) => !['occurrenceId','primaryMetric','overrides','formulaInputs'].includes(key)) ||
          typeof item.occurrenceId !== 'string' || !item.occurrenceId.trim() || occurrenceIds.has(item.occurrenceId) ||
          !isSupportedPrimaryMetric(item.primaryMetric) || !isPlainObject(item.overrides || {}) ||
          Object.keys(item.overrides || {}).some((id) => !catalogIds.has(id))) return 'invalid_metric_policy_occurrence';
      occurrenceIds.add(item.occurrenceId);
    }
    return null;
  }
  return 'unsupported_answer_type';
}

function requiredAnswerMissing(answer, question) {
  if (answer === undefined || answer === null) return true;
  if (question.answerType === 'text') return typeof answer !== 'string' || !answer.trim();
  if (question.answerType === 'multi') return !Array.isArray(answer) || answer.length === 0;
  if (question.answerType === 'choice') return !answerChoiceId(answer);
  if (question.answerType === 'metricPolicy') return !isPlainObject(answer);
  return false;
}

function findQuestion(catalog, id) {
  for (const screen of catalog.screens) {
    const question = screen.questions.find((item) => item.id === id);
    if (question) return { screen, question };
  }
  return null;
}

function isDiscoveryComplete(answers, catalog) {
  const discovery = catalog.screens.find((screen) => screen.id === catalog.discoveryScreenId);
  for (const question of discovery.questions) {
    if (!isBetaQuestionVisible(question.id)) continue;
    const answer = answers[question.id];
    if (question.required && requiredAnswerMissing(answer, question)) return false;
    if (answer !== undefined && validateAnswer(answer, question)) return false;
  }
  return true;
}

function selectedChoices(answer, answerType) {
  if (answerType === 'choice') return [answerChoiceId(answer)];
  if (answerType === 'multi' && Array.isArray(answer)) return answer.map((item) => item?.choiceId);
  return [];
}

function insertAfter(screenIds, screenId, afterScreenId) {
  if (screenIds.includes(screenId)) return;
  const index = screenIds.indexOf(afterScreenId);
  if (index < 0) throw new Error(`Optional questionnaire screen insertion point ${afterScreenId} is not active.`);
  screenIds.splice(index + 1, 0, screenId);
}

export function getQuestionnaireScreens(answers = {}, catalog) {
  if (!catalog || !Array.isArray(catalog.screens)) throw new Error('A validated questionnaire catalog is required.');
  if (!isPlainObject(answers)) return [projectBetaQuestionScreen(catalog.screens.find((screen) => screen.id === catalog.discoveryScreenId))].filter(Boolean);
  const discovery = catalog.screens.find((screen) => screen.id === catalog.discoveryScreenId);
  if (!isDiscoveryComplete(answers, catalog)) return [projectBetaQuestionScreen(discovery)].filter(Boolean);
  const eventShape = answerChoiceId(answers.event_shape);
  const basePath = catalog.eventShapePaths[eventShape];
  if (!basePath) return [projectBetaQuestionScreen(discovery)].filter(Boolean);
  const screenIds = [catalog.discoveryScreenId, ...basePath];
  for (const rule of catalog.optionalScreens) {
    const found = findQuestion(catalog, rule.questionId);
    const choices = selectedChoices(answers[rule.questionId], found.question.answerType);
    // A saved answer for an inactive conditional branch can be stale (for
    // example, direct-forwarding details left behind after switching to a
    // managed tunnel). Do not throw while resolving that path; leave the
    // answer outside the active screen set so validation reports it as
    // not_applicable and the caller can prune or correct it.
    const selectedOption = found.question.options.find((option) => option.id === rule.choiceId);
    if (choices.includes(rule.choiceId) && isBetaQuestionOptionAvailable(found.questionId, selectedOption) && screenIds.includes(rule.afterScreenId)) {
      insertAfter(screenIds, rule.screenId, rule.afterScreenId);
    }
  }
  return screenIds.map((id) => projectBetaQuestionScreen(catalog.screens.find((screen) => screen.id === id))).filter(Boolean);
}

export function evaluateQuestionnaireAnswers(answers = {}, catalog) {
  if (!catalog || !Array.isArray(catalog.screens)) throw new Error('A validated questionnaire catalog is required.');
  if (!isPlainObject(answers)) answers = {};
  const screens = getQuestionnaireScreens(answers, catalog);
  const activeScreenIds = new Set(screens.map((screen) => screen.id));
  const activeQuestions = screens.flatMap((screen) => screen.questions);
  const allQuestions = new Map(catalog.screens.flatMap((screen) => screen.questions.map((question) => [question.id, { screen, question }])));
  const missingQuestionIds = [];
  const invalidAnswers = [];
  const reviewFlags = [];
  for (const [questionId, answer] of Object.entries(answers)) {
    const found = allQuestions.get(questionId);
    if (!found) { invalidAnswers.push({ questionId, reason: 'unknown_question' }); continue; }
    // Preserve out-of-beta answers for history without allowing them to block
    // the current, explicitly scoped pilot setup.
    if (!isBetaQuestionVisible(questionId)) continue;
    if (!activeScreenIds.has(found.screen.id)) { invalidAnswers.push({ questionId, reason: 'not_applicable' }); continue; }
    const reason = validateAnswer(answer, found.question);
    if (reason) invalidAnswers.push({ questionId, reason });
    if (!reason) {
      for (const choiceId of selectedChoices(answer, found.question.answerType)) {
        const option = found.question.options?.find((item) => item.id === choiceId);
        if (option && /conflict|unapproved|host_defined/i.test(option.status)) reviewFlags.push({ questionId, choiceId, status: option.status });
      }
    }
  }
  for (const question of activeQuestions) {
    const answer = answers[question.id];
    if (question.required && requiredAnswerMissing(answer, question)) missingQuestionIds.push(question.id);
    else if (answer !== undefined && !invalidAnswers.some((item) => item.questionId === question.id)) {
      const reason = validateAnswer(answer, question);
      if (reason) invalidAnswers.push({ questionId: question.id, reason });
    }
  }
  const missing = [...new Set(missingQuestionIds)];
  const status = missing.length === 0 && invalidAnswers.length === 0 ? 'complete_for_host_review' : 'incomplete';
  return Object.freeze({
    registryVersion: catalog.registryVersion,
    screenIds: Object.freeze(screens.map((screen) => screen.id)),
    missingQuestionIds: Object.freeze(missing),
    invalidAnswers: Object.freeze(invalidAnswers.map((item) => Object.freeze(item))),
    reviewFlags: Object.freeze(reviewFlags.map((item) => Object.freeze(item))),
    status, eventReady: false, hostApprovalRequired: true,
  });
}
