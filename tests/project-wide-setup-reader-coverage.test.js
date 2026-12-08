import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  QUESTIONNAIRE_CATALOG,
  evaluateQuestionnaireAnswers,
  getQuestionnaireScreens,
} from '../src/setup/tournament-questionnaire.js';
import { getDefaultMetricPolicyAnswers, METRIC_CATALOG, METRIC_CATALOG_VERSION } from '../src/scoring/metric-catalog.js';
import { loadParticipantResource } from '../src/participant-viewer/server.js';
import { isPublicViewSelectionSupported } from '../src/domain/public-view-capabilities.js';
import { isBetaQuestionOptionAvailable, isBetaQuestionScreenAvailable, isBetaQuestionScreenVisible, isBetaQuestionVisible } from '../src/domain/beta-availability.js';

const catalog = QUESTIONNAIRE_CATALOG;
const questions = catalog.screens.flatMap((screen) => screen.questions.map((question) => ({ screen, question })));

function validAnswer(question) {
  if (question.answerType === 'choice') {
    const option = question.options.find((item) => item.availability !== 'unavailable' && !item.requiresDetail) ||
      question.options.find((item) => item.availability !== 'unavailable') || question.options[0];
    return { choiceId: option.id, ...(option.requiresDetail ? { detail: `Synthetic detail for ${question.id}` } : {}) };
  }
  if (question.answerType === 'multi') {
    const option = question.options.find((item) => item.availability !== 'unavailable' && !item.requiresDetail) ||
      question.options.find((item) => item.availability !== 'unavailable') || question.options[0];
    return [{ choiceId: option.id, ...(option.requiresDetail ? { detail: `Synthetic detail for ${question.id}` } : {}) }];
  }
  if (question.answerType === 'boolean') return question.mustBeTrue === true;
  if (question.answerType === 'text') return `Synthetic ${question.id}`;
  if (question.answerType === 'number') return Number.isFinite(question.minimum) ? question.minimum : 1;
  if (question.answerType === 'metricPolicy') {
    const defaults = getDefaultMetricPolicyAnswers();
    return { schemaVersion: 1, catalogVersion: METRIC_CATALOG_VERSION, scope: 'tournament_wide',
      defaultPrimaryMetric: 'damage', defaults, occurrences: [] };
  }
  throw new Error(`Uncovered questionnaire answer type ${question.answerType}`);
}

function completeVisibleAnswers(seed) {
  const answers = structuredClone(seed);
  for (let pass = 0; pass < 20; pass += 1) {
    const screens = getQuestionnaireScreens(answers, catalog);
    const activeQuestions = screens.flatMap((screen) => screen.questions);
    const activeIds = new Set(activeQuestions.map((question) => question.id));
    for (const { screen, question } of questions) if (!activeIds.has(question.id)) delete answers[question.id];
    let added = false;
    for (const screen of getQuestionnaireScreens(answers, catalog)) for (const question of screen.questions) {
      if (answers[question.id] !== undefined) continue;
      answers[question.id] = validAnswer(question);
      added = true;
    }
    if (!added) break;
  }
  return answers;
}

function answerForOption(question, option) {
  const selected = { choiceId: option.id, ...(option.requiresDetail ? { detail: `Synthetic detail for ${question.id}/${option.id}` } : {}) };
  return question.answerType === 'multi' ? [selected] : selected;
}

function seedForRoute(screenId = null) {
  const discovery = catalog.screens.find((screen) => screen.id === catalog.discoveryScreenId);
  const answers = Object.fromEntries(discovery.questions.map((question) => [question.id, validAnswer(question)]));
  answers.event_shape = { choiceId: 'one_night_pilot' };
  answers.phase_profile = { choiceId: 'pilot_only' };
  answers.uses_training_room = { choiceId: 'yes' };
  answers.includes_race = { choiceId: 'yes' };
  answers.wants_participant_viewer = { choiceId: 'yes' };
  answers.side_prizes_enabled = { choiceId: 'no' };
  answers.participant_viewer_sync_methods = [{ choiceId: 'signed_update' }];
  if (screenId) {
    const rule = catalog.optionalScreens.find((item) => item.screenId === screenId);
    if (rule) {
      const question = questions.find((item) => item.question.id === rule.questionId).question;
      answers[rule.questionId] = answerForOption(question, question.options.find((item) => item.id === rule.choiceId));
    }
    if (screenId.startsWith('viewer-')) {
      answers.participant_viewer_sync_methods = [{ choiceId: screenId === 'viewer-signed-updates' ? 'signed_update' : 'live_gateway' }];
      answers.participant_connection_mode = { choiceId: screenId.includes('tunnel') ? 'managed_tunnel' : 'direct_port_forward' };
      answers.direct_forwarding_method = { choiceId: 'manual_router_forward' };
    }
  }
  return answers;
}

