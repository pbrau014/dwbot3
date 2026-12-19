import { isPublicViewSelectionSupported } from '../domain/public-view-capabilities.js';
import { METRIC_CATALOG, METRIC_CATALOG_VERSION, getDefaultMetricPolicyAnswers } from '../scoring/metric-catalog.js';
import { getQuestionnaireDefaultAnswer } from '../domain/questionnaire-default-answer.js';
import { isBetaQuestionOptionAvailable, isBetaQuestionScreenAvailable } from '../domain/beta-availability.js';

function appendText(parent, tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = String(text ?? '');
  if (className) element.className = className;
  parent.append(element);
  return element;
}

function answerDetail(answer, optionId) {
  if (answer?.choiceId === optionId) return answer.detail || '';
  if (Array.isArray(answer)) return answer.find((item) => item?.choiceId === optionId)?.detail || '';
  return '';
}

function optionSelection(answer, optionId, answerType) {
  if (answerType === 'choice') return answer?.choiceId === optionId;
  return Array.isArray(answer) && answer.some((item) => item?.choiceId === optionId);
}

function addChoiceQuestion(fieldset, question, catalog, answer) {
  if (!['choice', 'multi'].includes(question.answerType)) return;
  const isMulti = question.answerType === 'multi';
  for (const option of question.options) {
    if (option.availability === 'unavailable' || option.status === 'not_available_in_current_build') continue;
    if (option.hiddenByPolicy) continue;
    const row = document.createElement('div');
    row.className = 'setup-option';
    const helpText = option.description || option.status.replaceAll('_', ' ');
    row.title = helpText;
    const label = document.createElement('label');
    label.className = 'setup-option-label';
    const input = document.createElement('input');
    input.type = isMulti ? 'checkbox' : 'radio';
    input.name = question.id;
    input.value = option.id;
    input.checked = optionSelection(answer, option.id, question.answerType);
    const supported = isPublicViewSelectionSupported(question.id, option.id);
    const availableInBeta = isBetaQuestionOptionAvailable(question.id, option) && supported;
    input.disabled = !availableInBeta && !input.checked;
    label.append(input);
    appendText(label, 'span', option.label);
    row.append(label);
    const optionHelp = document.createElement('details');
    optionHelp.className = 'setup-option-help';
    const helpSummary = document.createElement('summary');
    helpSummary.textContent = option.description ? 'What this choice means' : 'Why this choice is available';
    optionHelp.append(helpSummary);
    appendText(optionHelp, 'p', helpText, 'help setup-option-description');
    row.append(optionHelp);
    if (option.officialUrl) {
      const sourceLink = document.createElement('a');
      sourceLink.href = option.officialUrl;
      sourceLink.target = '_blank';
      sourceLink.rel = 'noopener noreferrer';
      sourceLink.textContent = 'Official provider setup and current terms';
      row.append(sourceLink);
    }
    if (Array.isArray(option.setupSteps) && option.setupSteps.length) {
      const stepsWrap = document.createElement('div');
      stepsWrap.className = 'setup-option-steps';
      stepsWrap.hidden = !input.checked;
      appendText(stepsWrap, 'strong', 'Setup steps for this choice');
      const steps = document.createElement('ol');
      for (const step of option.setupSteps) appendText(steps, 'li', step);
      stepsWrap.append(steps);
      row.append(stepsWrap);
    }
    appendText(row, 'small', availableInBeta ? 'Beta · Available' : 'Not available in this beta', 'help beta-availability');
    if (option.requiresDetail) {
      const detailWrap = document.createElement('div');
      detailWrap.className = 'setup-option-detail';
      detailWrap.hidden = !input.checked;
      const detailLabel = document.createElement('label');
      const detailId = `${question.id}-${option.id}-detail`;
      detailLabel.htmlFor = detailId;
      detailLabel.textContent = `Details for ${option.label}`;
      const detail = document.createElement('textarea');
      detail.id = detailId;
      detail.name = `${question.id}__detail__${option.id}`;
      detail.maxLength = 4000;
      detail.value = answerDetail(answer, option.id);
      detail.disabled = !input.checked;
      detailWrap.append(detailLabel, detail);
      row.append(detailWrap);
    }
    input.addEventListener('change', () => {
      if (!isMulti && input.checked) {
        fieldset.querySelectorAll(`input[name="${CSS.escape(question.id)}"]`).forEach((candidate) => {
          const candidateSteps = candidate.closest('.setup-option')?.querySelector('.setup-option-steps');
          if (candidateSteps) candidateSteps.hidden = !candidate.checked;
          const candidateOption = question.options.find((item) => item.id === candidate.value);
          if (candidateOption?.requiresDetail) {
            const candidateWrap = candidate.closest('.setup-option')?.querySelector('.setup-option-detail');
            const candidateDetail = candidateWrap?.querySelector('textarea');
            if (candidateDetail) { candidateDetail.disabled = !candidate.checked; candidateWrap.hidden = !candidate.checked; }
          }
        });
      } else if (isMulti && option.requiresDetail) {
        const detail = row.querySelector('.setup-option-detail textarea');
        const detailWrap = row.querySelector('.setup-option-detail');
        if (detail) { detail.disabled = !input.checked; detailWrap.hidden = !input.checked; }
      }
      if (isMulti && Array.isArray(option.setupSteps)) {
        const steps = row.querySelector('.setup-option-steps');
        if (steps) steps.hidden = !input.checked;
      }
    });
    fieldset.append(row);
  }
}

