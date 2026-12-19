import { createFourNightSchedule, FOUR_NIGHT_BETA_FORMAT, nightMetricInputs, workbookSlots } from './four-night-beta.js';
import { createPilotStarterAnswers, getPilotStarterEventTimes } from './pilot-starter-defaults.js';
import { isBetaQuestionOptionAvailable } from './beta-availability.js';
import { isPublicViewSelectionSupported } from './public-view-capabilities.js';
import { getQuestionnaireScreens, evaluateQuestionnaireAnswers } from './tournament-questionnaire-evaluator.js';
import { METRIC_CATALOG, SINGLE_METRIC_PRIMARY_IDS, isSupportedPrimaryMetric, logScoreSourcePath, scoringFormulaKindForMetric } from '../scoring/metric-catalog.js';

export const PILOT_SCORE_METRICS = Object.freeze(METRIC_CATALOG.filter(metric=>metric.scoreEligible));
const coreMetricFields = new Map([['damage','damage'],['kills','kills'],['base_xp','xp']]);
export function pilotMetricLabel(id) {
  const item=PILOT_SCORE_METRICS.find(metric=>metric.id===id);
  if(!item) return 'Choose a scoring metric';
  if(id==='damage') return 'Damage';
  if(id==='kills') return 'Kills';
  return item.label+' ('+item.unit.replaceAll('_',' ')+')';
}
export function pilotNightLabel(night) {
  if(night.scoreKind==='race')return 'Race';
  const inputs=nightMetricInputs(night);
  if(night.scoreKind==='grand')return inputs.damage==='damage' && inputs.kills==='kills'
    ? 'Grand YOLO' : 'Grand YOLO · '+pilotMetricLabel(inputs.damage)+' + '+pilotMetricLabel(inputs.kills)+' + time (seconds)';
  return pilotMetricLabel(inputs[night.scoreKind]);
}

const choice = (choiceId, detail) => detail ? { choiceId, detail } : { choiceId };
export const EVIDENCE = [['python_log','Score from local log'], ['personal_score','Personal Score'], ['team_score','Team Score'],
  ['detailed_report','Detailed Report'], ['credits_xp','Credits and XP']];
