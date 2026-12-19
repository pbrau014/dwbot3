import { FOUR_NIGHT_BETA_FORMAT, SINGLE_NIGHT_PILOT_FORMAT, FOUR_NIGHT_BETA_SCHEDULE, workbookSlots } from '../domain/four-night-beta.js';
import { createPilotStarterAnswers } from '../domain/pilot-starter-defaults.js';
import { createHash, randomUUID } from 'node:crypto';
import { createPilotSetup, PILOT_EXTRA_IDS, discordTarget, getPilotIssues, localDateTime, projectPilotSetup, resolveFourNightSetup } from '../domain/pilot-setup.js';
import { buildQuestionnaireDerivedArtifacts } from '../domain/questionnaire-derived-artifacts.js';
import { TOURNAMENT_RULE_CATALOG } from '../setup/tournament-rule-catalog.js';
import { QUESTIONNAIRE_CATALOG as catalog } from '../setup/tournament-questionnaire.js';
import { SINGLE_METRIC_PRIMARY_IDS, isSupportedPrimaryMetric } from '../scoring/metric-catalog.js';
import rulebooks from '../setup/organizer-rulebooks.json' with { type:'json' };
import { scheduleDeadlines } from '../domain/settings-deadline.js';
import { readGameMeasurements } from '../persistence/game-measurements.js';

import { workspaceIsReady } from './organizer-setup-prerequisites.js';

const reason = 'Organizer accepted the saved Pilot setup.';
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(code) { throw Object.assign(new Error(code), { code }); }