test('every event shape and conditional setup route is reachable in the correct screen order', () => {
  const reachableScreens = new Set([catalog.discoveryScreenId]);
  for (const eventShape of Object.keys(catalog.eventShapePaths)) {
    const answers = seedForRoute();
    answers.event_shape = { choiceId: eventShape, ...(eventShape === 'custom_calendar' ? { detail: 'Synthetic custom event shape' } : {}) };
    const available = isBetaQuestionOptionAvailable('event_shape', catalog.screens[0].questions.find((q) => q.id === 'event_shape').options.find((option) => option.id === eventShape));
    const ids = getQuestionnaireScreens(completeVisibleAnswers(answers), catalog).map((screen) => screen.id);
    if (!available) {
      assert.deepEqual(ids, [catalog.discoveryScreenId], `${eventShape} remains unavailable in this build`);
    } else {
      for (const id of catalog.eventShapePaths[eventShape]) reachableScreens.add(id);
      assert.equal(ids[0], catalog.discoveryScreenId);
      assert.equal(ids.at(-1), 'final-review');
      let prior = -1;
      for (const id of [catalog.discoveryScreenId, ...catalog.eventShapePaths[eventShape]]) {
        const position = ids.indexOf(id);
        assert.ok(position > prior, `${eventShape} keeps ${id} in catalog route order`);
        prior = position;
      }
    }
  }
  for (const rule of catalog.optionalScreens) {
    const trigger = questions.find((item) => item.question.id === rule.questionId).question.options.find((option) => option.id === rule.choiceId);
    if (!isBetaQuestionOptionAvailable(rule.questionId, trigger) || !isBetaQuestionScreenAvailable(rule.screenId) || !isBetaQuestionScreenVisible(rule.screenId)) continue;
    const ids = getQuestionnaireScreens(completeVisibleAnswers(seedForRoute(rule.screenId)), catalog).map((screen) => screen.id);
    const position = ids.indexOf(rule.screenId);
    assert.ok(position >= 0, `${rule.screenId} is reachable from ${rule.questionId}=${rule.choiceId}`);
    assert.ok(ids.indexOf(rule.afterScreenId) >= 0 && ids.indexOf(rule.afterScreenId) < position, `${rule.screenId} follows ${rule.afterScreenId}`);
    reachableScreens.add(rule.screenId);
  }
});

