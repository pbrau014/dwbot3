import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getQuestionnaireScreens as getScreens, evaluateQuestionnaireAnswers as evaluateAnswers } from '../domain/tournament-questionnaire-evaluator.js';
import { hasRuleClause, TOURNAMENT_RULE_CATALOG } from './tournament-rule-catalog.js';
import { METRIC_CATALOG_VERSION } from '../scoring/metric-catalog.js';
export { getQuestionnaireDefaultAnswer } from '../domain/questionnaire-default-answer.js';

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultCatalogPath = path.resolve(moduleDirectory, '../../config/tournament-questionnaire.v1.json');

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function sourceIdsValid(values, sourceIds) {
  return Array.isArray(values) && values.every((value) => typeof value === 'string' && sourceIds.has(value));
}

function ruleClauseIdsValid(values) {
  return Array.isArray(values) && values.every((value) => typeof value === 'string' && hasRuleClause(value));
}

function containsForbiddenDefault(value, location = 'catalog') {
  if (Array.isArray(value)) return value.some((item, index) => containsForbiddenDefault(item, `${location}[${index}]`));
  if (!value || typeof value !== 'object') return false;
  for (const [key, child] of Object.entries(value)) {
    if (['default', 'defaultValue', 'selectedByDefault', 'preselected'].includes(key)) {
      throw new Error(`Questionnaire choices cannot preselect host values (${location}.${key}).`);
    }
    containsForbiddenDefault(child, `${location}.${key}`);
  }
  return false;
}

