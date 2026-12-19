import test from 'node:test';
import assert from 'node:assert/strict';
import { createPilotSetup, getPilotIssues, projectPilotSetup } from '../src/domain/pilot-setup.js';
import { QUESTIONNAIRE_CATALOG } from '../src/setup/tournament-questionnaire.js';
import { buildQuestionnaireDerivedArtifacts } from '../src/domain/questionnaire-derived-artifacts.js';
import { METRIC_CATALOG, scoringFormulaKindForMetric } from '../src/scoring/metric-catalog.js';

const now = '2026-11-23T16:30:00.000Z';
const makeDraft = () => createPilotSetup(now, null, null, null, 'UTC');
const project = draft => projectPilotSetup(draft, QUESTIONNAIRE_CATALOG, now, { discordEnabled:false });

test('one-night setup projects every supported primary into its saved workbook profile and excludes restricted inputs', () => {
  for (const metric of METRIC_CATALOG) {
    const draft = makeDraft();
    Object.assign(draft, {metric:metric.id, pool:1234, multiplier:1.75, tierPower:1.25});
    draft.evidence.python_log = 'optional';
    const issues = getPilotIssues(draft, now);
    if (!metric.scoreEligible) {
      assert.ok(issues.some(item => item.field === 'metric'), metric.id);
      continue;
    }
    assert.deepEqual(issues, [], metric.id);
    const { answers, evaluation } = project(draft);
    assert.equal(evaluation.status, 'complete_for_host_review', metric.id);
    const {rulePackage} = buildQuestionnaireDerivedArtifacts({answers, catalog:QUESTIONNAIRE_CATALOG, eventConfigVersion:'pilot.r1', generatedAt:now});
    const formula = scoringFormulaKindForMetric(metric.id);
    assert.equal(rulePackage.metricCollectionPolicy.defaultPrimaryMetric, metric.id);
    assert.equal(rulePackage.metricCollectionPolicy.defaults[metric.id], 'required');
    assert.deepEqual(rulePackage.scoreFieldPolicy.requiredCoreFields, [metric.id==='base_xp'?'xp':metric.sourceType==='participant_manual'?'result':metric.id]);
    for (const key of ['pool','multiplier','tierPower']) assert.equal(answers['score_'+formula+'_'+key],draft[key]);
    const restored = createPilotSetup(now,null,{revision:1,answers},null,'UTC');
    assert.equal(restored.metric,metric.id);
    assert.equal(restored.pool,1234);
    assert.equal(restored.multiplier,1.75);
    if (formula !== metric.id) assert.equal(Object.hasOwn(answers,'score_'+metric.id+'_pool'),false);
  }
});

test('a manual primary never silently waives a required local measurement or restores a removed Damage requirement', () => {
  const draft = makeDraft();
  draft.metric = 'spotting_damage';
  assert.ok(getPilotIssues(draft,now).some(i=>i.field==='python_log'));
  draft.perGameEvidence = true;
  draft.gameEvidence.python_log = 'optional';
  draft.requiredMetrics = ['kills','fires'];
  const projection = project(draft);
  assert.deepEqual(getPilotIssues(draft,now), []);
  const policy = projection.answers.metric_collection_policy;
  assert.equal(policy.defaults.damage,'optional');
  for (const id of ['kills','fires','spotting_damage']) assert.equal(policy.defaults[id],'required');
  assert.deepEqual(projection.answers.required_score_fields,[{choiceId:'kills'}]);
  assert.equal(projection.answers.evidence_requirement_python_log.choiceId,'required');
  assert.equal(projection.answers.evidence_policy_scope.choiceId,'per_occurrence_override');
});