function addAnswerControl(fieldset, question, answer) {
  if (question.answerType === 'choice' || question.answerType === 'multi' || question.answerType === 'metricPolicy') return;
  if (question.answerType === 'boolean') {
    const group = document.createElement('div');
    group.className = 'setup-option-list';
    for (const [value, labelText] of [['true', 'Yes'], ['false', 'No']]) {
      const label = document.createElement('label');
      label.className = 'setup-option-label';
      const input = document.createElement('input');
      input.type = 'radio'; input.name = question.id; input.value = value;
      input.checked = answer === (value === 'true');
      label.append(input);
      appendText(label, 'span', labelText);
      group.append(label);
    }
    fieldset.append(group);
    return;
  }
  const label = document.createElement('label');
  const id = `setup-${question.id}`;
  label.htmlFor = id;
  label.textContent = question.prompt;
  let input;
  if (question.answerType === 'text' && (question.maxLength || 0) > 500) {
    input = document.createElement('textarea');
    input.rows = Math.min(8, Math.max(3, Math.ceil((question.maxLength || 800) / 600)));
  } else {
    input = document.createElement('input');
    input.type = question.answerType === 'number' ? 'number' : 'text';
    if (question.answerType === 'number') {
      if (Number.isFinite(question.minimum)) input.min = String(question.minimum);
      if (Number.isFinite(question.maximum)) input.max = String(question.maximum);
      input.step = question.id.startsWith('score_') ? 'any' : '1';
    }
  }
  input.id = id;
  input.name = question.id;
  if (Number.isSafeInteger(question.maxLength)) input.maxLength = question.maxLength;
  if (answer !== undefined && answer !== null) input.value = String(answer);
  else if (question.id === 'timezone') input.value = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  else if (question.id.startsWith('score_') && !question.id.endsWith('_pool')) input.value = '1';
  fieldset.append(label, input);
}

const METRIC_POLICY_STATUSES = Object.freeze([
  ['required', 'Required'], ['optional', 'Optional'], ['not_collected', 'Not collected'],
]);

function addMetricStatusControl(parent, questionId, metric, value, { allowInherit = false } = {}) {
  const label = document.createElement('label');
  label.className = 'setup-metric-status';
  const input = document.createElement('select');
  input.name = `${questionId}__metric__${metric.id}`;
  input.dataset.metricId = metric.id;
  input.setAttribute('aria-label', `${metric.label} collection status${allowInherit ? ' override' : ''}`);
  if (allowInherit) {
    const inherit = document.createElement('option');
    inherit.value = '';
    inherit.textContent = 'Use tournament default';
    input.append(inherit);
  }
  for (const [status, text] of METRIC_POLICY_STATUSES) {
    const option = document.createElement('option');
    option.value = status;
    option.textContent = text;
    input.append(option);
  }
  input.value = value ?? (allowInherit ? '' : metric.defaultPolicy);
  label.append(input);
  parent.append(label);
  return input;
}