export function validateQuestionnaireCatalog(catalog) {
  if (!isPlainObject(catalog) || catalog.schemaVersion !== 1 || typeof catalog.registryVersion !== 'string' || !catalog.registryVersion.trim()) {
    throw new Error('Questionnaire catalog requires a supported schema version and registry version.');
  }
  containsForbiddenDefault(catalog);
  if (catalog.sourceRuleCatalogVersion !== undefined && catalog.sourceRuleCatalogVersion !== TOURNAMENT_RULE_CATALOG.catalogVersion) {
    throw new Error('Questionnaire catalog references an unknown tournament rule catalog version.');
  }
  if (typeof catalog.sourceMatrix !== 'string' || !catalog.sourceMatrix.trim()) throw new Error('Questionnaire catalog must identify its source matrix.');
  if (!Array.isArray(catalog.sources) || catalog.sources.length === 0) throw new Error('Questionnaire catalog must define its source records.');
  const sourceIds = new Set();
  for (const source of catalog.sources) {
    if (!isPlainObject(source) || typeof source.id !== 'string' || !source.id.trim() ||
        typeof source.name !== 'string' || !source.name.trim() || typeof source.status !== 'string' || !source.status.trim() || sourceIds.has(source.id)) {
      throw new Error('Questionnaire catalog source records must have unique IDs, names, and status labels.');
    }
    sourceIds.add(source.id);
  }
  if (!Array.isArray(catalog.screens) || catalog.screens.length === 0) throw new Error('Questionnaire catalog must define screens.');
  const screenIds = new Set();
  const questionIds = new Set();
  const screensById = new Map();
  for (const screen of catalog.screens) {
    if (!isPlainObject(screen) || typeof screen.id !== 'string' || !screen.id.trim() || screenIds.has(screen.id) ||
        typeof screen.title !== 'string' || !screen.title.trim() || !Array.isArray(screen.questions) || screen.questions.length === 0) {
      throw new Error('Questionnaire screens must have unique IDs, titles, and at least one question.');
    }
    screenIds.add(screen.id);
    screensById.set(screen.id, screen);
    for (const question of screen.questions) {
      if (!isPlainObject(question) || typeof question.id !== 'string' || !question.id.trim() || questionIds.has(question.id) ||
          !['choice', 'multi', 'text', 'number', 'boolean', 'metricPolicy'].includes(question.answerType) ||
          typeof question.required !== 'boolean' || typeof question.prompt !== 'string' || !question.prompt.trim() ||
          typeof question.sourceTopic !== 'string' || !question.sourceTopic.trim() || !sourceIdsValid(question.sourceRefs, sourceIds) ||
          (question.governingClauseRefs !== undefined && !ruleClauseIdsValid(question.governingClauseRefs))) {
        throw new Error(`Question in ${screen.id} requires a unique ID, supported answer type, explicit required state, prompt, topic, and valid source references.`);
      }
      questionIds.add(question.id);
      if (question.answerType === 'metricPolicy' && (!question.policySchema || question.policySchema.catalogVersion !== METRIC_CATALOG_VERSION || question.policySchema.requiresCompleteMetricMap !== true)) {
        throw new Error(`Question ${question.id} requires a supported metric-policy schema reference.`);
      }
      if (['choice', 'multi'].includes(question.answerType)) {
        if (!Array.isArray(question.options) || question.options.length === 0) throw new Error(`Question ${question.id} requires options.`);
        const optionIds = new Set();
        for (const option of question.options) {
          if (!isPlainObject(option) || typeof option.id !== 'string' || !option.id.trim() || optionIds.has(option.id) ||
              typeof option.label !== 'string' || !option.label.trim() || typeof option.status !== 'string' || !option.status.trim() ||
              (option.description !== undefined && (typeof option.description !== 'string' || option.description.length > 2000)) ||
              (option.officialUrl !== undefined && (typeof option.officialUrl !== 'string' || !/^https:\/\//i.test(option.officialUrl) || option.officialUrl.length > 500)) ||
              (option.setupSteps !== undefined && (!Array.isArray(option.setupSteps) || option.setupSteps.length > 10 || option.setupSteps.some((step) => typeof step !== 'string' || !step.trim() || step.length > 500))) ||
              !sourceIdsValid(option.sourceRefs, sourceIds) || typeof option.requiresDetail !== 'boolean' ||
              (option.governingClauseRefs !== undefined && !ruleClauseIdsValid(option.governingClauseRefs))) {
            throw new Error(`Question ${question.id} has an invalid or duplicate option.`);
          }
          optionIds.add(option.id);
        }
        if (question.defaultChoiceId !== undefined &&
            (question.answerType !== 'choice' || !optionIds.has(question.defaultChoiceId))) {
          throw new Error(`Question ${question.id} has an invalid defaultChoiceId.`);
        }
        if (question.defaultChoiceIds !== undefined &&
            (question.answerType !== 'multi' || !Array.isArray(question.defaultChoiceIds) ||
             question.defaultChoiceIds.some((id) => typeof id !== 'string' || !optionIds.has(id)) ||
             new Set(question.defaultChoiceIds).size !== question.defaultChoiceIds.length)) {
          throw new Error(`Question ${question.id} has invalid defaultChoiceIds.`);
        }
        if (question.defaultChoiceId !== undefined && question.defaultChoiceIds !== undefined) {
          throw new Error(`Question ${question.id} cannot define both single-choice and multi-choice defaults.`);
        }
      }
    }
  }
  const discovery = screensById.get(catalog.discoveryScreenId);
  if (!discovery || discovery.stage !== 'general' || catalog.screens[0].id !== catalog.discoveryScreenId) {
    throw new Error('General Event Discovery must be the first questionnaire screen.');
  }
  if (!isPlainObject(catalog.eventShapePaths)) throw new Error('Questionnaire catalog must map event shapes to detailed screen paths.');
  for (const [shape, ids] of Object.entries(catalog.eventShapePaths)) {
    if (!shape || !Array.isArray(ids) || ids.some((id) => !screenIds.has(id) || id === catalog.discoveryScreenId)) {
      throw new Error(`Questionnaire event shape ${shape} has an invalid screen path.`);
    }
  }
  if (!Array.isArray(catalog.optionalScreens)) throw new Error('Questionnaire catalog must define optional screens.');
  for (const rule of catalog.optionalScreens) {
    const question = Array.from(screensById.values()).flatMap((screen) => screen.questions).find((item) => item.id === rule.questionId);
    if (!screensById.has(rule.screenId) || !question || !['choice', 'multi'].includes(question.answerType) ||
        !question.options.some((option) => option.id === rule.choiceId) || !screensById.has(rule.afterScreenId)) {
      throw new Error('Questionnaire optional screen rule has an invalid trigger or insertion point.');
    }
  }
  return true;
}

function loadCatalog(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const catalog = JSON.parse(text);
  validateQuestionnaireCatalog(catalog);
  return deepFreeze(catalog);
}

export const QUESTIONNAIRE_CATALOG = loadCatalog(defaultCatalogPath);

export function getQuestionnaireScreens(answers = {}, catalog = QUESTIONNAIRE_CATALOG) {
  validateQuestionnaireCatalog(catalog);
  return getScreens(answers, catalog);
}

export function evaluateQuestionnaireAnswers(answers = {}, catalog = QUESTIONNAIRE_CATALOG) {
  validateQuestionnaireCatalog(catalog);
  return evaluateAnswers(answers, catalog);
}
