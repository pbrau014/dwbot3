import { createFourNightSchedule, nightMetricInputs, workbookSlots } from '../domain/four-night-beta.js';
import { describeSettingsDeadline } from '../domain/settings-deadline.js';
import { EVIDENCE, EXTRA_QUESTIONS, KNOWN_MAPS, MODES, READER_QUESTIONS, PILOT_SCORE_METRICS, pilotMetricLabel, pilotNightLabel,
  pilotDetailDefault, utcFromLocal, getPilotIssues, localDateTime, pilotOptionAvailable, resolveFourNightSetup, starterRoster } from '../domain/pilot-setup.js';
import { readOrganizerPanelState, writeOrganizerPanelState } from './organizer-panel-state.js';
import { createPilotRuntimeNotice } from './pilot-setup.js';
import { createPilotProgress, paintPilotProgress, mountWorkflowTabs, organizerRulebook } from './pilot-setup.js';

const captions = {schedule:'Schedule and games',teams:'Teams and registration',battle:'Battle rules and Training Room',
  scoring:'Scoring',evidence:'Evidence and appeals',discord:'Tournament communication',review:'Review and start'};
const labels = {registration_method:'Registration',ban_categories:'Ship bans',ship_eligibility:'Eligible ships',allowed_mods:'Mod rules',
  lineup_visibility:'Lineup timing',optional_manual_screenshot_metrics:'Manual metrics',required_score_fields:'Additional score fields',
  evidence_appeal_window:'Appeal deadline',participant_python_log_retention:'Score evidence retention',no_show_restart_faults:'Restart instructions',
  participant_view_pages:'Participant pages',participant_public_fields:'Public information',signed_update_formats:'Update formats',
  signed_update_publish_location:'Sharing location'};
const errorCopy = {
  pilot_revision_changed:'Setup changed in another window. Load its saved review before starting.',
  pilot_discord_access:'Check GhostFace’s access to the selected server.',
  pilot_discord_workspace_conflict:'This installation has a workspace in another server. Select the existing server.',
  pilot_workspace_pending:'Discord setup is pending. Check the organizer, roles, and category, then retry.',
  pilot_activation_pending:'Application readiness or the local backup needs attention. Open application settings, resolve the listed requirement, then retry.',
  pilot_incomplete:'Complete the highlighted choices before starting.',
  discord_server_name_ambiguous:'More than one server has that name. Enter the server ID.',
  discord_server_name_not_found:'GhostFace cannot find that server. Enter its ID or connect it in Discord.',
};
function node(tag,text,parent) {
  const el=document.createElement(tag);
  if(text)el.textContent=text;
  if(parent)parent.append(el);
  return el;
}
function button(parent,label,action) {
  const el=node('button',label,parent);
  el.type='button';el.className='button secondary';el.addEventListener('click',action);
  return el;
}

