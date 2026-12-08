import { getQuestionnaireScreens } from '../../src/setup/tournament-questionnaire.js';
import { METRIC_CATALOG_VERSION, getDefaultMetricPolicyAnswers } from '../../src/scoring/metric-catalog.js';

// Synthetic test choices only, derived from the existing organizer setup fixtures.
export function completeOrganizerAnswers(overrides = {}) {
  const answers = { event_shape:{choiceId:'one_night_pilot'}, schedule_pattern:{choiceId:'single_date'},
    phase_profile:{choiceId:'pilot_only'}, timezone:'America/New_York', expected_scale:'12 synthetic players',
    uses_training_room:{choiceId:'no'}, includes_race:{choiceId:'no'}, streaming_enabled:{choiceId:'no'},
    wants_participant_viewer:{choiceId:'no'}, side_prizes_enabled:{choiceId:'no'} };
  Object.assign(answers, overrides);
  if (answers.wants_participant_viewer?.choiceId === 'yes' && answers.participant_viewer_sync_methods === undefined) {
    answers.participant_viewer_sync_methods = [{ choiceId: 'signed_update' }];
  }
  for(let pass=0;pass<12;pass++) {
    let added=0;
    for(const screen of getQuestionnaireScreens(answers)) for(const q of screen.questions) {
      if(answers[q.id]!==undefined)continue;
      if(q.answerType==='choice'||q.answerType==='multi') {
        const option=q.options.find(o=>!/conflict|unapproved/i.test(o.status)&&!o.requiresDetail)||q.options.find(o=>!/conflict|unapproved/i.test(o.status))||q.options[0];
        const value={choiceId:option.id,...(option.requiresDetail?{detail:'Synthetic host detail'}:{})};
        answers[q.id]=q.answerType==='choice'?value:[value];
      } else if(q.answerType==='metricPolicy') answers[q.id]={schemaVersion:1,catalogVersion:METRIC_CATALOG_VERSION,scope:'tournament_wide',defaultPrimaryMetric:'damage',defaults:{...getDefaultMetricPolicyAnswers()},occurrences:[]};
      else if(q.answerType==='boolean')answers[q.id]=true;
      else if(q.answerType==='text')answers[q.id]='Synthetic answer for '+q.id;
      added++;
    }
    if(!added)break;
  }
  answers.rule_summary_reviewed=true;
  return answers;
}