export function createPilotSetupService({ opened, setup, readiness, applicationReadiness, provisionWorkspace, checkAccess, getSigningKey, simulationMode = false, discordEnabled = true,
  now = () => new Date().toISOString() }) {
  if (typeof applicationReadiness?.getStatus !== 'function') throw new Error('Pilot setup requires canonical application readiness.');
  const { db, repositories: repos } = opened;
  const skipDiscord = simulationMode || !discordEnabled;
  const row = () => db.prepare('SELECT * FROM pilot_setup ORDER BY id DESC LIMIT 1').get();
  let pending = Promise.resolve();
  const serial = fn => { const next = pending.then(fn); pending = next.catch(() => {}); return next; };
  const legacyEvent = () => {
    const prior = db.prepare('SELECT event_id FROM pilot_starter_preparations WHERE started_at IS NOT NULL').get();
    if (prior) return prior.event_id;
    return repos.events.listEvents({limit:100}).events.find(e => e.format==='pilot' && ['active','paused','closed','archived'].includes(e.status))?.eventId;
  };
  const participantOptions = () => db.prepare("SELECT participant_id AS id, display_name AS name, discord_user_id AS discordId FROM participants WHERE deletion_state='active' ORDER BY display_name LIMIT 500").all()
    .map(({id,name,discordId}) => ({id,name,linked:/^\d{17,24}$/.test(discordId)}));
  function applyDefaultWorkspace(draft) {
    if (skipDiscord) return { ...draft, publish: false };
    const workspaces = repos.discordWorkspaces.listWorkspaces();
    if (workspaces.length !== 1) return draft;
    const workspace = workspaces[0];
    draft.discord ||= {};
    if (!draft.discord.server) draft.discord.server = workspace.guildId;
    if (!draft.discord.owner) draft.discord.owner = workspace.ownerDiscordUserId;
    if (!draft.discord.category) draft.discord.category = workspace.categoryName;
    if (!draft.discord.adminRoles) draft.discord.adminRoles = workspace.roles.filter(role=>role.kind==='administrator').map(role=>role.roleId).join(', ');
    if (!draft.discord.playerRoles) draft.discord.playerRoles = workspace.roles.filter(role=>role.kind==='participant').map(role=>role.roleId).join(', ');
    return draft;
  }
  function applyMissingSignedUpdateDefaults(draft, record) {
    if(record.accepted_json) return draft;
    const preferences=repos.applicationPreferences.read();
    draft.applicationDefaults ||= {};
    if(!Array.isArray(draft.applicationDefaults.signedUpdateFormats))
      draft.applicationDefaults.signedUpdateFormats=[...preferences.signedUpdateFormats];
    if(typeof draft.applicationDefaults.signedUpdatePublishLocation!=='string')
      draft.applicationDefaults.signedUpdatePublishLocation=preferences.signedUpdatePublishLocation;
    draft.extra ||= {};
    if(!Object.hasOwn(draft.extra,'signed_update_formats'))
      draft.extra.signed_update_formats=draft.applicationDefaults.signedUpdateFormats.map(choiceId=>({choiceId}));
    if(!Object.hasOwn(draft.extra,'signed_update_publish_location'))
      draft.extra.signed_update_publish_location={choiceId:draft.applicationDefaults.signedUpdatePublishLocation};
    draft.applicationDefaultOverrides ||= {};
    if(typeof draft.applicationDefaultOverrides.signed_update_formats!=='boolean') {
      const selected=draft.extra.signed_update_formats.map(item=>item.choiceId).sort();
      draft.applicationDefaultOverrides.signed_update_formats=JSON.stringify(selected)!==JSON.stringify([...draft.applicationDefaults.signedUpdateFormats].sort());
    }
    if(typeof draft.applicationDefaultOverrides.signed_update_publish_location!=='boolean')
      draft.applicationDefaultOverrides.signed_update_publish_location=draft.extra.signed_update_publish_location.choiceId!==draft.applicationDefaults.signedUpdatePublishLocation;
    return draft;
  }
  function describe(record) {
    const result = repos.events.getEventDetails({eventId:record.event_id});
    if (!result) return null;
    const games=repos.eventGames.list({eventId:record.event_id});
    const deadlines=scheduleDeadlines(games,now(),result.event.timezone);
    const accepted=record.accepted_json && JSON.parse(record.accepted_json);
    const nights=accepted?.format===FOUR_NIGHT_BETA_FORMAT ? games.map(g=>({
      gameId:g.game_id, round:g.round_number, metric:g.primary_metric||g.score_kind,status:g.status,
      scoreLabel:readGameMeasurements(opened.db,g.game_id)?.label,
      ...deadlines.forGame(g),
      savedAwards:db.prepare(`SELECT participant_id AS participantId,p.display_name AS name,score_total_microunits AS units FROM
        (SELECT participant_id,score_total_microunits,ROW_NUMBER() OVER(PARTITION BY participant_id ORDER BY calculated_at DESC,score_result_id DESC) AS latest
         FROM score_results WHERE event_id=? AND round_number=? AND event_configuration_id=?) JOIN participants p USING(participant_id) WHERE latest=1`).all(record.event_id,g.round_number,g.event_configuration_id),
      startsAt:g.starts_at,room:accepted.nights.find(n=>n.roundNumber===g.round_number)?.room
    })) : null;
    const delivery=nights ? {
      discord:db.prepare('SELECT source_version AS version,state FROM discord_publication_outbox WHERE event_id=? ORDER BY source_version DESC,created_at DESC LIMIT 1').get(record.event_id),
      signed:db.prepare("SELECT occurred_at AS exportedAt,json_extract(redacted_after_json,'$.sourceVersion') AS version FROM admin_audit_events WHERE target_type='event' AND target_id=? AND action='participant.viewer_update.export' ORDER BY occurred_at DESC LIMIT 1").get(record.event_id)
    } : null;
    const game=(nights && games.find(g=>g.status==='open')) || games[0] || null;
    const participants = new Map(participantOptions().map(p => [p.id,p]));
    return {eventId:record.event_id,nights,delivery,status:result.event.status, name:result.event.name, startsAt:result.event.startsAt, timezone:result.event.timezone,
      rulebook:accepted?.rulebook??null,rulebookSha256:accepted?.rulebookSha256??null,
      settingsDeadline:deadlines.tournament,
      roomInstructions:(()=> {
        const answers = record.accepted_json ? JSON.parse(record.accepted_json).answers : null;
        if(answers?.uses_training_room?.choiceId==='yes')return answers.room_configuration;
        const rules = repos.eventConfigurations.getLatest({eventId:record.event_id})?.configuration?.rulePackage?.administratorEdition?.sections || [];
        return rules.find(section=>section.questionId==='room_configuration')?.answer || '';
      })(),
      game:game && {status:game.status,map:game.map_name,mode:game.battle_mode,startsAt:game.starts_at,endsAt:game.ends_at,metric:game.primary_metric||game.score_kind},
      roster:result.participants.map(p => ({name:p.displayName,team:p.teamAssignment,
        linkage:p.rosterAssignment?.includes('Sample slot') ? 'Sample slot' : participants.get(p.participantId)?.linked ? 'Linked' : 'Discord unlinked'}))};
  }
  // Derive the same reserved ID after restart without consuming a separate draft record.
  const setupId = record => 'pilot_' + fingerprint([record.updated_at,record.revision,record.draft_json]).slice(0,32);
  function snapshot(record, draft) {
    const schedule = resolveFourNightSetup(draft, now());
    const issues = [...getPilotIssues(draft, now()), ...schedule.issues];

    for (const p of draft.roster) if (p.participantId && !participantOptions().some(option => option.id === p.participantId))
      issues.push({field:'roster',label:'Replace unavailable roster entries'});
    const projected = projectPilotSetup(draft,catalog,record.updated_at,{discordEnabled:!skipDiscord});
    let artifacts = null;
    if (projected.evaluation.status==='complete_for_host_review' && !issues.some(issue=>issue.field!=='legacy')) {
      artifacts = buildQuestionnaireDerivedArtifacts({answers:projected.answers,catalog,
        eventConfigVersion:setupId(record)+'.r1',generatedAt:record.updated_at});
    }
    const fields = {evidence_requirement_python_log:'python_log', required_score_fields:'required_score_fields',
      signed_update_formats:'signed_update_formats', signed_update_publish_location:'signed_update_publish_location', ban_categories:'ban_categories'};
    for(const key of new Set([...projected.evaluation.missingQuestionIds,...projected.evaluation.invalidAnswers.map(item=>item.questionId),
      ...(artifacts?.rulePackage.blockers||[]).map(item=>item.questionId)])) {
      const question=catalog.screens.flatMap(s=>s.questions).find(item=>item.id===key);
      issues.push({field:fields[key]||key||'review',label:'Review '+(question?.sourceTopic||'tournament choices')});
    }
    return {issues,artifacts,nights:schedule.nights,startsAt:projected.startsAt,endsAt:projected.endsAt,gameStart:projected.gameStart,gameEnd:projected.gameEnd,answers:projected.answers};
  }
  async function get(actor) {
    let current=row();
    if(!current) {
      const existing=legacyEvent();
      if(existing) {
        // Recover the approval used to activate this starter, including its exact artifact.
        const approval=db.prepare(`SELECT 1 FROM pilot_starter_preparations s
          JOIN event_configuration_versions v ON v.event_id=s.event_id
          JOIN organizer_setup_readiness_confirmations c ON c.confirmation_id=v.setup_confirmation_id
            AND c.setup_draft_id=s.setup_draft_id AND c.draft_revision=s.draft_revision
          JOIN organizer_setup_reviews r ON r.review_id=c.review_id AND r.setup_draft_id=c.setup_draft_id
            AND r.draft_revision=c.draft_revision AND r.artifact_sha256=c.artifact_sha256
            AND r.registry_version=c.registry_version AND r.source_rule_catalog_version=c.source_rule_catalog_version
          WHERE s.event_id=? AND s.starter_id='owner-authorized-v1' AND s.started_at IS NOT NULL
            AND r.decision='approved_for_prerequisites'
            AND v.configuration_version=(SELECT MAX(configuration_version) FROM event_configuration_versions WHERE event_id=s.event_id)`).get(existing);
        const workspaces=repos.discordWorkspaces.listWorkspaces();
        return {event:describe({event_id:existing}),catalog,accepted:Boolean(approval),
          workspaceReady:skipDiscord || (workspaces.length===1 && workspaceIsReady(workspaces[0]))};
      }
      const older=await setup.getCurrentDraft({actor}).catch(error=>{
        if(!String(error.message).includes('catalog version')) throw error;
        const draft = repos.organizerSetupDrafts.getLatestOpenDraft();
        return draft ? {draft} : null;
      });
      const workspaces=repos.discordWorkspaces.listWorkspaces();
      const time=now();
      const priorStarter=db.prepare('SELECT event_id FROM pilot_starter_preparations WHERE started_at IS NULL').get();
      const priorDraftEvent=priorStarter ? repos.events.getEventDetails({eventId:priorStarter.event_id})?.event : null;
      const preferences=repos.applicationPreferences.read();
      const initial=createPilotSetup(time,workspaces.length===1?workspaces[0]:null,older?.draft,priorDraftEvent,preferences.timezone,preferences);
      if (!older?.draft && !priorDraftEvent) initial.inheritApplicationTimezone = true;
      db.prepare('INSERT OR IGNORE INTO pilot_setup(id,revision,draft_json,updated_at) VALUES (1,1,?,?)').run(JSON.stringify(initial),time);
      current=row();
    }
    const draft=applyMissingSignedUpdateDefaults(applyDefaultWorkspace(JSON.parse(current.draft_json)),current);
    if (draft.inheritApplicationTimezone && !draft.format && !current.accepted_json) {
      const preferences = repos.applicationPreferences.read();
      const timezone = preferences.timezone;
      const localStart = localDateTime(draft.preparedStart, timezone);
      Object.assign(draft, { timezone, date: localStart.slice(0,10), time: localStart.slice(11) });
      if (preferences.evidence) draft.evidence = { ...preferences.evidence };
      if (preferences.retention) draft.extra.participant_python_log_retention = { choiceId: preferences.retention };
    }
    const preview=snapshot(current,draft);
    const accepted=current.accepted_json ? JSON.parse(current.accepted_json) : null;
    return {catalog,draft,generalRuleSet:TOURNAMENT_RULE_CATALOG.generalRuleSet,controls:createPilotStarterAnswers(new Date(current.updated_at)),revision:current.revision,reviewKey:fingerprint({revision:current.revision,draft,artifacts:preview.artifacts}),
      issues:preview.issues,nights:preview.nights,artifacts:preview.artifacts,startsAt:preview.startsAt,endsAt:preview.endsAt,gameStart:preview.gameStart,
      accepted:Boolean(accepted), event:current.event_id?describe(current):null, complete:Boolean(current.completed_at),
      discordEnabled:!skipDiscord,workspaceReady:skipDiscord||Boolean(current.workspace_applied_at),
      applicationReady:(await applicationReadiness.getStatus({actor}).catch(()=>null))?.ready===true,
      canRevise:Boolean(accepted && !current.completed_at && !repos.events.getEventDetails({eventId:current.event_id})),
      backup:(await readiness.getStatus({actor}).catch(()=>null))?.checks.find(c=>c.id==='backup-schedule')?.status || 'pending',
      participants:participantOptions()};
  }
  function normalize(input,current) {
    if(!input||typeof input!=='object'||Array.isArray(input)) fail('pilot_invalid_draft');
    const prior=JSON.parse(current.draft_json);
    const d={};
    const savedDefaults=prior.applicationDefaults&&typeof prior.applicationDefaults==='object'&&!Array.isArray(prior.applicationDefaults)
      ? structuredClone(prior.applicationDefaults) : {};
    const applicationDefaults=repos.applicationPreferences.read();
    d.applicationDefaults={...savedDefaults,
      signedUpdateFormats:Array.isArray(savedDefaults.signedUpdateFormats)?savedDefaults.signedUpdateFormats:[...applicationDefaults.signedUpdateFormats],
      signedUpdatePublishLocation:typeof savedDefaults.signedUpdatePublishLocation==='string'
        ? savedDefaults.signedUpdatePublishLocation : applicationDefaults.signedUpdatePublishLocation};
    d.applicationDefaultOverrides={
      signed_update_formats:prior.applicationDefaultOverrides?.signed_update_formats===true,
      signed_update_publish_location:prior.applicationDefaultOverrides?.signed_update_publish_location===true};
    for(const key of ['name','date','time','timezone','map','mode','room','roomInstructions','metric']) {
      if(typeof input[key]!=='string'||input[key].length>1000) fail('pilot_invalid_draft');
      d[key]=input[key];
    }
    for(const key of ['windowMinutes','duration','gameOffset','teamSize','reserves','checkIn','pool','multiplier','tierPower']) {
      if(input[key]!==null && (typeof input[key]!=='number'||!Number.isFinite(input[key])||Math.abs(input[key])>1000000)) fail('pilot_invalid_draft');
      d[key]=input[key];
    }
    for(const key of ['training','bans','reader','publish','perGameEvidence']) d[key]=input[key]===true;
    // The inactive channel is masked for review. Saving other fields must preserve its preference.
    if(skipDiscord) d.publish=prior.publish===true;
    if(!Array.isArray(input.weights)||input.weights.length!==3||input.weights.some(v=>v!==null && (typeof v!=='number'||!Number.isFinite(v)))) fail('pilot_invalid_draft');
    d.weights=input.weights;
    d.format = input.format ?? prior.format ?? SINGLE_NIGHT_PILOT_FORMAT;
    d.rulebook=input.rulebook??prior.rulebook??'pilot';
    if(typeof d.rulebook!=='string'||!Object.hasOwn(rulebooks,d.rulebook)) fail('pilot_invalid_draft');
    if (![SINGLE_NIGHT_PILOT_FORMAT, FOUR_NIGHT_BETA_FORMAT].includes(d.format)) fail('pilot_invalid_draft');
    // New drafts take an application-policy snapshot at format selection. Previously saved drafts keep their approved or earlier choices.
    const lockedApplicationPolicy = prior.applicationEvidencePolicyLocked === true ||
      (prior.inheritApplicationTimezone === true && !prior.format && !prior.legacy);
    if (lockedApplicationPolicy) d.applicationEvidencePolicyLocked = true;

    if(!Array.isArray(input.roster)||input.roster.length>24) fail('pilot_invalid_draft');
    d.roster=input.roster.map(p=>{
      if(!p||!['Blue','Gold'].includes(p.team)||!new RegExp('^'+p.team+'-(?:[1-9]|1[0-2])$').test(p.slot)||typeof p.name!=='string'||p.name.length>120||
        typeof p.participantId!=='string'||p.participantId.length>80) fail('pilot_invalid_draft');
      return {slot:p.slot,team:p.team,name:p.name,participantId:p.participantId,captain:p.captain===true,sample:p.sample===true&&!p.participantId};
    });
    d.discord={};
    for(const key of ['server','owner','category','adminRoles','playerRoles']) {
      if(typeof input.discord?.[key]!=='string'||input.discord[key].length>1200||/[\u0000-\u001f\u007f]/.test(input.discord[key])) fail('pilot_invalid_draft');
      d.discord[key]=input.discord[key];
    }
    d.evidence={};
    for(const key of ['python_log','personal_score','team_score','detailed_report','credits_xp']) {
      if(!['required','optional','not_collected'].includes(input.evidence?.[key])) fail('pilot_invalid_draft');
      d.evidence[key]=input.evidence[key];
    }
    if (!Object.values(d.evidence).some(status=>status!=='not_collected')) fail('pilot_evidence_selection_required');
    // Both formats inherit the application policy; explicit game/night overrides remain separate.
    if (lockedApplicationPolicy) {
      const inheritedEvidence = prior.applicationEvidencePolicyLocked ? prior.evidence : applicationDefaults.evidence;
      if (!inheritedEvidence || Object.keys(d.evidence).some(key=>!['required','optional','not_collected'].includes(inheritedEvidence[key])) ||
          !Object.keys(d.evidence).some(key=>inheritedEvidence[key]!=='not_collected')) fail('pilot_evidence_selection_required');
      for (const key of Object.keys(d.evidence)) d.evidence[key] = inheritedEvidence[key];
    }
    d.gameEvidence={};
    for(const key of Object.keys(d.evidence)) {
      const status=input.gameEvidence?.[key];
      if(['required','optional','not_collected'].includes(status))d.gameEvidence[key]=status;
    }
    if(!isSupportedPrimaryMetric(d.metric)) fail('pilot_invalid_draft');
    const required=input.requiredMetrics??prior.requiredMetrics??[];
    if(!Array.isArray(required)||required.length>SINGLE_METRIC_PRIMARY_IDS.length ||
        new Set(required).size!==required.length||!required.every(isSupportedPrimaryMetric)) fail('pilot_invalid_draft');
    d.requiredMetrics=required;
    d.metricSettings={};
    for(const metric of SINGLE_METRIC_PRIMARY_IDS) {
      const values=metric===d.metric?d:input.metricSettings?.[metric]??prior.metricSettings?.[metric];
      d.metricSettings[metric]={};
      for(const key of ['pool','multiplier','tierPower']) {
        const value=values?.[key];
        d.metricSettings[metric][key]=typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=1000000?value:key==='pool'?1000:1;
      }
    }
    d.extra={};
    d.preparedStart=prior.preparedStart;
    for(const question of catalog.screens.flatMap(screen=>screen.questions)) {
      if(!PILOT_EXTRA_IDS.has(question.id)) continue;
      const hasInput=Object.hasOwn(input.extra||{},question.id);
      const hasSaved=Object.hasOwn(prior.extra||{},question.id);
      let value=hasInput?input.extra[question.id]:hasSaved?prior.extra[question.id]:undefined;
      if (lockedApplicationPolicy && question.id==='participant_python_log_retention')
        value=prior.applicationEvidencePolicyLocked && hasSaved ? prior.extra[question.id] : {choiceId:applicationDefaults.retention};
      if(value===undefined && question.id==='signed_update_formats')
        value=d.applicationDefaults.signedUpdateFormats.map(choiceId=>({choiceId}));
      if(value===undefined && question.id==='signed_update_publish_location')
        value={choiceId:d.applicationDefaults.signedUpdatePublishLocation};
      if(value===undefined) continue;
      if(question.id==='signed_update_formats' && hasInput) {
        const selected=value.map(item=>item?.choiceId).sort();
        const inherited=[...d.applicationDefaults.signedUpdateFormats].sort();
        d.applicationDefaultOverrides.signed_update_formats=JSON.stringify(selected)!==JSON.stringify(inherited);
      }
      if(question.id==='signed_update_publish_location' && hasInput)
        d.applicationDefaultOverrides.signed_update_publish_location=value?.choiceId!==d.applicationDefaults.signedUpdatePublishLocation;
      function cleanChoice(item) {
        if(!item || typeof item.choiceId!=='string'||!question.options.some(o=>o.id===item.choiceId)) fail('pilot_invalid_draft');
        if(item.detail!==undefined && (typeof item.detail!=='string'||item.detail.length>4000)) fail('pilot_invalid_draft');
        return item.detail===undefined?{choiceId:item.choiceId}:{choiceId:item.choiceId,detail:item.detail};
      }
      if(question.answerType==='text') {
        if(typeof value!=='string'||value.length>4000) fail('pilot_invalid_draft');
        d.extra[question.id]=value;
      } else if(question.answerType==='multi') {
        if(!Array.isArray(value)||value.length>question.options.length) fail('pilot_invalid_draft');
        d.extra[question.id]=value.map(cleanChoice);
      } else d.extra[question.id]=cleanChoice(value);
    }
    const options=new Map(participantOptions().map(p=>[p.id,p]));
    for(const player of d.roster) if(player.participantId && options.has(player.participantId)) player.name=options.get(player.participantId).name;
    d.legacy=prior.legacy ? {...prior.legacy,acknowledged:input.legacy?.acknowledged===true} : null;
    if(Buffer.byteLength(JSON.stringify(d))>95000) fail('pilot_invalid_draft');

    const overrides = input.nights ?? prior.nights;
    if (overrides !== undefined && (!Array.isArray(overrides) || overrides.length !== 4 ||
        overrides.some((night,index) => !night || typeof night !== 'object' || Array.isArray(night) ||
          (night.formulaInputs !== undefined && (!night.formulaInputs || typeof night.formulaInputs!=='object' || Array.isArray(night.formulaInputs) ||
            !Object.keys(night.formulaInputs).length || Object.entries(night.formulaInputs).some(([slot,id])=>
              !workbookSlots(FOUR_NIGHT_BETA_SCHEDULE[index].scoreKind).includes(slot) || !isSupportedPrimaryMetric(id)))) ||
          (night.requiredMetrics !== undefined && (!Array.isArray(night.requiredMetrics) || night.requiredMetrics.length>SINGLE_METRIC_PRIMARY_IDS.length ||
            new Set(night.requiredMetrics).size!==night.requiredMetrics.length || night.requiredMetrics.some(id=>!isSupportedPrimaryMetric(id)))) ||
          ['date','time','map','mode','room','roomInstructions'].some(field =>
            night[field] !== undefined && (typeof night[field] !== 'string' || night[field].length > 1000)) ||
          (night.pool !== undefined && (!Number.isFinite(night.pool) || night.pool < 0 || night.pool > 1000000)) ||
          (night.coefficients !== undefined && (!night.coefficients || typeof night.coefficients !== 'object' || Array.isArray(night.coefficients) ||
            Object.entries(night.coefficients).some(([key,value])=>!['multiplier','tierPower','tierWeight','damageWeight','killsWeight','timeWeight'].includes(key)||!Number.isFinite(value)||value<0.1||value>5))) ||
          (night.evidence !== undefined && (!night.evidence || typeof night.evidence !== 'object' || Array.isArray(night.evidence) ||
            Object.entries(night.evidence).some(([key, status]) => !Object.hasOwn(d.evidence, key) ||
              !['required','optional','not_collected'].includes(status))))))) fail('pilot_invalid_draft');
    if (overrides) {
      d.nights = overrides.map(({date,time,map,mode,room,roomInstructions,pool,evidence,coefficients,formulaInputs,requiredMetrics}) =>
        ({date,time,map,mode,room,roomInstructions,pool,evidence,coefficients,formulaInputs,requiredMetrics}));
    }
    return d;
  }
  async function save(actor,{revision,draft}) {
    const current=row();
    if(!current||current.revision!==revision||current.accepted_json) fail('pilot_revision_changed');
    const value=normalize(draft,current);
    db.prepare('UPDATE pilot_setup SET draft_json=?,revision=revision+1,updated_at=? WHERE id=(SELECT MAX(id) FROM pilot_setup)').run(JSON.stringify(value),now());
    return get(actor);
  }
  async function revise(actor,{revision,reviewKey}) {
    const current=row();
    const accepted=current?.accepted_json && JSON.parse(current.accepted_json);
    if(!accepted||current.accepted_by!==actor.identity||current.revision!==revision||accepted.reviewKey!==reviewKey||
      current.completed_at||repos.events.getEventDetails({eventId:current.event_id}))fail('pilot_revision_changed');
    const time=now();
    db.exec('BEGIN IMMEDIATE');
    try {
      repos.adminAudit.insertInTransaction({actor,action:'organizer_setup.pilot_revise',targetType:'event',targetId:current.event_id,
        occurredAt:time,after:{revision,previousReviewKey:accepted.reviewKey}});
      db.prepare('UPDATE pilot_setup SET accepted_json=NULL,accepted_by=NULL,accepted_at=NULL,event_id=NULL,setup_draft_id=NULL,workspace_applied_at=NULL,revision=revision+1,updated_at=? WHERE id=(SELECT MAX(id) FROM pilot_setup)').run(time);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return get(actor);
  }
  async function start(actor,{revision,reviewKey,retry=false}) {
    let current=row();
    if(!current||current.revision!==revision) fail('pilot_revision_changed');
    if(current.completed_at) return get(actor);
    if(current.accepted_json && !retry) fail('pilot_revision_changed');
    const applicationStatus=await applicationReadiness.getStatus({actor});
    if(!applicationStatus.ready) fail('pilot_activation_pending');
    const draft=applyMissingSignedUpdateDefaults(applyDefaultWorkspace(JSON.parse(current.draft_json)),current);
    let accepted=current.accepted_json&&JSON.parse(current.accepted_json);
    if (!accepted) {
      if(retry) fail('pilot_revision_changed');
      const preview=snapshot(current,draft);
      if(reviewKey!==fingerprint({revision,draft,artifacts:preview.artifacts})) fail('pilot_revision_changed');
      if(preview.issues.length) fail('pilot_incomplete');
      const target=discordTarget(draft);
      const access=skipDiscord ? { guildId: null } : await checkAccess(target).catch(()=>null);
      if(!skipDiscord && (!access?.ready||!access.guildId)) fail('pilot_discord_access');
      const otherWorkspace=repos.discordWorkspaces.listWorkspaces().some(w=>w.guildId!==access.guildId);
      if(!skipDiscord && otherWorkspace) fail('pilot_discord_workspace_conflict');
      if(getPilotIssues(draft,now()).some(issue=>issue.field==='time')) fail('pilot_incomplete');
      const time=now();
      const eventId=randomUUID();
      accepted={format:draft.format ?? SINGLE_NIGHT_PILOT_FORMAT,nights:preview.nights,answers:preview.answers, artifacts:preview.artifacts, startsAt:preview.nights[0]?.startsAt ?? preview.startsAt, endsAt:preview.nights.at(-1)?.endsAt ?? preview.endsAt,
        rulebook:draft.rulebook??'pilot',rulebookSha256:rulebooks[draft.rulebook??'pilot'].sourceSha256,closeoutMode:'reviewed_evenings',
        gameStart:preview.gameStart, gameEnd:preview.gameEnd, setupId:setupId(current), savedAt:current.updated_at, guildId:access.guildId, target:{...target,guildId:access.guildId,guildName:''}, reviewKey};
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE pilot_setup SET accepted_json=?,accepted_by=?,accepted_at=?,event_id=? WHERE id=(SELECT MAX(id) FROM pilot_setup)')
          .run(JSON.stringify(accepted),actor.identity,time,eventId);
        repos.adminAudit.insertInTransaction({actor,action:'organizer_setup.pilot_accept',targetType:'event',targetId:eventId,occurredAt:time,
          after:{revision,reviewKey,guildId:access.guildId,startsAt:accepted.startsAt}});
        db.exec('COMMIT');
      } catch(error) {db.exec('ROLLBACK');throw error;}
      current=row();
    } else if (current.accepted_by!==actor.identity) fail('pilot_revision_changed');

    const eventId=current.event_id;
    const reserved = repos.organizerSetupDrafts.getDraft({draftId:accepted.setupId});
    let rules=reserved ? await setup.getDraft({draftId:reserved.draftId,actor}) : null;
    if(!rules) {
      rules=await setup.saveDraft({registryVersion:catalog.registryVersion,answers:accepted.answers,actor},
        {draftId:accepted.setupId,updatedAt:accepted.savedAt});
      db.prepare('UPDATE pilot_setup SET setup_draft_id=? WHERE id=(SELECT MAX(id) FROM pilot_setup)').run(rules.draft.draftId);
    }
    if(fingerprint(rules.derivedArtifacts)!==fingerprint(accepted.artifacts)) fail('pilot_revision_changed');
    if(rules.reviewState.status!=='approved_for_prerequisites') {
      rules=await setup.reviewDraft({draftId:rules.draft.draftId,expectedRevision:rules.draft.revision,
        registryVersion:catalog.registryVersion,sourceRuleCatalogVersion:rules.reviewState.sourceRuleCatalogVersion,
        artifactSha256:rules.reviewState.artifactSha256,decision:'approved_for_prerequisites',acknowledgeReview:true,actor});
    }
    let workspace=skipDiscord ? null : repos.discordWorkspaces.getForGuild({guildId:accepted.guildId});
    if(!skipDiscord && !workspace) {
      try {
        workspace=await provisionWorkspace(accepted.target,actor);
      }catch{fail('pilot_workspace_pending');}
    }
    if(!current.workspace_applied_at) {
      db.prepare('UPDATE pilot_setup SET workspace_applied_at=? WHERE id=(SELECT MAX(id) FROM pilot_setup)').run(now());
      current=row();
    }
    if (!skipDiscord && current.workspace_applied_at && retry) {
      const access = await checkAccess({ guildId: accepted.guildId,
        existingChannelId: workspace.channels['tournament-information']?.channelId }).catch(() => null);
      if (!access?.ready || access.guildId !== accepted.guildId) fail('pilot_discord_access');
    }
    if(draft.reader) await getSigningKey?.();
    let ready=await readiness.getStatus({actor});
    if(!ready.canConfirm) fail('pilot_activation_pending');
    if(ready.setupDraftId!==rules.draft.draftId || ready.artifactSha256!==rules.reviewState.artifactSha256) fail('pilot_revision_changed');
    if(!ready.eventReady) ready=await readiness.confirm({actor,expectedFingerprint:ready.readinessFingerprint,acknowledgeReadiness:true});
    if(ready.setupDraftId!==rules.draft.draftId || ready.artifactSha256!==rules.reviewState.artifactSha256) fail('pilot_revision_changed');
    const time=now();
    let event=repos.events.getEventDetails({eventId})?.event;
    if(!event) event=repos.events.createEventWithAudit({event:{eventId,eventCode:'YOLO_'+eventId.slice(0,8).toUpperCase(),
      name:draft.name,format:'pilot',timezone:draft.timezone,startsAt:accepted.startsAt,endsAt:accepted.endsAt,
      rulesVersion:rules.reviewState.sourceRuleCatalogVersion,createdAt:time,updatedAt:time},
      audit:{actor,action:'event.create',targetType:'event',targetId:eventId,occurredAt:time,after:{name:draft.name,revision,reason}}});
    if(!['draft','scheduled','active'].includes(event.status)) fail('pilot_activation_pending');
    const config=repos.eventConfigurations.getLatest({eventId}) || repos.eventConfigurations.activate({eventId,
      confirmationId:ready.confirmation.confirmationId,artifacts:rules.derivedArtifacts,actor,reason,activatedAt:time});
    if(accepted.format===FOUR_NIGHT_BETA_FORMAT) {
      const existing=repos.eventGames.list({eventId});
      for(const night of accepted.nights) {
        const prior=existing.find(g=>g.round_number===night.roundNumber && g.game_number===1);
        const scheduled=prior ? {gameId:prior.game_id} : repos.eventGames.create({eventId,configurationId:config.event_configuration_id,roundNumber:night.roundNumber,gameNumber:1,
          scoreKind:night.scoreKind,tournamentPhase:night.scoreKind==='grand'?'final_grand_yolo':'pilot',
          startsAt:night.startsAt,endsAt:night.endsAt,mapName:night.map??draft.map,battleMode:night.mode??draft.mode,actor,reason,createdAt:time});
        const scope={eventId,eventConfigurationId:config.event_configuration_id,scoringNightKey:night.date};
        if(night.coefficients && !repos.eventScoringCoefficients.getLatest(scope)) {
          const classWeights=Object.fromEntries(['Destroyer','Cruiser','Battleship'].map((name,index)=>[name,draft.weights[index]]));
          const settings=night.scoreKind==='grand'?night.coefficients:{pool:night.pool,...night.coefficients};
          repos.eventScoringCoefficients.save({...scope,scoreKind:night.scoreKind,settings,classWeights,expectedVersion:0,actor,reason,createdAt:time});
        }
        const policy=repos.eventGames.getOccurrenceEvidencePolicy({gameId:scheduled.gameId});
        if(policy?.gameStatus==='planned') {
          const items=Object.entries({...night.evidence,replay:'not_collected'}).map(([id,status])=>({id,status}));
          if(items.some(item=>!policy.items.some(prior=>prior.id===item.id && prior.status===item.status)))
            repos.eventGames.setOccurrenceEvidencePolicy({gameId:scheduled.gameId,items,actor,reason,updatedAt:time});
        }
      }
    }
    let game=repos.eventGames.list({eventId})[0];
    if(!game) {
      repos.eventGames.create({eventId,configurationId:config.event_configuration_id,roundNumber:1,gameNumber:1,
        scoreKind:draft.metric,tournamentPhase:'pilot',startsAt:accepted.gameStart,endsAt:accepted.gameEnd,
        mapName:draft.map,battleMode:draft.mode,actor,reason,createdAt:time});
      game=repos.eventGames.list({eventId})[0];
    }
    if(accepted.format!==FOUR_NIGHT_BETA_FORMAT && draft.perGameEvidence && game.status==='planned' && ready.eventReady) {
      const values={...draft.evidence,...draft.gameEvidence,replay:'not_collected'};
      const items=Object.entries(values).map(([id,status])=>({id,status}));
      const currentPolicy=repos.eventGames.getOccurrenceEvidencePolicy({gameId:game.game_id});
      if(currentPolicy && items.some(item=>!currentPolicy.items?.some(prior=>prior.id===item.id&&prior.status===item.status))) {
        repos.eventGames.setOccurrenceEvidencePolicy({gameId:game.game_id,items,actor,reason,updatedAt:time});
      }
    }
    const enrolled=new Set(repos.events.getEventDetails({eventId}).participants.map(p=>p.participantId));
    for(const slot of draft.roster) {
      const localIdentity='pilot:'+eventId+':'+slot.slot;
      const participantId=slot.participantId || repos.events.findParticipantByDiscordUserId({discordUserId:localIdentity})?.participantId ||
        repos.events.createParticipant({participantId:randomUUID(),discordUserId:localIdentity,displayName:slot.name,createdAt:time}).participantId;
      if(enrolled.has(participantId)) continue;
      const assignment=slot.sample?'Sample slot':slot.slot;
      const eventRole=slot.captain?'captain':'participant';
      repos.events.enrollParticipantWithAudit({eventId,participantId,rosterAssignment:assignment,teamAssignment:slot.team,eventRole,joinedAt:time,
        audit:{actor,action:'event.roster.enroll',targetType:'event_roster',targetId:participantId,occurredAt:time,
          after:{eventId,teamAssignment:slot.team,rosterAssignment:assignment,eventRole}}});
    }
    if(!skipDiscord && draft.publish && !db.prepare("SELECT 1 FROM discord_publications WHERE event_id=? AND purpose='participant_hub'").get(eventId)) {
      repos.publicationOutbox.configureDiscordPublication({publicationId:'pub_'+eventId.replaceAll('-',''),eventId,
        channelId:workspace.channels['tournament-information'].channelId,enabled:true,enqueueInitial:false,now:time,
        onConfigured:()=>repos.adminAudit.insertInTransaction({actor,action:'publication.configure',
          targetType:'event',targetId:eventId,occurredAt:time,after:{purpose:'participant_hub',reason}})});
    }
    if(event.status==='draft') event=repos.events.transitionStatus({eventId,nextStatus:'scheduled',actor,reason,occurredAt:time}).event;
    if(event.status==='scheduled') repos.events.transitionStatus({eventId,nextStatus:'active',actor,reason,occurredAt:time});
    if(game.status==='planned') repos.eventGames.transition({gameId:game.game_id,nextStatus:'open',actor,reason,occurredAt:time});
    db.prepare('UPDATE pilot_setup SET completed_at=? WHERE id=(SELECT MAX(id) FROM pilot_setup)').run(time);
    return get(actor);
  }
  async function createNext(actor) {
    const current=row();
    if(current && !current.completed_at) return get(actor);
    const workspaces=repos.discordWorkspaces.listWorkspaces();
    const time=now();
    const preferences=repos.applicationPreferences.read();
    const draft=createPilotSetup(time,workspaces.length===1?workspaces[0]:null,undefined,undefined,preferences.timezone,preferences);
    draft.inheritApplicationTimezone = true;
    db.prepare('INSERT INTO pilot_setup(revision,draft_json,updated_at) VALUES (?,?,?)')
      .run((current?.revision ?? 0)+1,JSON.stringify(draft),time);
    return get(actor);
  }
  function acceptedEventAccessCandidates() {
    const workspaces = repos.discordWorkspaces.listWorkspaces();
    return db.prepare(`SELECT p.accepted_json,p.workspace_applied_at,e.event_id,e.event_code,e.name,e.status AS event_status,e.format AS event_format
      FROM pilot_setup p JOIN events e ON e.event_id=p.event_id
      WHERE p.accepted_json IS NOT NULL ORDER BY p.id DESC`).all().flatMap(record => {
      let accepted;
      try { accepted = JSON.parse(record.accepted_json); } catch { return []; }
      const supportedFormat = [SINGLE_NIGHT_PILOT_FORMAT, FOUR_NIGHT_BETA_FORMAT].includes(accepted?.format);
      const workspace = workspaces.find(item => item.guildId === accepted?.guildId);
      const workspaceReady = Boolean(record.workspace_applied_at) && record.event_format === 'pilot' &&
        supportedFormat && (skipDiscord || workspaceIsReady(workspace));
      return [{ accepted: supportedFormat, workspaceReady, event: { status: record.event_status, eventId: record.event_id, eventCode: record.event_code, name: record.name, format: accepted?.format } }];
    });
  }
  return {
    readRulebook:id=>Object.hasOwn(rulebooks,id)?structuredClone(rulebooks[id]):null,
    createNext:actor=>serial(()=>createNext(actor)),
    get:actor=>serial(()=>get(actor)),revise:(actor,body)=>serial(()=>revise(actor,body)),save:(actor,body)=>serial(()=>save(actor,body)),start:(actor,body)=>serial(()=>start(actor,body)),
    getAcceptedEventAccessCandidates:acceptedEventAccessCandidates,
  };
}

