import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateQuestionnaireAnswers } from '../src/setup/tournament-questionnaire.js';
import { METRIC_CATALOG, isSupportedPrimaryMetric } from '../src/scoring/metric-catalog.js';
import { completeOrganizerAnswers } from './fixtures/complete-organizer-answers.js';

test('every supported primary metric can be selected with Damage optional when another primary is required',()=>{
 for(const metric of METRIC_CATALOG.filter(m=>isSupportedPrimaryMetric(m.id))){
  const answers=completeOrganizerAnswers();const policy=answers.metric_collection_policy;
  policy.defaultPrimaryMetric=metric.id;policy.defaults.damage=metric.id==='damage'?'required':'optional';policy.defaults[metric.id]='required';
  assert.deepEqual(evaluateQuestionnaireAnswers(answers).invalidAnswers,[],metric.id);
 }
});

test('the selected primary still cannot be optional or uncollected',()=>{
 for(const status of ['optional','not_collected']){
  const answers=completeOrganizerAnswers();answers.metric_collection_policy.defaultPrimaryMetric='kills';answers.metric_collection_policy.defaults.kills=status;
  assert.ok(evaluateQuestionnaireAnswers(answers).invalidAnswers.some(item=>item.questionId==='metric_collection_policy'));
 }
});