function addOccurrenceMetricPolicy(container, questionId, defaults, occurrence = {}) {
  const row = document.createElement('fieldset');
  row.className = 'setup-metric-occurrence';
  const legend = document.createElement('legend');
  legend.textContent = 'Night or occurrence override';
  row.append(legend);
  const idLabel = document.createElement('label');
  idLabel.textContent = 'Occurrence name or ID';
  const idInput = document.createElement('input');
  idInput.name = `${questionId}__occurrence_id`;
  idInput.maxLength = 120;
  idInput.value = occurrence.occurrenceId || '';
  idLabel.append(idInput);
  row.append(idLabel);
  const primaryLabel = document.createElement('label');
  primaryLabel.textContent = 'Required scoring metric for this night';
  const primary = document.createElement('select');
  primary.name = `${questionId}__occurrence_primary`;
  for (const metric of METRIC_CATALOG.filter((item) => item.scoreEligible)) {
    const id = metric.id; const label = metric.label;
    const option = document.createElement('option'); option.value = id; option.textContent = label; primary.append(option);
  }
  primary.value = occurrence.primaryMetric || 'damage';
  primaryLabel.append(primary);
  row.append(primaryLabel);
  const list = document.createElement('div');
  list.className = 'setup-metric-policy-list';
  for (const metric of METRIC_CATALOG) {
    const metricRow = document.createElement('div');
    metricRow.className = 'setup-metric-row';
    appendText(metricRow, 'span', `${metric.label} · ${metric.sourceType === 'python_log' ? `log: ${metric.sourcePath}` : metric.evidence}`, 'setup-metric-label');
    const input = addMetricStatusControl(metricRow, questionId, metric, occurrence.overrides?.[metric.id] || '', { allowInherit: true });
    if (metric.id === primary.value) input.value = 'required';
    list.append(metricRow);
  }
  const updateOccurrencePrimary = () => {
    for (const control of list.querySelectorAll('[data-metric-id]')) {
      const selected = control.dataset.metricId === primary.value;
      if (selected) control.value = 'required';
      control.disabled = selected;
      control.closest('.setup-metric-row')?.classList.toggle('setup-metric-required-primary', selected);
    }
  };
  primary.addEventListener('change', updateOccurrencePrimary);
  updateOccurrencePrimary();
  row.append(list);
  const remove = document.createElement('button');
  remove.type = 'button'; remove.className = 'secondary'; remove.textContent = 'Remove this override';
  remove.addEventListener('click', () => row.remove());
  row.append(remove);
  container.append(row);
  return row;
}

function addMetricPolicyQuestion(fieldset, question, answer) {
  const policy = answer || {
    schemaVersion: 1, catalogVersion: METRIC_CATALOG_VERSION,
    scope: 'tournament_wide', defaultPrimaryMetric: 'damage',
    defaults: getDefaultMetricPolicyAnswers(), occurrences: [],
  };
  const controls = document.createElement('div');
  controls.className = 'setup-metric-policy';
  const setup = document.createElement('div');
  setup.className = 'setup-metric-policy-top';
  const scopeLabel = document.createElement('label');
  scopeLabel.textContent = 'Apply collection choices';
  const scope = document.createElement('select');
  scope.name = `${question.id}__scope`;
  for (const [id, label] of [['tournament_wide', 'Use one policy across the tournament'], ['per_occurrence_override', 'Use tournament defaults with named night overrides']]) {
    const option = document.createElement('option'); option.value = id; option.textContent = label; scope.append(option);
  }
  scope.value = policy.scope || 'tournament_wide';
  scopeLabel.append(scope);
  const primaryLabel = document.createElement('label');
  primaryLabel.textContent = 'Default scoring metric for non-final nights';
  const primary = document.createElement('select'); primary.name = `${question.id}__primary`;
  for (const metric of METRIC_CATALOG.filter((item) => item.scoreEligible)) {
    const id = metric.id; const label = metric.label;
    const option = document.createElement('option'); option.value = id; option.textContent = label; primary.append(option);
  }
  primary.value = policy.defaultPrimaryMetric || 'damage';
  primaryLabel.append(primary);
  setup.append(scopeLabel, primaryLabel);
  controls.append(setup);
  const groups = [
    ['python_log', 'Values with a candidate mapping in python.log'],
    ['participant_manual', 'Manual values supported by selected screenshot evidence'],
    ['python_log_unmapped', 'Other observed log fields (unverified optional candidates)'],
  ];
  const allMetricInputs = new Map();
  for (const [sourceType, title] of groups) {
    const group = document.createElement('section');
    group.className = 'setup-metric-group';
    appendText(group, 'h4', title);
    for (const metric of METRIC_CATALOG.filter((item) => sourceType === 'python_log_unmapped' ? item.mappingStatus === 'observed_key_unmapped' : item.sourceType === sourceType && item.mappingStatus !== 'observed_key_unmapped')) {
      const row = document.createElement('div'); row.className = 'setup-metric-row';
      appendText(row, 'span', `${metric.label} · ${metric.sourcePath || metric.evidence}${metric.scoreEligible ? ' · validated primary metric' : metric.mappingStatus === 'observed_key_unmapped' ? ' · unverified; collection does not authorize scoring' : ' · not a primary score input'}`, 'setup-metric-label');
      const input = addMetricStatusControl(row, question.id, metric, policy.defaults?.[metric.id] || metric.defaultPolicy);
      allMetricInputs.set(metric.id, input);
      group.append(row);
    }
    controls.append(group);
  }
  const primaryRequirementNote = document.createElement('p');
  primaryRequirementNote.className = 'help';
  primaryRequirementNote.textContent = 'The selected scoring metric must be Required. Damage remains the default; if another approved metric is selected, Damage may be Optional. Collected fields remain outside scoring unless their catalog entry is marked as an approved primary metric.';
  controls.append(primaryRequirementNote);
  const updateDefaultPrimary = () => {
    for (const [id, control] of allMetricInputs) {
      const selected = id === primary.value;
      if (selected) control.value = 'required';
      control.disabled = selected;
      control.closest('.setup-metric-row')?.classList.toggle('setup-metric-required-primary', selected);
    }
  };
  primary.addEventListener('change', updateDefaultPrimary);
  updateDefaultPrimary();
  const overrides = document.createElement('section');
  overrides.className = 'setup-metric-overrides';
  appendText(overrides, 'h4', 'Optional per-night overrides');
  appendText(overrides, 'p', 'Add a stable night name or ID for each scheduled occurrence whose required metric or collection choices differ. Unlisted nights inherit tournament defaults.', 'help');
  const rows = document.createElement('div'); rows.className = 'setup-metric-occurrences';
  for (const occurrence of policy.occurrences || []) addOccurrenceMetricPolicy(rows, question.id, policy.defaults || {}, occurrence);
  const add = document.createElement('button'); add.type = 'button'; add.className = 'secondary'; add.textContent = 'Add night override';
  add.addEventListener('click', () => addOccurrenceMetricPolicy(rows, question.id, policy.defaults || {}));
  overrides.append(rows, add);
  const setOverridesVisible = () => { overrides.hidden = scope.value !== 'per_occurrence_override'; };
  scope.addEventListener('change', setOverridesVisible); setOverridesVisible();
  controls.append(overrides);
  fieldset.append(controls);
}