export async function mountOrganizer({ root, request, openAdministration, initialState, chooseFormat, createNext, openApplicationSettings }) {
  const post=(url,body)=>request(url,{method:'POST',body:JSON.stringify(body)});
  let state=initialState;
  let draft=state.draft;

  let expanded=readOrganizerPanelState('dwbot-four-night-organizer-sections',[...Object.keys(captions),...[1,2,3,4].flatMap(n=>['night-'+n,'coefficients-'+n,'night-evidence-'+n])]);
  let timer, saving, dirty=false, busy=false, saveError=false, foreignRevision=false;
  let startError='';
  let selectedSetupTab=state.accepted?'review':'schedule', setupTabs;
  const expandedRuleEditions=new Set();
  function confirmPendingSave(event) {
    if (!dirty && !saving && !saveError) return;
    event.preventDefault();
    event.returnValue = '';
  }
  function openField(id) {
    const target=root.querySelector('#pilot-'+CSS.escape(id));
    const field=target && !target.disabled ? target : root.querySelector('#pilot-review');
    if (!field) return;
    setupTabs?.reveal(field);
    for(let parent=field;parent&&parent!==root;parent=parent.parentElement) if(parent.tagName==='DETAILS') parent.open=true;
    const control=field.matches('section, input, select, textarea, button, summary') ? field : field.querySelector('input, select, textarea, button, summary');
    (control||field).focus();
    field.scrollIntoView({block:'center'});
  }
  function status(text) { const e=root.querySelector('#pilot-save-state'); if(e)e.textContent=text; }
  function mark(structural=false) {
    dirty=true;saveError=false;
    if(structural) render(true);
    else paintSummary();
    status('Saving');
    clearTimeout(timer);
    timer=setTimeout(()=>{void save().catch(()=>{});},500);
  }
  async function save() {
    clearTimeout(timer);
    while(saving) await saving;
    if(!dirty) return;
    if(foreignRevision) throw new Error('pilot_revision_changed');
    const sent=structuredClone(draft);
    dirty=false;status('Saving');
    const run=(async()=>{
      try {
        state=await post('/api/setup/pilot',{revision:state.revision,draft:sent});
        saveError=false;
        status(dirty?'Saving':'Saved');
      } catch(error) {
        dirty=true; saveError=true; foreignRevision=error.message==='pilot_revision_changed';
        status('Couldn’t save · Retry');
        throw error;
      }
    })();
    saving=run;
    try { await run; }
    finally {
      if(saving===run) saving=null;
      paintSummary();
    }
  }
  async function flush() {
    do { await save(); } while(dirty||saving);
  }
  async function reloadSavedReview() {
    if(busy||saving||!window.confirm('Discard unsaved tournament changes and load the saved review?'))return;
    clearTimeout(timer);busy=true;render();
    try {
      const latest=await request('/api/setup/pilot');
      if(!latest?.draft||!Number.isInteger(latest.revision))throw new Error('pilot_review_unavailable');
      state=latest;draft=state.draft;dirty=false;foreignRevision=false;saveError=false;startError='';
    } catch(error) {startError=errorCopy[error.message]||'The saved review could not be loaded. Your unsaved changes are retained.';}
    finally {busy=false;render();}
  }
  async function saveAllAnswers() {
    const defaults=createPilotSetupDefaults();
    for(const key of Object.values(EXTRA_QUESTIONS).flat()) {
      if(!Object.hasOwn(draft.extra,key)&&defaults[key]!==undefined) draft.extra[key]=structuredClone(defaults[key]);
    }
    dirty=true; saveError=false; status('Saving');
    try { await flush(); status('All answers saved'); }
    catch { status('Couldn’t save · Retry'); }
  }
  function control(parent,id,label,value,change,opts={}) {
    const wrap=node('label','',parent);
    wrap.className=opts.type==='checkbox'?'pilot-check':'pilot-field';
    if(opts.type!=='checkbox') {
      const caption=node('span',label,wrap);
      if(opts.required===true) node('span','Required',caption).className='required-label';
    }
    const el=node(opts.options?'select':opts.type==='textarea'?'textarea':'input','',wrap);
    if(id)el.id='pilot-'+id;
    if(opts.required===true)el.required=true;
    if(typeof opts.placeholder==='string')el.placeholder=opts.placeholder;
    if(opts.options) {
      for(const option of opts.options) {
        const [v,title]=Array.isArray(option)?option:[option,option];
        const o=node('option',title,el);o.value=v;
      }
      if(![...el.options].some(o=>o.value===String(value))) {const o=node('option',String(value),el);o.value=value;}
    } else if(el.tagName==='INPUT') el.type=opts.type||'text';
    for(const key of ['min','max','step','maxLength','list']) if(opts[key]!==undefined)el.setAttribute(key,opts[key]);
    if(opts.type==='checkbox') {el.checked=Boolean(value);node('span',label,wrap);}
    else el.value=value??'';
    if(change) el.addEventListener(opts.type==='checkbox'||opts.options?'change':'input',()=>{
      change(opts.type==='checkbox'?el.checked:opts.type==='number'?(el.value===''?null:el.valueAsNumber):el.value);
    });
    return el;
  }
  function field(parent,key,label,opts={}) {
    const element=control(parent,key,label,draft[key],value=>{draft[key]=value;mark(opts.structural);},opts);
    if(['timezone','publish','reader'].includes(key)) {
      const defaults=draft.applicationDefaults;
      const note=node('p','',element.parentElement.parentElement);note.className='help';
      const update=()=>note.textContent=typeof defaults?.[key]==='undefined'
        ? 'This saved tournament predates application defaults; its current value is preserved.'
        : draft[key]===defaults[key] ? 'Using the application default. This tournament can override it.'
          : 'Tournament override. Application defaults apply to future tournaments.';
      update();element.addEventListener('input',update);element.addEventListener('change',update);
    }
    return element;
  }
  function radio(parent,key,label,options) {
    const fieldset=node('fieldset','',parent);fieldset.id='pilot-'+key;node('legend',label,fieldset);
    for(const [value,title] of options) {
      const wrap=node('label','',fieldset);wrap.className='pilot-check';
      const input=node('input','',wrap);input.type='radio';input.name='pilot-'+key;input.id='pilot-choice-'+key+'-'+value;input.checked=draft[key]===value;
      node('span',title,wrap);
      input.addEventListener('change',()=>{
        if(key==='metric') {
          draft.metricSettings[draft.metric]={pool:draft.pool,multiplier:draft.multiplier,tierPower:draft.tierPower};
          Object.assign(draft,draft.metricSettings[value]);
        }
        draft[key]=value;mark(true);
      });
    }
    return fieldset;
  }
  const integer=(min,max)=>({type:'number',min,max,step:1});
  function detail(parent,key,summary=captions[key]) {
    const box=node('details','',parent);box.open=expanded.has(key);box.dataset.section=key;
    if(key==='discord') box.dataset.workflowPhase='discord';
    node('summary',summary,box);
    box.addEventListener('toggle',()=>{
      if(box.open)expanded.add(key); else expanded.delete(key);
      writeOrganizerPanelState('dwbot-four-night-organizer-sections',expanded);
    });
    const body=node('div','',box); body.className='pilot-group';return body;
  }
  function extra(parent,key) {
    if(READER_QUESTIONS.has(key)&&!draft.reader || key==='lineup_visibility'&&!draft.training || key==='ban_categories'&&!draft.bans) return;
    if(key==='signed_update_publish_location' && state.discordEnabled===false) return;
    const q=state.catalog.screens.flatMap(s=>s.questions).find(q=>q.id===key);
    if(!q)return;
    const defaults=createPilotSetupDefaults();
    const raw=Object.hasOwn(draft.extra,key)?draft.extra[key]:defaults[key];
    if(q.answerType==='text') {
      if(q.description)node('p',q.description,parent).className='help';
      control(parent,key,q.prompt||labels[key]||'Details',raw??'',v=>{draft.extra[key]=v;mark();},{type:'textarea',maxLength:q.maxLength||1500,required:q.required});
      return;
    }
    const group=node('fieldset','',parent);group.id='pilot-'+key;node('legend',labels[key],group);
    const isApplicationDefault=key==='signed_update_formats'||key==='signed_update_publish_location';
    if(isApplicationDefault) {
      const overridden=draft.applicationDefaultOverrides?.[key]===true;
      node('p',overridden?'Tournament-specific choice. Application defaults apply to future tournaments.':'Using the saved application default. This tournament can use its own choice.',group).className='help';
      if(overridden) button(group,'Use application default',()=>{
        draft.extra[key]=key==='signed_update_formats'
          ?draft.applicationDefaults.signedUpdateFormats.map(choiceId=>({choiceId}))
          :{choiceId:draft.applicationDefaults.signedUpdatePublishLocation};
        draft.applicationDefaultOverrides[key]=false;mark(true);
      });
    }
    const selected=q.answerType==='multi'?(raw||[]):raw?[raw]:[];
    const options=q.options.filter(o=>pilotOptionAvailable(key,o) &&
      (key!=='ban_categories'||o.id!=='no_additional_bans') && (key!=='required_score_fields'||!['damage','kills'].includes(o.id)));
    for(const option of options) {
      const wrap=node('label','',group);wrap.className='pilot-check';
      const active=selected.find(x=>x.choiceId===option.id);
      const el=node('input','',wrap); el.type=q.answerType==='multi'?'checkbox':'radio';el.name='pilot-'+key;el.id='pilot-option-'+key+'-'+option.id;el.checked=Boolean(active);
      node('span',option.label,wrap);
      el.addEventListener('change',()=>{
        const value={choiceId:option.id,...(option.requiresDetail?{detail:pilotDetailDefault(key,option.id)}:{})};
        const current=Object.hasOwn(draft.extra,key)?draft.extra[key]:raw;
        draft.extra[key]=q.answerType==='multi'?(el.checked?[...current.filter(v=>v.choiceId!==option.id),value]:current.filter(v=>v.choiceId!==option.id)):value;
        if(isApplicationDefault) draft.applicationDefaultOverrides[key]=key==='signed_update_formats'
          ?JSON.stringify(draft.extra[key].map(item=>item.choiceId).sort())!==JSON.stringify([...draft.applicationDefaults.signedUpdateFormats].sort())
          :draft.extra[key].choiceId!==draft.applicationDefaults.signedUpdatePublishLocation;
        mark(true);
      });
      if(active && option.requiresDetail)control(group,null,'Details',active.detail??pilotDetailDefault(key,option.id),v=>{
        const value={...active,detail:v};
        const current=Object.hasOwn(draft.extra,key)?draft.extra[key]:raw;
        draft.extra[key]=q.answerType==='multi'?current.map(item=>item.choiceId===option.id?value:item):value;mark();
      },{maxLength:1000});
    }
  }
  function createPilotSetupDefaults() {
    return state.controls || {};
  }
  function localTime(iso,zone) { return iso?localDateTime(iso,zone).replace('T',' ')+' '+zone:'Choose a start time'; }
  function gameSummary() {return 'Game 1 · '+draft.map+' · '+draft.mode+' · '+draft.teamSize+'v'+draft.teamSize+' · '+draft.duration+' min · '+(draft.metric==='kills'?'Kills':'Damage');}
  function renderEvent(parent,event) {
    node('h1',event.name,parent);
    if(event.settingsDeadline) node('p','Tournament settings '+(event.settingsDeadline.locked?'locked ':'lock ')+localTime(event.settingsDeadline.locksAt,event.timezone),parent);
    if(event.rulebook) organizerRulebook(parent,{request,id:event.rulebook,expectedHash:event.rulebookSha256});
    node('p',event.status==='active'?'Tournament active':'Tournament '+event.status,parent);
    const administrationStatus=node('p','',parent);administrationStatus.setAttribute('role','status');
    const administration=button(parent,'Open tournament administration',async()=>{
      administration.disabled=true;
      administrationStatus.textContent='';
      try { await openAdministration(event.eventId,event.name||'Four-night Beta'); }
      catch { administrationStatus.textContent='Administration could not open. Reload the event and try again.'; }
      finally { administration.disabled=false; }
    });
    administration.className='button primary';
    if(event.status==='active' || event.status==='paused')button(parent,'Review Activity and finish evenings',async()=>{
      try {await openAdministration(event.eventId,event.name,'activity');}
      catch {administrationStatus.textContent='Activity could not open. Reload the saved tournament and try again.';}
    });
    if(createNext) {
      const saved=node('details','',parent);node('summary','Set up another tournament',saved);
      const status=node('p','',saved);status.setAttribute('role','status');
      const next=button(saved,'Choose a tournament format',async()=>{
        next.disabled=true;
        try { await createNext(); }
        catch { status.textContent='Could not open another setup. Retry from this page.';next.disabled=false; }
      });
    }
    const delivery=event.delivery || {};
    if (state.discordEnabled!==false && draft.publish)
      node('p',delivery.discord?'Discord update '+delivery.discord.version+' · '+delivery.discord.state:'Discord publication pending',parent);
    if (draft.reader) {
      node('p',delivery.signed?'Signed update '+delivery.signed.version+' exported · '+localTime(delivery.signed.exportedAt,event.timezone):'Signed export pending',parent);
      node('p','Each participant can confirm import in their reader.',parent);
    }
    const game=event.game;
    if(event.nights) {
      const next=event.nights.find(n=>n.status==='planned');
      const open=event.nights.find(n=>n.status==='open');
      if(open || next)node('h2',(open?'Reporting open':'Next match')+' · Night '+(open||next).round+' · '+((open||next).scoreLabel||(open||next).metric),parent);
      for(const night of event.nights) {
        const section=detail(parent,'run-night-'+night.round,'Night '+night.round+' · '+(night.scoreLabel||night.metric)+' · '+night.status);
        node('p',localTime(night.startsAt,event.timezone)+(night.room?' · '+night.room:''),section);
        if(night.locksAt) node('p','Evening settings '+(night.locked?'locked ':'lock ')+localTime(night.locksAt,event.timezone),section);
        const action=(label,url,body)=>{
          const control=button(section,label,async()=>{
            control.disabled=true;
            try {
              await post(url,typeof body==='function'?body():body);
              state=await request('/api/setup/pilot');
              draft=state.draft;
              render();
            } catch(error) {
              node('p',error.message==='settings_locked'?'Evening settings have locked. You can still submit results and corrections.':
                error.message==='settings_changed'?'The schedule changed. Reload the saved schedule before editing.':
                'Check the game status and outstanding reviews in Administration.',section);
              control.disabled=false;
            }
          });
        };
        if(event.status==='active') {
          if(night.status==='planned'&&!night.locked || night.status==='void' && !event.nights.some(n=>n.round===night.round && n.gameId!==night.gameId && n.status!=='void')) {
            const time=control(section,null,'New start · '+event.timezone,localDateTime(night.startsAt,event.timezone),null,{type:'datetime-local'});
            const proposed=node('p','',section);
            proposed.setAttribute('role','status');
            const preview=()=>{proposed.textContent=night.status==='void'?'A replacement keeps the original evidence and scoring settings.':
              describeSettingsDeadline(utcFromLocal(time.value,event.timezone),event.timezone);};
            time.addEventListener('input',preview);
            preview();
            action(night.status==='void'?'Schedule replacement':'Postpone match','/api/games/'+night.gameId+'/schedule',()=>({operation:night.status==='void'?'replace':'postpone',startsAt:utcFromLocal(time.value,event.timezone),expectedStartsAt:night.startsAt}));
          }
          if(['planned','open','closed'].includes(night.status)) {
            const corrections=detail(section,'change-'+night.gameId,'Match corrections');
            button(corrections,'Void this game',async()=>{
              if(!window.confirm('Void this game and preserve its history? A replacement must be scheduled to score this night.'))return;
              try {await post('/api/games/'+night.gameId+'/status',{nextStatus:'void',reason:'Organizer voided the nightly game for replacement.'});state=await request('/api/setup/pilot');draft=state.draft;render();}
              catch {node('p','Could not void this game. Refresh its status.',corrections);}
            });
          }
          if(night.status==='open') action('Close game','/api/games/'+night.gameId+'/status',{nextStatus:'closed',reason:'Organizer closed the nightly game.'});
          if(night.status==='closed') {
            const endpoint='/api/events/'+event.eventId+'/rounds/'+night.round;
            const summary=node('div','',section);
            summary.setAttribute('aria-live','polite');
            node('p',night.savedAwards.length?night.savedAwards.length+' awards saved':'Awards pending',summary);
            button(section,'Review nightly awards',async()=>{
              summary.replaceChildren();
              try {
                const preview=await post(endpoint+'/scoring-preview',{});
                if(!preview.ready) {
                  for(const blocker of preview.blockers||[])node('p',blocker.code.replaceAll('_',' '),summary);
                  return;
                }
                for(const result of preview.calculation.results) {
                  const saved=night.savedAwards.find(a=>a.participantId===result.participantId);
                  const name=saved?.name || state.participants?.find(p=>p.id===result.participantId)?.name || result.participantId;
                  node('p',name+' · '+(saved?saved.units/1000000+' → ':'')+result.score+' doubloons',summary);
                }
                const apply=button(summary,'Save nightly awards',async()=>{
                  apply.disabled=true;
                  try {await post(endpoint+'/calculate',{});state=await request('/api/setup/pilot');draft=state.draft;render();}
                  catch {apply.disabled=false;node('p','Review the current inputs and retry.',summary);}
                });
              } catch {node('p','Unable to load the nightly review. Retry or check Administration.',summary);}
            });
          }
          if(!open && next===night) action('Open night '+night.round,'/api/games/'+night.gameId+'/status',{nextStatus:'open',reason:'Organizer opened the next night.'});
        }
      }
    } else if(game) {
      node('h2',game.status==='open'?'Game 1 reporting open':'Game 1 · '+game.status,parent);
      node('p',game.map+' · '+game.mode+' · '+localTime(game.startsAt,event.timezone),parent);
    }
    if(!event.nights && event.roomInstructions) node('p',event.roomInstructions,parent);
    const rosterSummary=node('details','',parent);node('summary','Saved roster',rosterSummary);
    const roster=node('ul','',rosterSummary);
    for(const player of event.roster||[])node('li',[player.name,player.team,player.linkage].filter(Boolean).join(' · '),roster);
  }
  function paintSummary() {
    if(!draft||state.complete)return;
    const game=root.querySelector('#pilot-game-summary'); if(game)game.textContent=gameSummary();
    const summaryValues={schedule:draft.date+' '+draft.time,teams:'Blue '+draft.teamSize+' · Gold '+draft.teamSize+' · '+draft.roster.filter(p=>p.sample).length+' sample slots',
      battle:draft.training?(draft.room||'Training Room'):'Standard game setup',scoring:'Damage · Kills · Race · Grand YOLO',
      evidence:({required:'Local log required',optional:'Local log optional',not_collected:'Local log not collected'})[draft.evidence.python_log],
      discord:(state.discordEnabled===false?'Participant updates':draft.applicationDefaults?.workspaceGuildId?'Default workspace '+draft.applicationDefaults.workspaceGuildId:'Application workspace')+
        (state.applicationReady?' · Ready':' · Needs attention')};
    for(const [id,value] of Object.entries(summaryValues)) {
      const s=root.querySelector('[data-section="'+id+'"] > summary');
      if(s)s.textContent=captions[id]+' · '+value;
    }
    const list=root.querySelector('#pilot-attention');
    const currentTime=new Date().toISOString();
    const schedule=resolveFourNightSetup(draft,currentTime);
    const locally=[...getPilotIssues(draft,currentTime),...schedule.issues];
    const issues=[...(dirty||saving?locally:state.issues||locally)];
    paintPilotProgress(root,{issues,accepted:state.accepted,workspaceReady:state.workspaceReady,
      applicationReady:state.applicationReady,backupReady:state.backup==='ready',busy,saveError});
    if(!list)return;
    const issueSignature=JSON.stringify(issues.map(({field,label})=>[field,label]));
    const issuesChanged=list.dataset.issueSignature!==issueSignature;
    const focusedIssue=list.contains(document.activeElement)?document.activeElement.dataset.issueField:null;
    if(issuesChanged)list.replaceChildren();
    list.dataset.issueSignature=issueSignature;
    list.hidden=issues.length===0;
    if(issues.length&&issuesChanged) {
      node('h2','Needs attention',list);
      for(const issue of new Map(issues.map(i=>[i.field,i])).values()) {
        const action=button(list,issue.label,()=>openField(issue.field));action.dataset.issueField=issue.field;
      }
      if(focusedIssue)list.querySelector('[data-issue-field="'+CSS.escape(focusedIssue)+'"]')?.focus({preventScroll:true});
    }
    if(focusedIssue&&list.hidden)root.querySelector('#pilot-next-action')?.focus({preventScroll:true});
    const startNow=root.querySelector('#pilot-start-now');
    if(startNow) startNow.hidden=!locally.some(i=>i.field==='time');
    const newTime=root.querySelector('#pilot-new-time');
    if(newTime) newTime.hidden=!locally.some(i=>i.field==='time');
    const timeHelp=root.querySelector('#pilot-time-help');
    if(timeHelp)timeHelp.textContent=locally.find(i=>i.field==='time')?.label||'Tournament · '+describeSettingsDeadline(schedule.nights[0]?.startsAt,draft.timezone,currentTime);
    for(const night of schedule.nights) {
      const label=root.querySelector('#pilot-lock-night-'+night.roundNumber);
      if(label) label.textContent=describeSettingsDeadline(night.startsAt,draft.timezone,currentTime);
    }
    const preview=root.querySelector('#pilot-review-summary');
    if(preview)preview.textContent=draft.name+' · '+draft.date+' '+draft.time+' '+draft.timezone+' · '+gameSummary()+
      (!dirty&&!saving&&state.gameStart?' · Match at '+localTime(state.gameStart,draft.timezone):'');
    const reviewNights=root.querySelector('#pilot-review-nights');
    if(reviewNights) {
      reviewNights.replaceChildren();
      for(const night of schedule.nights) {
        const time=night.startsAt?localTime(night.startsAt,draft.timezone):'Choose a start time';
        node('li','Night '+night.roundNumber+' · '+pilotNightLabel(night)+' · '+time+' · '+night.map+' · '+night.mode+
          (night.requiredMetrics?.length?' · Additional statistics '+night.requiredMetrics.map(pilotMetricLabel).join(', '):'')+
          (night.scoreKind==='grand'?' · Fixed Grand YOLO formula':' · Pool '+night.pool)+' · Required evidence: '+Object.entries(night.evidence).filter(([,v])=>v==='required').map(([k])=>EVIDENCE.find(([id])=>id===k)?.[1]||k).join(', ')+(draft.training?' · '+night.room+' · '+night.roomInstructions:''),reviewNights);
      }
      node('li','Total calculation pools: '+schedule.nights.filter(n=>n.scoreKind!=='grand').reduce((total,n)=>total+n.pool,0)+'. Side prizes are separate.',reviewNights);
      node('li','Race and finale: organizer confirms elapsed seconds. Tied awards use original registration order.',reviewNights);
    }
    const start=root.querySelector('#pilot-start');
    if(start)start.disabled=busy||!state.accepted&&(issues.length>0||saveError||foreignRevision||!state.applicationReady);
    const retry=root.querySelector('#pilot-save-retry');if(retry)retry.hidden=!saveError;
    const editions=root.querySelector('#pilot-rules');
    if(editions&&!dirty&&!saving) {
      const ruleSignature=JSON.stringify(state.artifacts?.rulePackage||null);
      if(editions.dataset.ruleSignature===ruleSignature)return;
      editions.dataset.ruleSignature=ruleSignature;
      const focusedRule=editions.contains(document.activeElement)?document.activeElement.closest('[data-rule-edition]')?.dataset.ruleEdition:null;
      editions.replaceChildren();
      for(const [key,title] of [['participantEdition','Participant rules'],['administratorEdition','Administrator rules']]) {
        const edition=state.artifacts?.rulePackage?.[key];
        if(!edition)continue;
        const details=node('details','',editions);details.dataset.ruleEdition=key;details.open=expandedRuleEditions.has(key);node('summary',title,details);
        details.addEventListener('toggle',()=>{if(details.open)expandedRuleEditions.add(key);else expandedRuleEditions.delete(key);});
        for(const section of edition.sections||[]) {
          if(['scoring-governance-fixed','metric_collection_policy','unresolved_items','rule_summary_reviewed',
            'discord_channel_role_plan','includes_race','side_prizes_enabled','viewer_hosting_details'].includes(section.questionId))continue;
          node('p',section.ruleStatement||section.text,details);
        }
      }
      if(focusedRule)editions.querySelector('[data-rule-edition="'+CSS.escape(focusedRule)+'"] > summary')?.focus({preventScroll:true});
    }
  }
  async function start() {
    if(busy)return;
    busy=true;startError='';selectedSetupTab='review';render();
    try {
      await flush();
      if(!state.accepted && (state.issues.length||!state.applicationReady)) return;
      const applied=await post('/api/setup/pilot/start',{revision:state.revision,reviewKey:state.reviewKey,retry:state.accepted});
      state=applied;draft=state.draft;
    } catch(error) {
      startError=errorCopy[error.message]||'Start could not be completed. Retry from this page.';
      if(!saveError) {
        const latest=await request('/api/setup/pilot').catch(()=>null);
        if(latest?.revision===state.revision) {state=latest;draft=state.draft;}
        else if(latest) foreignRevision=true;
      }
    } finally {busy=false;render();}
  }
  function render(restoreFocus=false) {
    const prior=document.activeElement;
    const focus=restoreFocus&&root.contains(prior)?prior.id:null;
    root.replaceChildren();
    if(state.event&&(state.complete||!draft)) {renderEvent(root,state.event);return;}
    node('h1','Four-night Beta setup',root);
    const head=node('div','',root);head.className='pilot-actions';
    const next=button(head,'Review and start',()=>openField(next.dataset.target));
    next.id='pilot-next-action';next.className='button primary';
    const saveText=node('span',saveError?'Couldn’t save · Retry':dirty?'Saving':'Saved',head); saveText.id='pilot-save-state';saveText.setAttribute('role','status');
    const saveAll=button(head,'Save all answers',saveAllAnswers);saveAll.id='pilot-save-all';saveAll.setAttribute('aria-keyshortcuts','Control+S');saveAll.title='Save all answers (Ctrl+S)';
    const retry=button(head,foreignRevision?'Load saved review':'Retry save',async()=>{if(foreignRevision)await reloadSavedReview();else await save().catch(()=>{});});
    retry.id='pilot-save-retry';retry.hidden=!saveError;
    if(!state.accepted) button(head,'Change format',async()=>{
      try { await flush(); await chooseFormat(); }
      catch { status('Could not change format. Check the connection and retry.'); return; }
      window.removeEventListener('beforeunload',confirmPendingSave);
    });
    const goToApplicationSettings=async()=>{
      try { await flush(); await openApplicationSettings(draft); }
      catch { status('Could not open application settings. Check the connection and retry.'); return; }
      window.removeEventListener('beforeunload',confirmPendingSave);
    };
    if(openApplicationSettings) button(head,'Application settings',goToApplicationSettings).id='application-settings-entry';
    createPilotProgress(root,openField);
    const form=node('div','',root);
    const attention=node('aside','',form);attention.id='pilot-attention';
    const top=node('div','',form);top.className='pilot-grid';
    field(top,'name','Tournament name',{maxLength:160,required:true});field(top,'date','Date',{type:'date',required:true});
    field(top,'time','Start time',{type:'time',required:true});
    const timezones = [...new Set(['UTC', draft.timezone, ...Intl.supportedValuesOf('timeZone')])].filter(Boolean);
    control(top,'timezone','Time zone',draft.timezone,v=>{draft.timezone=v;mark();},{options:timezones,required:true});

    const timeHelp=node('p','',form);timeHelp.id='pilot-time-help';
    button(form,'Use current time',()=>{try {const t=localDateTime(new Date().toISOString(),draft.timezone);[draft.date,draft.time]=t.split('T');mark(true);}catch{openField('timezone');}}).id='pilot-start-now';
    button(form,'Choose new time',()=>openField('time')).id='pilot-new-time';
    const game=button(form,gameSummary(),()=>openField('map'));game.id='pilot-game-summary';
    const sched=detail(form,'schedule');
    field(sched,'windowMinutes','Event length (min)',integer(20,1440));
    const gameRow=node('div','',sched);gameRow.className='pilot-grid';
    field(gameRow,'map','Map',{options:KNOWN_MAPS});

    field(gameRow,'mode','Battle mode',{options:MODES});
    field(gameRow,'duration','Duration (min)',integer(1,60));
    field(gameRow,'gameOffset','Start after event (min)',integer(0,1440));
    {
      const nightLabels=['Damage','Kills','Race','Grand YOLO'];
      const nights=createFourNightSchedule(draft,draft.nights);
      for(const [index,night] of nights.entries()) {
        const section=detail(form,'night-'+night.roundNumber,'Night '+night.roundNumber+' · '+nightLabels[index]);
        node('p','',section).id='pilot-lock-night-'+night.roundNumber;
        const edit=(key,value)=>{
          const overrides=structuredClone(draft.nights ?? [{},{},{},{}]);
          overrides[index][key]=value;
          draft.nights=overrides;
          mark();
        };
        const coefficientPanel=detail(form,'coefficients-'+night.roundNumber,'Night '+night.roundNumber+' · '+nightLabels[index]+' scoring');
        for(const [key,label,choices] of [['map','Map',KNOWN_MAPS],['mode','Battle mode',MODES]]) {
          control(section,'night-'+night.roundNumber+'-'+key,label,night[key]??'',value=>edit(key,value||undefined),
            {options:[['','Use tournament selection'],...choices]});
        }
        const options=PILOT_SCORE_METRICS.map(({id})=>[id,pilotMetricLabel(id)]);
        const inputs=nightMetricInputs(night);
        const requiredControls=new Map();
        const showScoredMetrics=()=>{
          const automatic=new Set(Object.values(inputs));
          for(const [id,box] of requiredControls){
            box.disabled=automatic.has(id);
            box.checked=box.disabled || !!draft.nights?.[index]?.requiredMetrics?.includes(id);
          }
        };
        for(const slot of workbookSlots(night.scoreKind)){
          control(coefficientPanel,'night-'+night.roundNumber+'-'+slot+'-metric','Statistic for the '+pilotMetricLabel(slot)+' equation',inputs[slot],value=>{
            inputs[slot]=value;
            edit('formulaInputs',{...inputs});
            showScoredMetrics();
          },{options,required:true});
        }
        const required=node('details','',coefficientPanel);
        node('summary','Required statistics',required);
        node('p','Scored statistics are required. Choose any additional values to collect for this evening.',required);
        for(const [id,label] of options)requiredControls.set(id,control(required,'night-'+night.roundNumber+'-required-'+id,label,false,selected=>{
          const ids=new Set(draft.nights?.[index]?.requiredMetrics||[]);
          if(selected)ids.add(id);else ids.delete(id);
          edit('requiredMetrics',[...ids]);
        },{type:'checkbox'}));
        showScoredMetrics();
        const titles={multiplier:'Award multiplier',tierPower:'Tier adjustment',tierWeight:'Tier weight',damageWeight:'Damage weight',killsWeight:'Kills weight',timeWeight:'Time weight'};
        for(const [key,value] of Object.entries(night.coefficients)) {
          control(coefficientPanel,'night-'+night.roundNumber+'-'+key,titles[key],value,newValue=>{
            edit('coefficients',{...draft.nights?.[index]?.coefficients,[key]:newValue});
          },{type:'number',min:0.1,max:5,step:0.1});
        }
        const evidencePanel=detail(form,'night-evidence-'+night.roundNumber,'Night '+night.roundNumber+' · '+nightLabels[index]+' evidence');
        for(const [id,label] of EVIDENCE) {
          control(evidencePanel,'night-'+night.roundNumber+'-'+id,label,draft.nights?.[index]?.evidence?.[id] || '',value=>{
            const evidence={...draft.nights?.[index]?.evidence};
            if(value)evidence[id]=value;else delete evidence[id];
            edit('evidence',evidence);
          },{options:[['','Tournament setting'],['required','Required'],['optional','Optional'],['not_collected','Do not collect']]});
        }
        for(const [key,label,type] of [['date','Date','date'],['time','Start time','time'],
          ['room','Room name','text'],['roomInstructions','Room instructions','textarea'],['pool','Calculation pool (points)','number']]) {
          if(key==='pool' && night.scoreKind==='grand')continue;
          if(!draft.training && (key==='room'||key==='roomInstructions'))continue;
          control(key==='pool'?coefficientPanel:section,'night-'+night.roundNumber+'-'+key,label,night[key],value=>edit(key,value),key==='pool'?integer(1,1000000):{type});
        }
      }
    }
    const teams=detail(form,'teams');
    control(teams,'teamSize','Players per team',draft.teamSize,v=>{draft.teamSize=v;
      if(Number.isInteger(v)&&v>=1&&v<=12) {
        draft.roster=starterRoster(v).map(slot=>draft.roster.find(p=>p.slot===slot.slot)||slot);
        mark(true);
      }else mark();
    },integer(1,12));
    field(teams,'reserves','Reserve places',integer(0,24));field(teams,'checkIn','Check-in lead (min)',integer(0,120));extra(teams,'registration_method');
    const roster=node('div','',teams);roster.id='pilot-roster';node('h3','Roster',roster);
    for(const slot of draft.roster) {
      const row=node('div','',roster);row.className='pilot-grid pilot-roster-row';
      const linked=state.participants?.find(p=>p.id===slot.participantId);
      node('span',slot.team+' · '+(slot.sample?'Sample slot':linked?.linked?'Linked':'Discord unlinked'),row);
      const name=control(row,null,'Player name',slot.name,v=>{slot.name=v;slot.sample=false;mark();},{maxLength:120});
      name.disabled=Boolean(linked);
      control(row,null,'Saved participant',slot.participantId,v=>{
        slot.participantId=v;const p=state.participants.find(p=>p.id===v);if(p){slot.name=p.name;slot.sample=false;}mark(true);
      },{options:[['','Local slot'],...(state.participants||[]).map(p=>[p.id,p.name+(p.linked?' · Linked':' · Discord unlinked')])]});
      control(row,null,'Captain',slot.captain,v=>{if(v)for(const p of draft.roster)if(p.team===slot.team)p.captain=false;slot.captain=v;mark(true);},{type:'checkbox'});
    }
    const battle=detail(form,'battle');
    field(battle,'training','Use Training Room',{type:'checkbox',structural:true});
    if(draft.training) {field(battle,'room','Room name',{maxLength:100});field(battle,'roomInstructions','Joining instructions',{type:'textarea',maxLength:1000});extra(battle,'lineup_visibility');}
    field(battle,'bans','Apply additional ship bans',{type:'checkbox',structural:true});
    for(const key of EXTRA_QUESTIONS.battle.filter(k=>k!=='lineup_visibility'))extra(battle,key);
    const score=detail(form,'scoring');
    node('p','Calculation pools determine tournament points. Actual prizes and fulfillment are separate.',score).className='help';
    node('p','Damage · Kills · Race · Grand YOLO',score);
    field(score,'pool','Calculation pool (points)',integer(1,1000000));
    field(score,'multiplier','Score multiplier',{type:'number',min:0.1,max:5,step:0.1});
    field(score,'tierPower','Tier adjustment',{type:'number',min:0.1,max:5,step:0.1});
    for(const [i,label] of ['Destroyer','Cruiser','Battleship'].entries())control(score,null,label+' weight',draft.weights[i],v=>{draft.weights[i]=v;mark();},{type:'number',min:0.1,max:5,step:0.1});
    EXTRA_QUESTIONS.scoring.forEach(k=>extra(score,k));
    const evidence=detail(form,'evidence');
    if (draft.applicationEvidencePolicyLocked) {
      node('p','Evidence and retention are inherited from Application settings when a new tournament is prepared. Approved night-specific exceptions remain available.',evidence).className='help';
      const evidenceLabels={required:'Required',optional:'Optional',not_collected:'Not collected'};
      for (const [key,label] of EVIDENCE) node('p',label+' — '+(evidenceLabels[draft.evidence[key]]||'Not collected'),evidence);
      const retentionLabels={'48_hours_after_resolution':'48 hours','7_days_after_resolution':'7 days','30_days_after_resolution':'30 days','90_days_after_resolution':'90 days'};
      const retentionLabel=retentionLabels[draft.extra?.participant_python_log_retention?.choiceId];
    node('p',retentionLabel?'Evidence retention: '+retentionLabel+' after resolution.':'Evidence retention: see the saved tournament policy.',evidence);
    } else {
      for(const [key,label] of EVIDENCE)control(evidence,key,label,draft.evidence[key],v=>{draft.evidence[key]=v;mark();},
        {options:[['required','Required'],['optional','Optional'],['not_collected','Do not collect']]});
    }
    EXTRA_QUESTIONS.evidence.filter(k=>!draft.applicationEvidencePolicyLocked || k!=='participant_python_log_retention').forEach(k=>extra(evidence,k));
    if(state.backup!=='ready' && openApplicationSettings) {
      const backup=button(evidence,'Resolve backup in application settings',goToApplicationSettings);
      backup.id='pilot-backup';
    }
    const discord=detail(form,'discord');
    if(state.discordEnabled===false) {
      node('p','Discord is disabled in the active communication mode. The organizer controls when to share updates.',discord).className='help';
    } else {
      if(draft.applicationDefaults?.workspaceGuildId) node('p','Default Discord workspace: '+draft.applicationDefaults.workspaceGuildId+'. New tournaments inherit this saved server; publication settings below remain tournament-specific.',discord).className='help';
      field(discord,'publish','Enable Discord publication',{type:'checkbox',structural:true});
      if(draft.publish)node('p','Preview and send approved updates in Administration.',discord);
    }
    field(discord,'reader','Include signed participant viewer',{type:'checkbox',structural:true});
    EXTRA_QUESTIONS.discord.forEach(k=>extra(discord,k));
    if(draft.legacy) {
      const old=node('details','',form);old.id='pilot-legacy';node('summary','Earlier saved choices',old);
      for(const [key,value] of Object.entries(draft.legacy.answers)) {
        const q=state.catalog.screens.flatMap(s=>s.questions).find(q=>q.id===key);if(!q)continue;
        if(key.startsWith('tunnel_')||key.startsWith('direct_')||key.includes('live_')||key==='streaming_enabled')continue;
        const display=item=>q.options?.find(o=>o.id===item?.choiceId)?.label+(item?.detail?' · '+item.detail:'');
        const answer=typeof value==='object'?(Array.isArray(value)?value.map(display).join(', '):value?.choiceId?display(value):'') : String(value??'');
        if(answer)node('p',(labels[key]||q.sourceTopic)+': '+answer,old);
      }
      node('p','Included in final review.',old);
    }
    const review=node('section','',form);review.id='pilot-review';review.tabIndex=-1;review.dataset.workflowPhase='review';node('h2','Review and start',review);
    const preview=node('p','',review);preview.id='pilot-review-summary';
    node('ol','',review).id='pilot-review-nights';
    if(state.discordEnabled!==false) node('p','Default Discord workspace: '+(draft.applicationDefaults?.workspaceGuildId||'configured in application settings')+'.',review);
    node('p','Starting accepts these settings and opens tournament operations after setup checks pass.',review);
    const rules=state.generalRuleSet;
    organizerRulebook(review,{request,id:draft.rulebook,change:state.accepted?null:value=>{draft.rulebook=value;mark();}});
    if (rules) node('p','General Tournament Rule Set · '+rules.title+' '+rules.version,review);
    if(draft.training)node('p',draft.room+' · '+draft.roomInstructions,review);
    for(const [label,target] of [['Edit schedule','map'],['Edit roster','roster'],['Edit communication',state.discordEnabled===false?'reader':'publish']])button(review,label,()=>openField(target));
    if(state.canRevise) button(review,'Revise setup',async()=>{
      if(busy)return;
      busy=true;render();
      try {
        state=await post('/api/setup/pilot/revise',{revision:state.revision,reviewKey:state.reviewKey});
        draft=state.draft;startError='';
      } catch(error) { startError=errorCopy[error.message]||'Reload the saved setup before editing.'; }
      finally {busy=false;render();}
    });
    const editions=node('div','',review);editions.id='pilot-rules';
    if(state.accepted&&state.discordEnabled===false) node('p','Setup accepted. Tournament activation pending.',review);
    else if(state.accepted&&state.workspaceReady) node('p','Discord workspace saved. Tournament activation pending.',review);
    else if(state.accepted) node('p','Setup accepted. Discord workspace setup is pending.',review);
    const result=node('p',startError,review);result.setAttribute('role','status');
    if(foreignRevision)button(review,'Load saved review',reloadSavedReview);
    const apply=button(review,busy?'Working…':state.accepted?'Retry activation':'Accept setup and start tournament',start);
    apply.id='pilot-start';apply.className='button primary';
    if(state.accepted||busy)form.querySelectorAll('input,select,textarea').forEach(el=>{el.disabled=true;});
    const directDetails = key => [...form.children].filter(el => el.dataset.section === key);
    const nightScoringNodes=[...form.children].filter(el=>/^coefficients-\d+$/.test(el.dataset.section||''));
    const nightEvidenceNodes=[...form.children].filter(el=>/^night-evidence-\d+$/.test(el.dataset.section||''));
    const scheduleNodes = [top,timeHelp,root.querySelector('#pilot-start-now'),root.querySelector('#pilot-new-time'),game,
      ...directDetails('schedule'),...([...form.children].filter(el => /^night-\d+$/.test(el.dataset.section || '')))];
    setupTabs = mountWorkflowTabs(form,'four-night-setup',[
      ['schedule','Schedule & Games',scheduleNodes],
      ['teams','Teams & Roster',directDetails('teams')],
      ['battle','Battle Rules',directDetails('battle')],
      ['scoring','Scoring',[...directDetails('scoring'),...nightScoringNodes]],
      ['evidence','Evidence & Appeals',[...directDetails('evidence'),...nightEvidenceNodes]],
      ['communication','Communication',directDetails('discord')],
      ['review','Review & Start',[root.querySelector('#pilot-legacy'),review]],
    ],{selected:selectedSetupTab,onChange:key=>{selectedSetupTab=key;},before:top,label:'Tournament setup'});
    root.append(createPilotRuntimeNotice());
    paintSummary();
    if(focus) {
      const target=root.querySelector('#'+CSS.escape(focus));
      if(target) {
        setupTabs.reveal(target);
        for(let parent=target;parent&&parent!==root;parent=parent.parentElement) if(parent.tagName==='DETAILS')parent.open=true;
        target.focus({preventScroll:true});
      }
    }
  }
  window.addEventListener('beforeunload',confirmPendingSave);
  render();
}