export const EXTRA_QUESTIONS = {
  'teams': ['registration_method'],
  'battle': ['ban_categories', 'ship_eligibility', 'allowed_mods', 'lineup_visibility'],
  'scoring': ['optional_manual_screenshot_metrics', 'required_score_fields'],
  'evidence': ['evidence_appeal_window', 'participant_python_log_retention', 'no_show_restart_faults'],
  'discord': ['participant_view_pages', 'participant_public_fields', 'signed_update_formats', 'signed_update_publish_location'],
};
export const PILOT_EXTRA_IDS = new Set(Object.values(EXTRA_QUESTIONS).flat());
export const READER_QUESTIONS = new Set(['signed_update_formats','signed_update_publish_location']);
export const KNOWN_MAPS = ['Estuary','Big Race','Fault Line','New Dawn','Neighbors','Two Brothers'];
export const MODES = ['Standard Battle','Domination'];
export const CHANNELS = ['tournament-information','tournament-chat','tournament-help','admin-operations','replay-intake'];
export function pilotDetailDefault(key, optionId) {
  if (key === 'registration_method') return 'Register with the organizer in Discord before check-in closes.';
  if (key === 'lineup_visibility') return 'Share assigned teams in Discord five minutes before the match.';
  if (key === 'ban_categories') {
    return optionId === 'host_defined'
      ? 'The organizer will announce any additional ship bans before check-in.'
      : 'Apply this ship restriction to both teams.';
  }
  return '';
}
export function pilotOptionAvailable(key,option) {
  if(!isBetaQuestionOptionAvailable(key,option)||!isPublicViewSelectionSupported(key,option.id))return false;
  if(key==='registration_method')return ['one_time_registration','show_up','host_defined'].includes(option.id);
  if(key==='lineup_visibility')return option.id==='host_defined';
  if(key==='evidence_appeal_window'||key==='participant_python_log_retention')return option.id!=='custom';
  if(key==='participant_view_pages')return option.id!=='awards';
  if(key==='participant_public_fields')return option.id!=='public_award_details';
  return true;
}
const id = /^\d{17,24}$/;
const text = (v, max) => typeof v === 'string' && v.trim() && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
export function localDateTime(iso, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year:'numeric', month:'2-digit',
    day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).formatToParts(new Date(iso)).map(p => [p.type,p.value]));
  return parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute;
}
export function utcFromLocal(value, zone) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value || '')) return null;
  const desired = Date.parse(value+'Z');
  try {
    // Look at offsets on both sides of the date. The earlier instant wins during a repeated hour.
    const candidates = [-24,0,24].map(hours => {
      const probe = desired+hours*3600000;
      return new Date(desired-(Date.parse(localDateTime(probe,zone)+'Z')-probe)).toISOString();
    });
    return candidates.filter(iso => localDateTime(iso,zone) === value).sort()[0] || null;
  } catch { return null; }
}
export function starterRoster(size = 4) {
  return ['Blue','Gold'].flatMap(team => Array.from({length:size}, (_,i) =>
    ({ slot: team+'-'+(i+1), name: 'Sample '+team+' '+String(i+1).padStart(2,'0'), team, captain:i===0, participantId:'', sample:true })));
}
export function createPilotSetup(now, workspace, older, priorDraftEvent, defaultTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', applicationDefaults = {}) {
  const times = getPilotStarterEventTimes(new Date(now));
  const old = older?.answers || {};
  const priorMetric=isSupportedPrimaryMetric(old.metric_collection_policy?.defaultPrimaryMetric)?old.metric_collection_policy.defaultPrimaryMetric:'damage';
  const priorScoring=Object.fromEntries(SINGLE_METRIC_PRIMARY_IDS.map(metric=>{
    const prefix='score_'+scoringFormulaKindForMetric(metric)+'_';
    return [metric,{
      pool:Number.isInteger(old[prefix+'pool'])&&old[prefix+'pool']>0?old[prefix+'pool']:1000,
      multiplier:typeof old[prefix+'multiplier']==='number'?old[prefix+'multiplier']:1,
      tierPower:typeof old[prefix+'tierPower']==='number'?old[prefix+'tierPower']:1,
    }];
  }));
  const entries = Object.fromEntries(Object.entries(old).filter(([key]) => PILOT_EXTRA_IDS.has(key)));
  const signedUpdateFormats=Array.isArray(applicationDefaults.signedUpdateFormats)&&applicationDefaults.signedUpdateFormats.length
    ? [...applicationDefaults.signedUpdateFormats] : ['signed_file','signed_text'];
  const savedFormats=(entries.signed_update_formats||[]).map(item=>item?.choiceId).filter(Boolean);
  const signedUpdateFormatsOverridden=Object.hasOwn(entries,'signed_update_formats') &&
    JSON.stringify([...savedFormats].sort())!==JSON.stringify([...signedUpdateFormats].sort());
  const signedUpdateLocationOverridden=Object.hasOwn(entries,'signed_update_publish_location') &&
    entries.signed_update_publish_location?.choiceId!==(applicationDefaults.signedUpdatePublishLocation||'public_information_channel');
  if(!Object.hasOwn(entries,'signed_update_formats')) entries.signed_update_formats=signedUpdateFormats.map(choiceId=>({choiceId}));
  if(!Object.hasOwn(entries,'signed_update_publish_location')) entries.signed_update_publish_location={
    choiceId:applicationDefaults.signedUpdatePublishLocation||'public_information_channel'};
  if (!Object.hasOwn(entries,'participant_python_log_retention') && applicationDefaults.retention) entries.participant_python_log_retention=choice(applicationDefaults.retention);
  const timezone = typeof old.timezone === 'string' && utcFromLocal(times.start,old.timezone) ? old.timezone : defaultTimezone;
  const priorStart=Date.parse(priorDraftEvent?.startsAt);
  const start=priorStart > Date.parse(now) ? priorDraftEvent.startsAt : times.startsAt;
  const displayTime=localDateTime(start,timezone);
  const duration=(Date.parse(priorDraftEvent?.endsAt)-priorStart)/60000;
  return {
    name:priorDraftEvent?.name||'YOLO Pilot', rulebook:'pilot', date:displayTime.slice(0,10),
    time:displayTime.slice(11), timezone,
    preparedStart:start, windowMinutes:Number.isInteger(duration)&&duration>=20&&duration<=1440?duration:120, duration:20, gameOffset:0, perGameEvidence:false, map:'Estuary', mode:'Standard Battle', teamSize:4, reserves:2, checkIn:15,
    roster:starterRoster(), training:old.uses_training_room?.choiceId!=='no', room:'YOLO Pilot', roomInstructions:'Join your assigned side and wait for the organizer.',
    bans:Array.isArray(old.ban_categories)&&old.ban_categories.some(item=>item.choiceId!=='no_additional_bans'),
    metric:priorMetric, ...priorScoring[priorMetric], weights:['Destroyer','Cruiser','Battleship'].map(c=>old['score_class_'+c]??1),
    metricSettings:priorScoring,
    requiredMetrics:SINGLE_METRIC_PRIMARY_IDS.filter(id=>id!==priorMetric && old.metric_collection_policy?.defaults?.[id]==='required'),
    evidence:Object.fromEntries(EVIDENCE.map(([key])=>[key,old['evidence_requirement_'+key]?.choiceId??applicationDefaults.evidence?.[key]??(key==='python_log'?'required':'optional')])),
    gameEvidence:{}, reader:typeof applicationDefaults.reader==='boolean'?applicationDefaults.reader:old.wants_participant_viewer?.choiceId !== 'no',
    publish:typeof applicationDefaults.publish==='boolean'?applicationDefaults.publish:true,
    applicationDefaults:{timezone,publish:typeof applicationDefaults.publish==='boolean'?applicationDefaults.publish:true,
      reader:typeof applicationDefaults.reader==='boolean'?applicationDefaults.reader:old.wants_participant_viewer?.choiceId !== 'no',
      signedUpdateFormats,signedUpdatePublishLocation:applicationDefaults.signedUpdatePublishLocation||'public_information_channel',
      workspaceGuildId:workspace?.guildId||null},
    applicationDefaultOverrides:{signed_update_formats:signedUpdateFormatsOverridden,
      signed_update_publish_location:signedUpdateLocationOverridden},
    discord:{ server:workspace?.guildId || '', owner:workspace?.ownerDiscordUserId || '', category:workspace?.categoryName || 'DWBOT Tournament',
      adminRoles:workspace?.roles?.filter(r=>r.kind==='administrator').map(r=>r.roleId).join(', ') || '',
      playerRoles:workspace?.roles?.filter(r=>r.kind==='participant').map(r=>r.roleId).join(', ') || '' },
    extra:entries, legacy: older ? { revision:older.revision, answers:old, acknowledged:false } : null,
  };
}
export function discordTarget(draft) {
  const {server,owner,category,adminRoles,playerRoles} = draft.discord;
  const roles = value => [...new Set(value.split(',').map(s=>s.trim()).filter(Boolean))];
  const numeric = id.test(server.trim());
  return {guildId:numeric ? server.trim():'', guildName:numeric ? '':server.trim(), existingChannelId:'',
    ownerUserId:owner.trim(), categoryName:category.trim(), administratorRoleIds:roles(adminRoles), participantRoleIds:roles(playerRoles),
    includeReplayIntake:true, enableReplayRelay:false, enableParticipantCommands:true, confirmCreate:true};
}
export function resolvePilotStart(d) {
  const input=d.date+'T'+d.time;
  const parsed=utcFromLocal(input,d.timezone);
  return parsed && d.preparedStart && localDateTime(d.preparedStart,d.timezone)===input ? d.preparedStart : parsed;
}
export function getPilotIssues(d, now) {
  const issues=[];
  const need=(ok,field,label)=>{if(!ok)issues.push({field,label});};
  const bounded=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
  need(text(d.name,160),'name','Enter tournament name');
  const startsAt=resolvePilotStart(d);
  need(Boolean(startsAt),'time','Choose a valid start time');
  if(startsAt) need(Date.parse(startsAt)>=Date.parse(now)-60000,'time','Choose a new start time');
  need(bounded(d.windowMinutes,20,1440),'windowMinutes','Set event length');
  need(bounded(d.duration,1,60)&&d.duration+d.gameOffset<=d.windowMinutes,'duration','Set match duration within the event');
  need(bounded(d.gameOffset,0,d.windowMinutes-d.duration),'gameOffset','Set first-game start within the event');
  need(text(d.map,100),'map','Choose a map');
  need(MODES.includes(d.mode),'mode','Choose battle mode');
  need(bounded(d.teamSize,1,12),'teamSize','Set team size');
  need(bounded(d.reserves,0,24),'reserves','Set reserve capacity');
  need(bounded(d.checkIn,0,120),'checkIn','Set check-in time');
  need(d.roster.filter(r=>r.team==='Blue').length===d.teamSize && d.roster.filter(r=>r.team==='Gold').length===d.teamSize &&
    new Set(d.roster.map(r=>r.slot)).size===d.roster.length && new Set(d.roster.filter(r=>r.participantId).map(r=>r.participantId)).size===d.roster.filter(r=>r.participantId).length &&
    d.roster.every(r=>text(r.name,120)) && ['Blue','Gold'].every(team=>d.roster.filter(r=>r.team===team&&r.captain).length<=1),'roster','Complete the roster');
  if(d.training) need(text(d.room,100)&&text(d.roomInstructions,1000),'room','Complete Training Room details');
  need(EVIDENCE.some(([key])=>['required','optional'].includes(d.evidence?.[key])),'evidence','Select at least one evidence type');
  const single=d.format!==FOUR_NIGHT_BETA_FORMAT;
  need(single?isSupportedPrimaryMetric(d.metric):['damage','kills'].includes(d.metric),'metric','Choose a scoring metric');
  if(single && isSupportedPrimaryMetric(d.metric) && !logScoreSourcePath(d.metric)) {
    const override=d.perGameEvidence && d.gameEvidence?.python_log;
    need((override||d.evidence?.python_log)!=='required',d.perGameEvidence?'game-python_log':d.applicationEvidencePolicyLocked?'perGameEvidence':'python_log',
      'This metric needs manual entry. Choose Damage or Kills, or explicitly make the local log measurement optional in Evidence.');
  }
  need(bounded(d.pool,1,1000000),'pool','Set calculation pool');
  need([d.multiplier,d.tierPower,...d.weights].every(x=>typeof x==='number' && Number.isFinite(x)&&x>=0.1&&x<=5),'multiplier','Set scoring coefficients');
  // The final setup acceptance includes earlier saved choices.
  return issues;
}
export function resolveFourNightSetup(draft, now) {
  if (draft.format !== FOUR_NIGHT_BETA_FORMAT) return { nights: [], issues: [] };
  const issues = [];
  let previousEnd = null;
  const dates=new Set();
  const nights = createFourNightSchedule(draft, draft.nights).map(night => {
    const field = 'night-' + night.roundNumber;
    const map=night.map??draft.map, mode=night.mode??draft.mode;
    if(typeof map!=='string'||!map.trim()||map.length>100 || (map!==draft.map&&!KNOWN_MAPS.includes(map)))
      issues.push({field:field+'-map',label:'Choose a map for Night '+night.roundNumber});
    if(!MODES.includes(mode))issues.push({field:field+'-mode',label:'Choose a battle mode for Night '+night.roundNumber});
    const slots=workbookSlots(night.scoreKind);
    if(Object.entries(night.formulaInputs||{}).some(([slot,id])=>!slots.includes(slot)||!isSupportedPrimaryMetric(id)) ||
        (night.requiredMetrics||[]).some(id=>!isSupportedPrimaryMetric(id)))
      issues.push({field:field+'-'+(slots[0]||'required')+'-metric',label:'Choose an available statistic for Night '+night.roundNumber});
    if(slots.length===1 && !logScoreSourcePath(nightMetricInputs(night)[slots[0]]) && night.evidence.python_log==='required')
      issues.push({field:field+'-python_log',label:'Night '+night.roundNumber+' needs a manual measurement. Make the local log optional or select Damage or Kills.'});
    if(dates.has(night.date)) issues.push({field:field+'-date',label:'Choose a separate date for Night '+night.roundNumber});
    dates.add(night.date);
    const startsAt = utcFromLocal(night.date + 'T' + night.time, draft.timezone);
    const endsAt = startsAt && Number.isFinite(draft.duration)
      ? new Date(Date.parse(startsAt) + draft.duration * 60000).toISOString() : null;
    if (!startsAt || startsAt < now || (previousEnd && startsAt <= previousEnd)) {
      issues.push({field:field+'-time',label:'Choose a future start after the previous match for Night '+night.roundNumber});
    }
    if (draft.training && (!night.room?.trim() || !night.roomInstructions?.trim())) {
      issues.push({field:field+(night.room?.trim()?'-roomInstructions':'-room'),label:'Complete the room details for Night '+night.roundNumber});
    }
    if (!Number.isFinite(night.pool) || night.pool < 0) {
      issues.push({field:field+'-pool',label:'Set a valid prize pool for Night '+night.roundNumber});
    }
    previousEnd = endsAt;
    return {...night,map,mode,startsAt,endsAt};
  });
  return {nights, issues};
}