export function renderQuestionnaireScreen(container, screen, catalog, answers = {}) {
  container.replaceChildren();
  appendText(container, 'h2', screen.title);
  const available = isBetaQuestionScreenAvailable(screen.id);
  appendText(container, 'p', available ? 'Beta · Available' : 'Not available in this beta', `beta-availability${available ? '' : ' beta-unavailable'}`);
  for (const question of screen.questions) {
    if (question.id === 'viewer_hosting_details') continue;
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'setup-question';
    const legend = document.createElement('legend');
    legend.append(document.createTextNode(question.prompt));
    if (question.required) appendText(legend, 'span', ' Required', 'required-marker');
    fieldset.append(legend);
    const answer = answers[question.id] ?? getQuestionnaireDefaultAnswer(question);
    if (question.answerType === 'metricPolicy') addMetricPolicyQuestion(fieldset, question, answer);
    addChoiceQuestion(fieldset, question, catalog, answer);
    addAnswerControl(fieldset, question, answer);
    if (!available) fieldset.querySelectorAll('input, select, textarea, button').forEach((control) => { control.disabled = true; });
    container.append(fieldset);
  }
}

const QUESTIONNAIRE_BUNDLE_DEFINITIONS = Object.freeze([
  { id: 'discovery', title: 'General Event Discovery', help: 'Choose the overall event shape first. These answers determine which detailed setup choices apply.', screens: ['general-discovery'], first: true },
  { id: 'schedule', title: 'Schedule and game format', help: 'Set the event calendar, number of nights, phases, games, rounds, and series format.', intro: 'This section establishes when the event happens and how matches are grouped. Save and return if dates or attendance are not final.', screens: ['calendar', 'season-structure', 'match-structure'] },
  { id: 'battle-rules', title: 'Battle rules, maps, and teams', help: 'Choose advancement, maps and modes, team setup, ship rules, and any selected Training Room or Race details.', intro: 'Next are the in-game rules: advancement, maps and modes, team composition, ship restrictions, and any selected Training Room or Race settings.', screens: ['advancement', 'maps-modes', 'teams-bots', 'ships-mods', 'training-room', 'race'] },
  { id: 'registration', title: 'Registration and eligibility', help: 'Choose who can join, how requests are approved, and how teams and participant roles are managed.', intro: 'This section determines who may enter, how eligibility is handled, and how the organizer manages the roster.', screens: ['registration-eligibility'] },
  { id: 'scoring-prizes', title: 'Scoring, metrics, coefficients, and prizes', help: 'Set the tournament score inputs, event-night scoring choices, neutral coefficient starting values, equation pool schedule, and optional side prizes.', intro: 'Choose scoring metrics, required evidence and manual values, coefficient settings, prize pools, and optional awards. Coefficients begin at one and stay neutral until changed.', screens: ['scoring-prizes', 'scoring-side-prizes', 'scoring-coefficients-damage', 'scoring-coefficients-kills', 'scoring-coefficients-race', 'scoring-coefficients-grand', 'scoring-coefficients-classWeights'] },
  { id: 'evidence', title: 'Evidence and appeals', help: 'Choose which files and result screens are required, whether requirements apply tournament-wide or vary by occurrence, and how disputes are handled.', intro: 'Set what participants must submit for each applicable game or night, how missing evidence is handled, and how corrections or appeals reach the organizer.', screens: ['evidence-requirements-screenshots', 'evidence-requirements-files', 'evidence-incidents'] },
  { id: 'communication', title: 'Communication and Participant Reader', help: 'Review publication and Reader delivery settings for your communication mode.', intro: 'Standings are read-only. Participants may submit evidence separately when enabled. Verify the external route before inviting live Readers. Signed updates can also be imported locally.', screens: ['discord-operations', 'streaming', 'publication', 'viewer-hosting', 'viewer-live-connection', 'viewer-direct-connection', 'viewer-direct-port-forward-steps', 'viewer-tunnel-connection', 'viewer-signed-updates'] },
  { id: 'final-review', title: 'Review the proposed tournament', help: 'Review the event-specific rules and generated participant information before approving this draft.', screens: ['final-review'], last: true },
]);