test('every question option and answer type validates on its reachable synthetic setup path', () => {
  const caseSeeds = [seedForRoute(),
    ...catalog.optionalScreens.filter((rule) => {
      const question = questions.find((item) => item.question.id === rule.questionId).question;
      return isBetaQuestionOptionAvailable(rule.questionId, question.options.find((option) => option.id === rule.choiceId)) &&
        isBetaQuestionScreenAvailable(rule.screenId) && isBetaQuestionScreenVisible(rule.screenId);
    }).map((rule) => seedForRoute(rule.screenId))];
  const seedByScreen = new Map();
  for (const seed of caseSeeds) {
    const complete = completeVisibleAnswers(seed);
    for (const screen of getQuestionnaireScreens(complete, catalog)) seedByScreen.set(screen.id, complete);
  }
  const reachableScreens = new Set([catalog.discoveryScreenId]);
  for (const [shape, path] of Object.entries(catalog.eventShapePaths)) {
    const option = catalog.screens[0].questions.find((question) => question.id === 'event_shape').options.find((item) => item.id === shape);
    if (isBetaQuestionOptionAvailable('event_shape', option)) for (const id of path) reachableScreens.add(id);
  }
  for (const rule of catalog.optionalScreens) {
    const question = questions.find((item) => item.question.id === rule.questionId).question;
    if (isBetaQuestionOptionAvailable(rule.questionId, question.options.find((option) => option.id === rule.choiceId)) &&
        isBetaQuestionScreenAvailable(rule.screenId) && isBetaQuestionScreenVisible(rule.screenId) && reachableScreens.has(rule.afterScreenId)) reachableScreens.add(rule.screenId);
  }
  const missingScreens = catalog.screens.filter((screen) => reachableScreens.has(screen.id) && !seedByScreen.has(screen.id)).map((screen) => screen.id);
  assert.deepEqual(missingScreens, [], 'every available and visible screen must be covered by a valid synthetic route');

  for (const { screen, question } of questions) {
    if (!reachableScreens.has(screen.id) || !isBetaQuestionVisible(question.id) || !seedByScreen.has(screen.id)) continue;
    const base = structuredClone(seedByScreen.get(screen.id));
    assert.ok(base, `${screen.id} has a reachable synthetic path`);
    const cases = [];
    if (question.answerType === 'choice' || question.answerType === 'multi') {
      for (const option of question.options) cases.push({ label: option.id, answer: answerForOption(question, option), expectedUnavailable: !isBetaQuestionOptionAvailable(question.id, option) || !isPublicViewSelectionSupported(question.id, option.id) });
    } else if (question.answerType === 'boolean') {
      cases.push({ label: 'true', answer: true }, { label: 'false', answer: false, expectedRequiredConfirmation: question.mustBeTrue === true });
    } else if (question.answerType === 'text') {
      cases.push({ label: 'nonempty', answer: `Synthetic value for ${question.id}` });
    } else if (question.answerType === 'number') {
      const low = Number.isFinite(question.minimum) ? question.minimum : 0;
      const high = Number.isFinite(question.maximum) ? question.maximum : low + 1;
      cases.push({ label: 'minimum', answer: low }, { label: 'maximum', answer: high });
    } else if (question.answerType === 'metricPolicy') {
      const policy = validAnswer(question);
      cases.push({ label: 'tournament-wide', answer: policy }, { label: 'per-occurrence', answer: {
        ...policy, scope: 'per_occurrence_override', occurrences: [{ occurrenceId: 'synthetic-night-1', primaryMetric: 'damage', overrides: { kills: 'optional' } }],
      } });
    }
    assert.ok(cases.length, `${question.id} answer type is covered`);
    for (const item of cases) {
      const candidate = structuredClone(base);
      candidate[question.id] = item.answer;
      const result = evaluateQuestionnaireAnswers(candidate, catalog);
      const errors = result.invalidAnswers.filter((entry) => entry.questionId === question.id);
      if (item.expectedUnavailable) assert.ok(errors.some((entry) => entry.reason === 'selection_unavailable_in_this_build'), `${screen.id}/${question.id}/${item.label} must remain unavailable`);
      else if (item.expectedRequiredConfirmation) assert.ok(errors.some((entry) => entry.reason === 'confirmation_required'), `${screen.id}/${question.id}/${item.label} must require confirmation`);
      else assert.deepEqual(errors, [], `${screen.id}/${question.id}/${item.label}: ${JSON.stringify(errors)}`);
    }
  }
  assert.ok(METRIC_CATALOG.length > 0, 'the scoring metric inventory exercised by the setup form is present');
});

test('participant reader selectors, labels, buttons, and local resource links resolve', async () => {
  const html = await readFile(new URL('../src/participant-viewer/viewer.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../src/participant-viewer/viewer.js', import.meta.url), 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  const idSet = new Set(ids);
  assert.equal(ids.length, idSet.size, 'every static participant reader id must be unique');
  for (const match of html.matchAll(/<label\b[^>]*\bfor="([^"]+)"/g)) assert.ok(idSet.has(match[1]), `label target ${match[1]} exists`);
  for (const match of html.matchAll(/<button\b([^>]*)>/g)) assert.match(match[1], /\btype="(?:button|submit|reset)"/i, 'all buttons declare their behavior');
  for (const match of js.matchAll(/document\.querySelector\(['"]#([^'"]+)['"]\)/g)) assert.ok(idSet.has(match[1]), `viewer selector #${match[1]} exists`);

  const resourcePaths = new Set([...html.matchAll(/(?:href|src)="(\/resources\/[^"?#]+)"/g)].map((match) => match[1]));
  assert.ok(resourcePaths.size >= 5, 'reader has local rules and download resources');
  for (const route of resourcePaths) assert.ok(await loadParticipantResource(route), `reader resource route ${route} resolves`);
  assert.match(html, /id="rules-slideshow-toggle"/);
  assert.match(js, /rulesSlideshowToggle\?\.addEventListener\('click'/);
  assert.match(html, /id="signed-update-file"/);
  assert.match(html, /id="signed-update-text"/);
  assert.match(js, /import-signed-update-file/);
  assert.match(js, /import-signed-update-text/);
  assert.match(html, /id="replay-file"/);
  assert.match(html, /id="first-log-score-file"/);
  assert.match(html, /id="participant-reward-form"/);
  assert.match(html, /id="participant-support-form"/);
  assert.match(html, /id="participant-chat-form"/);
  assert.match(html, /id="participant-correction-form"/);
  assert.match(html, /id="participant-result-form"/);
});