export function projectPilotSetup(draft,catalog,now,{discordEnabled=true}={}) {
  const d=draft, starter=createPilotStarterAnswers(new Date(now));
  const startsAt=resolvePilotStart(d);
  const endsAt=startsAt && Number.isFinite(d.windowMinutes) ? new Date(Date.parse(startsAt)+d.windowMinutes*60000).toISOString() : null;
  const gameStart=startsAt && Number.isFinite(d.gameOffset) ? new Date(Date.parse(startsAt)+d.gameOffset*60000).toISOString() : null;
  const gameEnd=gameStart && Number.isFinite(d.duration) ? new Date(Date.parse(gameStart)+d.duration*60000).toISOString() : null;
  const answers={...starter};
  for(const [key,value] of Object.entries(d.extra)) {
    if(PILOT_EXTRA_IDS.has(key) && (!READER_QUESTIONS.has(key)||d.reader) && (key!=='ban_categories'||d.bans)) {
      const question=catalog.screens.flatMap(s=>s.questions).find(q=>q.id===key);
      const optionFor=item=>question.options?.find(o=>o.id===item?.choiceId);
      const available=item=>pilotOptionAvailable(key,optionFor(item));
      const withDetail=item=>optionFor(item)?.requiresDetail && item.detail == null
        ? {...item,detail:pilotDetailDefault(key,item.choiceId)} : item;
      if(question.answerType==='multi') answers[key]=value.filter(available).map(withDetail);
      else if(question.answerType==='choice') {
        if(available(value)) answers[key]=withDetail(value);else delete answers[key];
      } else answers[key]=value;
    }
  }
  const fields=catalog.screens.flatMap(screen=>screen.questions);
  if(d.bans) {
    const options=fields.find(q=>q.id==='ban_categories').options;
    const bans=(answers.ban_categories||[]).filter(v=>v.choiceId!=='no_additional_bans');
    const detail=bans.map(v=>v.choiceId==='host_defined'?v.detail:
      options.find(o=>o.id===v.choiceId)?.label).filter(Boolean).join('; ');
    answers.ban_categories=detail?[choice('host_defined',detail)]:[];
  }
  if(answers.registration_method?.choiceId==='show_up')
    answers.registration_method=choice('host_defined','Register at check-in for this Pilot.');
  if(!discordEnabled) {
    answers.discord_channel_role_plan='Discord delivery is disabled for this setup.';
    answers.signed_update_publish_location=choice('admin_download_manual_share');
  }
  if(d.reader) {
    const formats=(answers.signed_update_formats||[]).map(v=>v.choiceId==='signed_file'?'file':'text').join(' and ');
    const destination=answers.signed_update_publish_location?.choiceId==='public_information_channel'
      ? 'in the tournament-information Discord channel' : 'through an organizer-selected channel';
    answers.viewer_deployment_plan='Organizer shares signed '+formats+' updates '+destination+' for manual import.';
    answers.viewer_hosting_details='Signed '+formats+' updates are shared manually '+destination+'.';
  }
  for(const key of ['optional_manual_screenshot_metrics']) if(Array.isArray(answers[key])&&!answers[key].length) delete answers[key];
  if(!d.reader) {
    delete answers.signed_update_formats;
    delete answers.signed_update_publish_location;
    delete answers.participant_viewer_sync_methods;
    delete answers.viewer_deployment_plan;
  }
  if(!d.training) {delete answers.room_configuration; delete answers.lineup_visibility;}
  const primary=isSupportedPrimaryMetric(d.metric)?d.metric:'damage';
  const requiredMetrics=d.format===FOUR_NIGHT_BETA_FORMAT?[primary]:[primary,...(d.requiredMetrics||[])];
  const distinctRequired=[...new Set([...requiredMetrics.map(id=>coreMetricFields.get(id)).filter(Boolean),
    ...(answers.required_score_fields||[]).map(v=>v.choiceId).filter(v=>!['damage','kills'].includes(v))])];
  // A manual claim is separate from the required reconciled core field.
  if(!distinctRequired.length) distinctRequired.push('result');
  const defaults={...starter.metric_collection_policy.defaults};
  defaults.damage='optional';
  for(const id of requiredMetrics) if(isSupportedPrimaryMetric(id)) defaults[id]='required';
  const formula=scoringFormulaKindForMetric(primary);
  Object.assign(answers,{
    timezone:d.timezone, event_dates:d.date+' '+d.time+' '+d.timezone+' · '+d.windowMinutes+' minutes',
    session_timing:'One '+d.duration+'-minute game.',
    registration_checkin:'Check-in opens '+d.checkIn+' minutes before start. The organizer confirms attendance.',
    eligibility_capacity:(2*d.teamSize)+' players, '+d.reserves+' reserve places.',
    expected_scale:'Blue '+d.teamSize+' · Gold '+d.teamSize,
    team_format:choice('host_defined','Two human teams of '+d.teamSize+'. No bots.'),
    bot_and_roster_rules:'Blue and Gold have '+d.teamSize+' slots each. Reserve places: '+d.reserves+'.',
    captain_team_identity:d.roster.map(r=>r.team+' '+r.name+(r.captain?' (captain)':'')).join('; ').slice(0,2000),
    uses_training_room:choice(d.training?'yes':'no'),
    map_pool:[choice('host_defined',d.map)], map_mode_time_by_game:'Game 1 · '+d.map+' · '+d.mode+' · '+d.duration+' min · '+(gameStart?localDateTime(gameStart,d.timezone).replace('T',' '):d.date+' '+d.time)+' '+d.timezone,
    scoring_profile:'One primary metric: '+pilotMetricLabel(primary)+'. Calculation pool: '+d.pool+' points.',
    required_score_fields:distinctRequired.map(v=>choice(v)),
    metric_collection_policy:{...starter.metric_collection_policy, defaultPrimaryMetric:primary, defaults},
    score_class_Destroyer:d.weights[0], score_class_Cruiser:d.weights[1], score_class_Battleship:d.weights[2],
    evidence_requirement_replay:choice('not_collected'), evidence_policy_scope:choice(d.perGameEvidence?'per_occurrence_override':'tournament_wide'),
    evidence_policy:'Confirm the requested measurements and permitted attachments before submission. Keep the original log on your device. The organizer reviews candidate measurements.'+
      (d.perGameEvidence?' Game 1: '+EVIDENCE.map(([key,label])=>label+' — '+(d.gameEvidence[key]||d.evidence[key]).replaceAll('_',' ')).join('; ')+'.':''),
    wants_participant_viewer:choice(d.reader?'yes':'no'),
    public_fields_and_cadence:discordEnabled&&d.publish?'Organizer previews and publishes approved updates in Discord.':'The organizer reviews public updates before sharing them.',
    viewer_hosting_details:d.reader?answers.viewer_hosting_details:'Contact the organizer for tournament information.',
    rule_summary_reviewed:true, unresolved_items:'Use the saved Pilot review and connection checks.',
  });
  if(d.format===FOUR_NIGHT_BETA_FORMAT) {
    const nights=createFourNightSchedule(d,d.nights);
    answers.evidence_policy_scope=choice('per_occurrence_override');
    answers.prize_pool_schedule=choice('amount_by_night',nights.map(n=>'Night '+n.roundNumber+': '+n.pool+' equation points').join('; '));
    answers.session_timing='Four nights, one scored match per night.';
    answers.event_dates=nights.map(n=>n.date+' '+n.time).join(', ')+' '+d.timezone;
    answers.map_pool=[choice('host_defined',[...new Set(nights.map(n=>n.map??d.map))].join(', '))];
    answers.map_mode_time_by_game=nights.map(n=>'Night '+n.roundNumber+' · '+(n.map??d.map)+' · '+(n.mode??d.mode)+
      ' · '+d.duration+' min · '+n.date+' '+n.time+' '+d.timezone).join('; ');
    answers.scoring_profile=nights.map(pilotNightLabel).join(', ')+'. Cumulative awards use the sum of nightly doubloons.';
    const firstMetric=nightMetricInputs(nights[0]).damage;
    const globalRequired=distinctRequired.filter(id=>!['damage','kills'].includes(id));
    if(nights.some(n=>n.formulaInputs)) answers.required_score_fields=(globalRequired.length?globalRequired:['result']).map(id=>choice(id));
    answers.metric_collection_policy={...answers.metric_collection_policy,scope:'per_occurrence_override',
      defaultPrimaryMetric:firstMetric,defaults:{...defaults,damage:'optional',kills:'optional',[firstMetric]:'required'},
      occurrences:nights.map(n=>{
        const slots=nightMetricInputs(n);
        // The catalog requires a primary even for a time-only race. Race never consumes it.
        const primaryMetric=slots.damage??slots.kills??firstMetric;
        const overrides={[firstMetric]:'optional',[primaryMetric]:'required'};
        for(const id of [...Object.values(slots),...(n.requiredMetrics||[])]) overrides[id]='required';
        return {occurrenceId:n.date,primaryMetric,overrides,...(n.formulaInputs?{formulaInputs:slots}:{})};
      })};
    for(const night of nights)
      for(const [key,value] of Object.entries(night.coefficients)) answers['score_'+night.scoreKind+'_'+key]=value;
    for(const night of nights.slice(0,3)) answers['score_'+night.scoreKind+'_pool']=night.pool;
  }
  if(d.training) answers.room_configuration=d.room+' · '+d.roomInstructions;
  if(d.format!==FOUR_NIGHT_BETA_FORMAT) {
    answers['score_'+formula+'_pool']=d.pool;
    answers['score_'+formula+'_multiplier']=d.multiplier;
    answers['score_'+formula+'_tierPower']=d.tierPower;
  }
  const retention=d.extra.participant_python_log_retention?.choiceId;
  if(retention) answers.replay_retention_period=choice(retention==='48_hours_after_resolution'?'48_hours_minimum':retention.replace('_after_resolution','_after_result'));
  for(const [key] of EVIDENCE) answers['evidence_requirement_'+key]=choice(d.evidence[key]);
  const screens=getQuestionnaireScreens(answers,catalog);
  const active=new Set(screens.flatMap(s=>s.questions.map(q=>q.id)));
  // Discovery validates the underlying registry before projecting its visible controls.
  // Keep the fixed streaming answer without retaining inactive branch answers.
  active.add('streaming_enabled');
  for (const key of Object.keys(answers)) if (!active.has(key)) delete answers[key];
  return {answers, evaluation:evaluateQuestionnaireAnswers(answers,catalog), startsAt, endsAt, gameStart, gameEnd};
}