export function groupQuestionnaireScreens(screens = []) {
  const assigned = new Set();
  const bundles = [];
  for (const definition of QUESTIONNAIRE_BUNDLE_DEFINITIONS) {
    const members = screens.filter((screen) => definition.screens.includes(screen.id));
    if (!members.length) continue;
    for (const screen of members) assigned.add(screen.id);
    if (definition.intro && !definition.first) bundles.push(Object.freeze({
      id: `${definition.id}-intro`, type: 'intro', intro: definition.intro, title: definition.title,
      help: definition.help, screens: Object.freeze([]), comparison: definition.id === 'communication' ? Object.freeze([
        ['Signed update file', 'DWBOT creates a file the organizer can review and attach to the public tournament-information channel.'],
        ['Signed update text', 'DWBOT creates a compact signed block for the organizer to copy into the same channel. Participants paste it into their viewer.'],
      ]) : undefined,
    }));
    bundles.push(Object.freeze({ ...definition, id: `${definition.id}-content`, type: 'content', screens: Object.freeze(members) }));
  }
  // New catalog screens remain visible and actionable even before they receive a
  // hand-authored bundle, instead of disappearing from the first-run flow.
  const unassigned = screens.filter((screen) => !assigned.has(screen.id));
  if (unassigned.length) {
    const extra = Object.freeze({ id: 'additional-setup-content', type: 'content', title: 'Additional setup choices',
      help: 'These selected questions are also part of the setup and must be completed.', screens: Object.freeze(unassigned) });
    const finalIndex = bundles.findIndex((bundle) => bundle.last === true);
    bundles.splice(finalIndex < 0 ? bundles.length : finalIndex, 0, extra);
  }
  return Object.freeze(bundles);
}

export function renderQuestionnaireBundle(container, bundle, catalog, answers = {}) {
  container.replaceChildren();
  appendText(container, 'h2', bundle.title);
  if (bundle.type === 'intro') {
    appendText(container, 'p', bundle.intro, 'setup-intro-copy');
    if (bundle.comparison?.length) {
      const table = document.createElement('table'); table.className = 'setup-route-comparison';
      const head = document.createElement('thead'); const header = document.createElement('tr');
      appendText(header, 'th', 'Communication method'); appendText(header, 'th', 'What it means');
      head.append(header); table.append(head);
      const body = document.createElement('tbody');
      for (const [method, summary] of bundle.comparison) { const row = document.createElement('tr'); appendText(row, 'th', method); appendText(row, 'td', summary); body.append(row); }
      table.append(body); container.append(table);
    }
    return;
  }
  appendText(container, 'p', bundle.help, 'help');
  for (const screen of bundle.screens) {
    const section = document.createElement('section');
    section.className = 'setup-bundled-screen';
    section.dataset.questionnaireScreenId = screen.id;
    const heading = appendText(section, 'h3', screen.title);
    const available = isBetaQuestionScreenAvailable(screen.id);
    appendText(heading, 'span', available ? 'Beta · Available' : 'Not available in this beta', `beta-availability${available ? '' : ' beta-unavailable'}`);
    const rendered = document.createElement('div');
    renderQuestionnaireScreen(rendered, screen, catalog, answers);
    for (const child of [...rendered.children]) {
      if (child.matches('h2, .eyebrow')) continue;
      section.append(child);
    }
    container.append(section);
  }
}

export function collectQuestionnaireBundleAnswers(container, bundle) {
  const values = {};
  const errors = [];
  for (const screen of bundle.screens) {
    const scope = container.querySelector(`[data-questionnaire-screen-id="${CSS.escape(screen.id)}"]`);
    if (!scope) { errors.push({ screenId: screen.id, message: `The ${screen.title} section could not be read. Reopen this setup step and try again.` }); continue; }
    const result = collectQuestionnaireScreenAnswers(scope, screen);
    Object.assign(values, result.values);
    errors.push(...result.errors);
  }
  return Object.freeze({ values: Object.freeze(values), errors: Object.freeze(errors) });
}

export function collectQuestionnaireScreenAnswers(container, screen) {
  const values = {};
  const errors = [];
  for (const question of screen.questions) {
    if (question.id === 'viewer_hosting_details') continue;
    if (question.answerType === 'metricPolicy') {
      const defaults = {};
      for (const metric of METRIC_CATALOG) {
        const control = container.querySelector(`[name="${CSS.escape(question.id)}__metric__${CSS.escape(metric.id)}"]`);
        if (!control) { errors.push({ questionId: question.id, message: `Choose a collection status for ${metric.label}.` }); continue; }
        defaults[metric.id] = control.value;
      }
      const primary = container.querySelector(`[name="${CSS.escape(question.id)}__primary"]`)?.value;
      if (defaults[primary] !== 'required') errors.push({ questionId: question.id, message: 'The selected default scoring metric must be Required.' });
      const scope = container.querySelector(`[name="${CSS.escape(question.id)}__scope"]`)?.value;
      const occurrences = [];
      if (scope === 'per_occurrence_override') {
        const seen = new Set();
        for (const row of container.querySelectorAll('.setup-metric-occurrence')) {
          const occurrenceId = row.querySelector('[name$="__occurrence_id"]')?.value.trim();
          const occurrencePrimary = row.querySelector('[name$="__occurrence_primary"]')?.value;
          if (!occurrenceId || seen.has(occurrenceId)) { errors.push({ questionId: question.id, message: 'Each night override needs a unique occurrence name or ID.' }); continue; }
          seen.add(occurrenceId);
          const overrides = {};
          for (const control of row.querySelectorAll('[data-metric-id]')) if (control.value) overrides[control.dataset.metricId] = control.value;
          if (overrides[occurrencePrimary] !== 'required' && defaults[occurrencePrimary] !== 'required') overrides[occurrencePrimary] = 'required';
          occurrences.push({ occurrenceId, primaryMetric: occurrencePrimary, overrides });
        }
      }
      if (errors.some((item) => item.questionId === question.id)) continue;
      values[question.id] = { schemaVersion: 1, catalogVersion: METRIC_CATALOG_VERSION, scope, defaultPrimaryMetric: primary, defaults, occurrences };
      continue;
    }
    if (question.answerType === 'choice') {
      const selected = container.querySelector(`input[name="${CSS.escape(question.id)}"]:checked`);
      if (!selected) continue;
      const option = question.options.find((item) => item.id === selected.value);
      const detail = container.querySelector(`[name="${CSS.escape(question.id)}__detail__${CSS.escape(selected.value)}"]`)?.value.trim();
      if (option.requiresDetail && !detail) { errors.push({ questionId: question.id, message: `Add details for “${option.label}”.` }); continue; }
      values[question.id] = { choiceId: option.id, ...(detail ? { detail } : {}) };
      continue;
    }
    if (question.answerType === 'multi') {
      const selected = [...container.querySelectorAll(`input[name="${CSS.escape(question.id)}"]:checked`)];
      if (!selected.length) continue;
      const choices = [];
      let invalid = false;
      for (const input of selected) {
        const option = question.options.find((item) => item.id === input.value);
        const detail = container.querySelector(`[name="${CSS.escape(question.id)}__detail__${CSS.escape(option.id)}"]`)?.value.trim();
        if (option.requiresDetail && !detail) { errors.push({ questionId: question.id, message: `Add details for “${option.label}”.` }); invalid = true; continue; }
        choices.push({ choiceId: option.id, ...(detail ? { detail } : {}) });
      }
      if (!invalid && choices.length) values[question.id] = choices;
      continue;
    }
    if (question.answerType === 'boolean') {
      const selected = container.querySelector(`input[name="${CSS.escape(question.id)}"]:checked`);
      if (selected) values[question.id] = selected.value === 'true';
      continue;
    }
    const input = container.querySelector(`[name="${CSS.escape(question.id)}"]`);
    if (!input || input.value.trim() === '') continue;
    if (question.answerType === 'number') {
      const value = Number(input.value);
      if (!Number.isFinite(value)) { errors.push({ questionId: question.id, message: 'Enter a valid number.' }); continue; }
      values[question.id] = value;
    } else values[question.id] = input.value.trim();
  }
  return Object.freeze({ values: Object.freeze(values), errors: Object.freeze(errors) });
}

export function pruneQuestionnaireAnswers(answers, screens) {
  const activeIds = new Set(screens.flatMap((screen) => screen.questions.map((question) => question.id)));
  return Object.fromEntries(Object.entries(answers).filter(([id]) => activeIds.has(id)));
}

export function firstIncompleteScreenIndex(screens, evaluation) {
  const missing = new Set(evaluation?.missingQuestionIds || []);
  const index = screens.findIndex((screen) => screen.questions.some((question) => missing.has(question.id)));
  return index < 0 ? Math.max(0, screens.length - 1) : index;
}

export function renderQuestionnaireReview(container, catalog, answers, screens) {
  container.replaceChildren();
  for (const screen of screens) {
    const group = document.createElement('section');
    group.className = 'setup-review-group';
    appendText(group, 'h3', screen.title);
    for (const question of screen.questions) {
      if (question.id === 'viewer_hosting_details') continue;
      if (answers[question.id] === undefined) continue;
      const item = document.createElement('div');
      item.className = 'setup-review-answer';
      appendText(item, 'strong', question.prompt);
      const answer = answers[question.id];
      let display = '';
      if (question.answerType === 'metricPolicy') {
        const policy = answer;
        const statuses = METRIC_POLICY_STATUSES.map(([status, label]) => `${label}: ${METRIC_CATALOG.filter((metric) => policy.defaults?.[metric.id] === status).map((metric) => metric.label).join(', ') || 'none'}`);
        display = `Default primary: ${policy.defaultPrimaryMetric}; scope: ${policy.scope}; ${statuses.join('; ')}. These are draft collection choices, not proof that each metric is supported for scoring or live collection.`;
        if (policy.occurrences?.length) display += ` Night overrides: ${policy.occurrences.map((item) => {
          const changed = Object.entries(item.overrides || {}).map(([id, status]) => `${METRIC_CATALOG.find((metric) => metric.id === id)?.label || id}=${status}`);
          return `${item.occurrenceId} (primary ${item.primaryMetric}; ${changed.join(', ') || 'uses defaults'})`;
        }).join('; ')}.`;
      }
      else if (question.answerType === 'choice') {
        const option = question.options.find((candidate) => candidate.id === answer.choiceId);
        display = `${option?.label || answer.choiceId}${answer.detail ? ` — ${answer.detail}` : ''}`;
      } else if (question.answerType === 'multi') {
        display = answer.map((selected) => {
          const option = question.options.find((candidate) => candidate.id === selected.choiceId);
          return `${option?.label || selected.choiceId}${selected.detail ? ` — ${selected.detail}` : ''}`;
        }).join('; ');
      } else if (question.answerType === 'boolean') display = answer ? 'Yes' : 'No';
      else display = String(answer);
      appendText(item, 'p', display);
      group.append(item);
    }
    container.append(group);
  }
}

function choiceLabels(catalog, questionId, ids) {
  const question = catalog.screens.flatMap((screen) => screen.questions).find((item) => item.id === questionId);
  if (!question) return [];
  return ids.map((id) => question.options.find((option) => option.id === id)?.label || id);
}

function renderRuleEdition(container, edition, compact = false) {
  const details = document.createElement('details');
  details.className = 'setup-review-group setup-generated-edition';
  details.open = !compact;
  const summary = document.createElement('summary');
  summary.textContent = edition.title + ' — ' + edition.status;
  details.append(summary);
  appendText(details, 'p', edition.audience === 'participant'
    ? 'Participant edition. This is a draft of the selected event rules. It supplements the General Tournament Rule Set and is not approved for publication.'
    : 'Administrator edition. This local draft includes the answered setup topics and decisions to review before approval.',
  'help');
  if (!edition.sections.length) appendText(details, 'p', 'No event-rule answers have been saved yet.', 'help');
  const list = document.createElement('ol');
  for (const section of edition.sections) {
    const item = document.createElement('li');
    item.className = 'setup-generated-rule';
    appendText(item, 'strong', section.title);
    appendText(item, 'p', section.ruleStatement || section.text || section.answer);
    if (edition.audience === 'administrator') appendText(item, 'small', 'Questionnaire prompt: ' + section.prompt, 'help');
    list.append(item);
  }
  details.append(list);
  if (edition.guidance) appendText(details, 'p', edition.guidance, 'setup-guidance');
  container.append(details);
}

export function renderQuestionnaireDerivedArtifacts(container, artifacts, catalog, administrator, reviewState = null) {
  container.replaceChildren();
  if (!artifacts?.rulePackage || !artifacts?.participantViewManifest) {
    appendText(container, 'p', 'Complete the required answers to preview the rules and public tournament information.', 'help');
    return;
  }

  const rulePackage = artifacts.rulePackage;
  appendText(container, 'h3', reviewState?.status === 'approved_for_prerequisites'
    ? 'Tournament rules approved'
    : 'Review tournament rules');
  appendText(container, 'p', 'General Tournament Rule Set: ' + (['identified', 'user_designated_current_tournament_rule_source'].includes(rulePackage.generalRuleSet.status)
    ? rulePackage.generalRuleSet.title + ' ' + rulePackage.generalRuleSet.version
    : 'Governing version not selected; event-specific rules do not replace general rules.'), 'status-box');

  if (rulePackage.blockers.length) {
    const blockerList = document.createElement('ul');
    for (const blocker of rulePackage.blockers) {
      let label;
      if (blocker.questionId) {
        const question = catalog.screens.flatMap((screen) => screen.questions).find((item) => item.id === blocker.questionId);
        const option = blocker.choiceId && question?.options?.find((item) => item.id === blocker.choiceId);
        label = question
          ? blocker.choiceId
            ? `Review “${option?.label || 'the selected option'}” for: ${question.prompt}`
            : `Complete: ${question.prompt}`
          : 'Complete the remaining organizer choice.';
      }
      else if (blocker.code === 'general_rule_set_unresolved') label = 'Identify the governing General Tournament Rule Set document/version and applicable clauses.';
      else if (blocker.code === 'source_rule_catalog_unresolved') label = 'Complete the administrator rule review before publishing the event materials.';
      else label = typeof blocker.message === 'string' && blocker.message.trim()
        ? blocker.message
        : 'Resolve the remaining setup requirement, then refresh this review.';
      appendText(blockerList, 'li', label);
    }
    container.append(blockerList);
  }

  renderRuleEdition(container, rulePackage.participantEdition, true);
  renderRuleEdition(container, rulePackage.administratorEdition, true);

  const manifest = artifacts.participantViewManifest;
  appendText(container, 'h3', 'Public tournament information');
  appendText(container, 'p', manifest.participantReaderEnabled
      ? 'These selections apply to the Participant Reader and Discord information channel.'
    : 'These selections apply to the Discord information channel.',
  'help');
  const pageLabels = choiceLabels(catalog, 'participant_view_pages', manifest.pageIds);
  const fieldLabels = choiceLabels(catalog, 'participant_public_fields', manifest.publicFieldIds);
  appendText(container, 'strong', 'Pages');
  appendText(container, 'p', pageLabels.length ? pageLabels.join(' · ') : 'No pages selected.');
  appendText(container, 'strong', 'Public fields');
  appendText(container, 'p', fieldLabels.length ? fieldLabels.join(' · ') : 'No public fields selected.');
  if (manifest.participantReaderEnabled) {
    appendText(container, 'strong', 'Participant Reader updates');
    const methodLabels = choiceLabels(catalog, 'participant_viewer_sync_methods', manifest.deliveryMethods || []);
    appendText(container, 'p', methodLabels.length ? methodLabels.join(' · ') : 'No update method selected.');
    if (manifest.routeMigrationRequired) appendText(container, 'p', 'This saved setup needs a short review before it can use the current beta update method. Earlier setup history remains saved.', 'notice');
    if (manifest.signedUpdateFormats?.length) {
      const formats = choiceLabels(catalog, 'signed_update_formats', manifest.signedUpdateFormats);
      appendText(container, 'p', 'Signed update formats: ' + (formats.length ? formats.join(' · ') : 'No format selected.'), 'setup-guidance');
    }
    appendText(container, 'p', manifest.deliveryMethods?.includes('live_gateway')
      ? 'Verify the participant gateway before sending private, one-use invitations.'
      : 'Review each signed update before sharing. Use the public tournament-information channel only when Discord publication is enabled.', 'setup-guidance');
  }
  appendText(container, 'p', reviewState?.status === 'approved_for_prerequisites'
    ? 'Continue with the required setup checks before publishing.'
    : 'Approve the rules and public information to continue.', 'help');
  const record = document.createElement('details');
  appendText(record, 'summary', 'Review record details');
  appendText(record, 'p', 'Configuration ' + rulePackage.eventConfigVersion + ' · Questionnaire ' + rulePackage.questionnaireRegistryVersion, 'help');
  if (administrator?.identity) appendText(record, 'p', 'Windows account · ' + administrator.identity, 'help');
  container.append(record);
}

