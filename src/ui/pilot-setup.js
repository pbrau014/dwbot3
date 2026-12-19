import { EVIDENCE } from '../domain/pilot-setup.js';
import { FOUR_NIGHT_BETA_FORMAT, SINGLE_NIGHT_PILOT_FORMAT } from '../domain/four-night-beta.js';

// The reference document is independent of both the scoring profile and the governing clauses.
export function organizerRulebook(parent,{request,id='pilot',expectedHash,change}) {
  const doc=parent.ownerDocument;
  const titles={pilot:'Pilot Event',season:'Full Season'};
  const add=(target,tag,text='')=>{
    const el=doc.createElement(tag);
    el.textContent=text;
    target.append(el);
    return el;
  };
  const box=add(parent,'div');
  const details=add(box,'details');
  const summary=add(details,'summary');
  const content=add(details,'div');
  content.setAttribute('aria-live','polite');
  let revision=0;
  async function show() {
    const revisionAtOpen=++revision;
    summary.textContent='Read '+titles[id]+' rulebook';
    content.replaceChildren();
    if(!details.open) return;
    content.textContent='Loading rulebook…';
    try {
      const book=await request('/api/setup/pilot/rulebooks/'+id);
      if(revisionAtOpen!==revision) return;
      if(expectedHash && expectedHash!==book.sourceSha256) {
        content.textContent='The saved tournament used an earlier edition. Consult its original rulebook before applying these rules.';
        return;
      }
      content.replaceChildren();
      add(content,'p','Text preview · Graphics and original page layout are omitted.').className='help';
      for(const paragraph of book.paragraphs) add(content,'p',paragraph);
    } catch {
      if(revisionAtOpen!==revision) return;
      content.textContent='Rulebook unavailable. Close and reopen this preview to retry.';
    }
  }
  if(change) {
    const label=add(box,'label','Tournament rulebook');
    label.className='pilot-field';
    const select=add(label,'select');
    select.id='pilot-rulebook';
    for(const [key,title] of Object.entries(titles)) add(select,'option',title).value=key;
    select.value=id;
    select.addEventListener('change',()=>{
      id=select.value;
      change(id);
      void show();
    });
    box.prepend(label);
  }
  add(box,'p','The document selection does not change scoring, event format or saved tournament rules.').className='help';
  details.addEventListener('toggle',show);
  void show();
}

export function createPilotRuntimeNotice() {
  const usageNote=document.createElement('section');
  usageNote.className='notice';
  usageNote.setAttribute('role','note');
  const usageHeading=document.createElement('strong');
  usageHeading.textContent='Keep DWBOT running throughout the event';
  const usageCopy=document.createElement('p');
  usageCopy.textContent='Leave DWBOT open so participants can use all live features.';
  usageNote.append(usageHeading,usageCopy);
  return usageNote;
}

// Native tab panels retain all existing form controls and their event listeners.
export function mountWorkflowTabs(parent, prefix, groups, {selected, onChange, before = null, label = 'Setup sections'} = {}) {
  const doc = parent.ownerDocument || globalThis.document;
  const originalChildren = Array.from(parent.childNodes ?? parent.children);
  const anchor = before ? originalChildren.indexOf(before) : originalChildren.length;
  if(anchor < 0)throw new Error('Workflow tab insertion anchor is not a child of its container.');
  const moved = new Set(groups.flatMap(([, , nodes]) => nodes.filter(Boolean)));
  const activeElement = doc.activeElement;
  const nav = doc.createElement('nav');
  nav.className = 'setup-workflow-tabs';
  nav.setAttribute('role','tablist'); nav.setAttribute('aria-label',label);
  const entries = new Map();
  const tabbedChildren = [nav];
  for (const [key,title,nodes] of groups) {
    const tab = doc.createElement('button'); tab.type = 'button'; tab.id = prefix+'-tab-'+key;
    tab.setAttribute('role','tab'); tab.textContent = title; tab.setAttribute('aria-selected','false'); tab.tabIndex = -1;
    const panel = doc.createElement('section'); panel.id = prefix+'-panel-'+key; panel.className = 'setup-workflow-panel';
    panel.setAttribute('role','tabpanel'); panel.setAttribute('aria-labelledby',tab.id); panel.tabIndex = 0; panel.hidden = true;
    tab.setAttribute('aria-controls',panel.id);
    nav.append(tab); tabbedChildren.push(panel);
    panel.append(...nodes.filter(Boolean)); entries.set(key,{tab,panel});
    tab.addEventListener('click',() => select(key));
    tab.addEventListener('keydown',event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const keys = [...entries.keys()], index = keys.indexOf(key), count = keys.length;
      const next = {ArrowRight:(index+1)%count,ArrowLeft:(index+count-1)%count,Home:0,End:count-1}[event.key];
      if (next === undefined) return;
      event.preventDefault(); select(keys[next],true);
    });
  }
  parent.replaceChildren(...originalChildren.slice(0,anchor).filter(node=>!moved.has(node)),...tabbedChildren,...originalChildren.slice(anchor).filter(node=>!moved.has(node)));
  function select(key, focus = false) {
    if (!entries.has(key)) return false;
    const focusWillBeHidden = Boolean(doc.activeElement) && [...entries].some(([name,{panel}])=>name!==key && panel.contains(doc.activeElement));
    for (const [name,{tab,panel}] of entries) {
      const active = name === key;
      tab.setAttribute('aria-selected',String(active)); tab.tabIndex = active ? 0 : -1; panel.hidden = !active;
    }
    onChange?.(key);
    if (focus || focusWillBeHidden) entries.get(key).tab.focus({preventScroll:true});
    return true;
  }
  function reveal(node) {
    if (!node) return false;
    for (const [key,{panel}] of entries) if (panel.contains(node)) return select(key);
    return false;
  }
  select(entries.has(selected) ? selected : entries.keys().next().value);
  if(activeElement && activeElement.isConnected && activeElement.closest?.('[hidden]')===null)activeElement.focus?.({preventScroll:true});
  return {select,reveal};
}

const setupPhases = [
  ['configuration', 'Tournament settings', 'name'],
  ['discord', 'Tournament communication', 'publish'],
  ['review', 'Review and acceptance', 'review'],
  ['activation', 'Activation', 'start'],
];

export function createPilotProgress(parent, openField) {
  const progress = document.createElement('ol');
  progress.className = 'pilot-progress';
  progress.setAttribute('aria-label', 'Tournament setup stages');
  for (const [phase, label, target] of setupPhases) {
    const item = document.createElement('li');
    item.dataset.phase = phase;
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'button secondary';
    link.textContent = label;
    link.addEventListener('click', () => openField(link.dataset.target || target));
    const state = document.createElement('span');
    state.id = `pilot-stage-${phase}`;
    link.setAttribute('aria-describedby', state.id);
    item.append(link, state);
    progress.append(item);
  }
  const status = document.createElement('p');
  status.id = 'pilot-progress-summary';
  status.setAttribute('role', 'status');
  parent.append(progress, status);
}

export function paintPilotProgress(root, { issues, accepted, workspaceReady, applicationReady, backupReady, busy, saveError }) {
  const issuePhase = (field) => root.querySelector(`#pilot-${CSS.escape(field)}`)?.closest('[data-workflow-phase]')?.dataset.workflowPhase || 'configuration';
  const settingsIssue = issues.find(({ field }) => issuePhase(field) === 'configuration');
  const discordIssue = issues.find(({ field }) => issuePhase(field) === 'discord');
  const reviewIssue = issues.find(({ field }) => issuePhase(field) === 'review');
  const configState = !accepted && settingsIssue ? 'Needs attention' : 'Ready';
  const discordState = accepted ? (workspaceReady ? 'Ready' : 'Pending') : discordIssue ? 'Needs attention' : applicationReady ? 'Ready' : 'Pending';
  const reviewState = accepted ? 'Accepted' : settingsIssue || discordIssue || saveError ? 'Pending' : reviewIssue ? 'Needs attention' : 'Ready to review';
  const activationState = !backupReady ? 'Local backup pending' : accepted && workspaceReady ? 'Ready to retry' : 'Pending';
  const next = accepted && !backupReady ? ['Check local backup', 'backup', 'activation']
    : accepted ? ['Retry activation', 'start', 'activation']
    : saveError ? ['Resolve save error', 'save-retry', 'configuration']
    : settingsIssue ? [settingsIssue.label, settingsIssue.field, 'configuration']
    : discordIssue ? [discordIssue.label, discordIssue.field, 'discord']
    : !backupReady ? ['Check local backup', 'backup', 'activation']
    : reviewIssue ? [reviewIssue.label, reviewIssue.field, 'review']
    : ['Review and start', 'review', 'review'];

  for (const [index, [phase, , target]] of setupPhases.entries()) {
    const item = root.querySelector(`[data-phase="${phase}"]`);
    item.querySelector('span').textContent = [configState, discordState, reviewState, activationState][index];
    item.querySelector('button').dataset.target = [settingsIssue?.field, discordIssue?.field || (root.querySelector('#pilot-publish') ? 'publish' : 'reader'), reviewIssue?.field, backupReady ? 'start' : 'backup'][index] || target;
    if (phase === next[2]) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  }
  const status = root.querySelector('#pilot-progress-summary');
  const summary = busy ? 'Working…' : `Next step — ${next[0]}`;
  if (status.textContent !== summary) status.textContent = summary;
  const action = root.querySelector('#pilot-next-action');
  action.textContent = next[0];
  action.dataset.target = next[1];
  action.disabled = busy;
}

export function communicationControl(request, initial) {
  const section = document.createElement('section');
  const label = document.createElement('label');
  const select = document.createElement('select');
  select.id = 'communication-mode';
  label.textContent = 'Communication mode';
  label.append(select);
  const modes = new Map([
    ['hybrid','Hybrid (Discord and tunnel)'], ['tunnel','Tunnel only'],
    ['discord','Discord only'], ['offline','Offline (local only)'],
  ]);
  for (const [value,text] of modes) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    select.append(option);
  }
  const save = document.createElement('button');
  save.type = 'button';
  save.textContent = 'Save communication mode';
  save.className = 'button secondary';
  const message = document.createElement('p');
  message.setAttribute('role','status');
  section.append(label,save,message);
  const loadInbox=document.createElement('button');
  loadInbox.type='button';loadInbox.textContent='Review Reader messages';
  const inbox=document.createElement('div');
  const moreInbox=document.createElement('button'),shown=new Set();
  moreInbox.type='button';moreInbox.hidden=true;moreInbox.textContent='Older Reader messages';
  loadInbox.onclick=()=>readInbox();
  async function readInbox(before){
    moreInbox.disabled=true;
    loadInbox.disabled=true;
    try{
      const data=await request('/api/setup/reader-inbox'+(before?'?before='+encodeURIComponent(before):''));
      if(!before){inbox.replaceChildren();shown.clear();}
      moreInbox.hidden=!data.before;
      moreInbox.onclick=()=>readInbox(data.before);
      moreInbox.textContent='Older Reader messages';
      if(!data.messages.length&&!before)inbox.textContent='No Reader messages.';
      for(const row of data.messages){
        if(shown.has(row.id))continue;
        shown.add(row.id);
        const item=document.createElement('p');
        item.textContent=[row.eventCode,row.kind,row.author,row.createdAt,row.content].join(' · ');
        inbox.append(item);
        if(row.reply){item.textContent+=' · Organizer reply: '+row.reply;continue;}
        const input=document.createElement('textarea');
        input.maxLength=1200;input.setAttribute('aria-label','Reply to '+row.author);
        const send=document.createElement('button');
        send.type='button';send.textContent=row.kind==='chat'?'Reply to all Reader participants':'Reply privately';
        send.onclick=async()=>{
          if(!input.value.trim())return;
          send.disabled=true;
          try{
            await request('/api/setup/reader-inbox',{method:'POST',body:JSON.stringify({id:row.id,content:input.value})});
            item.textContent+=' · Organizer reply: '+input.value;input.remove();send.remove();
          }catch{send.textContent='Reply unconfirmed. Refresh inbox.';}
        };
        inbox.append(input,send);
      }
    }catch{if(!before)inbox.textContent='Inbox unavailable. Retry.';else moreInbox.textContent='Retry older messages';}
    finally{loadInbox.disabled=false;moreInbox.disabled=false;}
  };
  const review=document.createElement('div');
  section.append(loadInbox,inbox,moreInbox,review);
  let state, reloadMode=false;
  function paint(next) {
    state = next;
    if (!modes.has(state?.activeMode) || !modes.has(state?.mode)) {
      message.textContent = 'Could not read the active mode. Reopen settings to retry.';
      select.disabled = save.disabled = true;
      return;
    }
    reloadMode=false;
    save.textContent='Save communication mode';
    review.inert=false;
    if(review.replaceChildren)review.replaceChildren();
    if(state.review){
      const {events,targets,origin,digest,approved}=state.review;
      const summary=document.createElement('p');
      summary.textContent=['Offline synchronization review',
        ...events.map(e=>e.code+' · '+e.status+' · '+e.submissions+' submissions, '+e.scores+' scores, '+e.corrections+' corrections'),
        approved?'Destinations approved.':'Confirm every destination before reconnecting.'
      ].filter(Boolean).join(' | ');
      const accept=document.createElement('button');
      accept.type='button';accept.disabled=approved;
      accept.textContent=approved?'Approved. Restart to reconnect.':'Approve synchronization on restart';
      accept.onclick=async()=>{
        if(accept.disabled)return;
        accept.disabled=select.disabled=save.disabled=true;
        for(const input of checks)input.disabled=true;
        try{paint(await request('/api/setup/communication-mode',{method:'POST',body:JSON.stringify({approveDigest:digest})}));}
        catch{
          save.disabled=select.disabled=false;
          message.textContent='Approval not confirmed. Reload the current destinations and review them again.';
          accept.textContent='Reload synchronization review';
          accept.disabled=false;
          accept.onclick=async()=>{
            if(accept.disabled)return;
            accept.disabled=true;
            try{paint(await request('/api/setup/communication-mode'));}
            catch{message.textContent='Could not reload. Check the organizer connection and try again.';accept.disabled=false;}
          };
        }
      };
      review.append(summary);
      const checks=[];
      const destinations=targets.map(row=>row.eventCode+' · '+row.purpose+' → '+row.destination+' · revision '+row.published+' → '+row.revision);
      if(origin)destinations.push('Reader → '+origin);
      for(const destination of destinations){
        if(approved){
          const line=document.createElement('p');
          line.textContent='Approved · '+destination;
          review.append(line);
          continue;
        }
        const label=document.createElement('label');
        const check=document.createElement('input');check.type='checkbox';
        check.onchange=()=>{accept.disabled=checks.some(input=>!input.checked);};
        checks.push(check);label.append(check,' Reviewed '+destination);review.append(label);
      }
      accept.disabled=approved||checks.length>0;
      review.append(accept);
    }
    select.value = state.mode;
    select.disabled = save.disabled = false;
    if(state.review?.approved){
      message.textContent='Still offline. Restart DWBot to reconnect in '+modes.get(state.mode)+' mode. Changed results or destinations require another review.';
      return;
    }
    if(state.review&&!state.review.approved){message.textContent='Offline until you review and approve synchronization.';return;}
    message.textContent = 'Active mode: ' + modes.get(state.activeMode) + '. ' +
      (state.restartRequired ? 'Restart DWBot to apply ' + modes.get(state.mode) + '. Current connections remain active until restart.'
        : 'Mode changes take effect after restarting DWBot.');
  }
  paint(initial);
  save.onclick = async () => {
    if (save.disabled) return;
    select.disabled = save.disabled = true;
    review.inert=true;
    try {
      if(reloadMode){
        paint(await request('/api/setup/communication-mode'));
        return;
      }
      paint(await request('/api/setup/communication-mode', {method:'POST',
        body:JSON.stringify({mode:select.value,revision:state.revision})}));
    } catch {
      message.textContent = reloadMode ? 'Could not reload. Check the organizer connection and try again.'
        : 'Save could not be confirmed. Reload the saved mode before making further changes.';
      reloadMode=true;
      review.replaceChildren();
      save.textContent='Reload communication mode';
      save.disabled=false;
    }
  };
  return section;
}

export async function mountPilotSetup(options) {
  const {root,request,initialState}=options;
  const preferencesPath = '/api/setup/application-preferences';
  async function showApplicationSettings(returnToOrganizer = null, draftDefaults = null) {
    const returningToOrganizer = typeof returnToOrganizer === 'function' && returnToOrganizer !== choose;
    let preferences = await request(preferencesPath);
    const mode = await request('/api/setup/communication-mode').catch(() => null);
    const discordEnabled = !['offline','tunnel'].includes(mode?.activeMode);
    const communication = communicationControl(request,mode);
    const heading = document.createElement('h1');
    heading.textContent = 'DWBOT application settings';
    heading.tabIndex = -1;
    const readiness = document.createElement('section');
    readiness.className = 'setup-final-readiness';
    readiness.setAttribute('aria-label','Application readiness');
    const readinessHeading = document.createElement('h2');
    readinessHeading.textContent = 'Application readiness';
    const readinessStatus = document.createElement('p');
    readinessStatus.className = 'application-readiness-summary'; readinessStatus.setAttribute('role','status');
    readinessStatus.textContent = 'Checking application readiness…';
    const readinessChecks = document.createElement('ul');
    readinessChecks.className = 'application-readiness-checks'; readinessChecks.hidden = true;
    const readyDetails = document.createElement('details'); readyDetails.hidden = true;
    readyDetails.className = 'application-completed-checks';
    const readySummary = document.createElement('summary');
    readySummary.textContent = 'Completed checks';
    const completedChecks = document.createElement('ul'); completedChecks.className = 'application-readiness-checks';
    readyDetails.append(readySummary, completedChecks);
    const retryReadiness = document.createElement('button'); retryReadiness.type = 'button';
    retryReadiness.className = 'button secondary'; retryReadiness.textContent = 'Retry readiness check'; retryReadiness.hidden = true;
    readiness.append(readinessHeading,readinessStatus,retryReadiness,readinessChecks,readyDetails);
    const form = document.createElement('form');
    form.id = 'application-defaults-form';
    form.noValidate=true;
    const hostHeading = document.createElement('h2'); hostHeading.textContent = 'Host preferences';
    const navigation = document.createElement('div'); navigation.className = 'application-continue-actions';
    let returnButton = null;
    const label = document.createElement('label');
    label.textContent = 'Default time zone for new tournaments';
    const zone = document.createElement('input');
    zone.value = preferences.timezone;
    zone.required = true;
    zone.maxLength = 100;
    zone.setAttribute('form',form.id);
    label.append(zone);
    const retentionLabel = document.createElement('label');
    retentionLabel.textContent = 'How long do you want to hold tournament data for?';
    const retention = document.createElement('select');
    retention.id = 'application-retention-period';
    retention.setAttribute('form', form.id);
    for (const [value, title] of [['48_hours_after_resolution','48 hours'],['7_days_after_resolution','7 days'],['30_days_after_resolution','30 days'],['90_days_after_resolution','90 days']]) {
      const option = document.createElement('option');
      option.value = value; option.textContent = title; retention.append(option);
    }
    retentionLabel.append(retention);
    const policy = document.createElement('p');
    policy.className = 'help';
    policy.textContent = 'Eligible evidence is retained after event archival and resolution. Scores and audit records remain permanent; open reviews, appeals and preservation holds block cleanup.';
    const evidenceGroup = document.createElement('fieldset');
    evidenceGroup.id = 'application-evidence-options';
    const legend = document.createElement('legend');
    legend.textContent = 'What evidence would you like to collect?';
    const evidenceHelp = document.createElement('p');
    evidenceHelp.className = 'help';
    evidenceHelp.textContent = 'Select at least one evidence type. The Reader extracts battle measurements locally. Only the confirmed score and battle reference are submitted. Screenshots support manual review. Automated OCR and replay score extraction remain on hold.';
    evidenceGroup.append(legend, evidenceHelp);
    const evidenceInputs = new Map();
    for (const [key, name] of EVIDENCE) {
      const label = document.createElement('label');
      const input = document.createElement('input'); input.type = 'checkbox'; input.name = key;
      input.setAttribute('form', form.id);
      label.append(input,document.createTextNode(key === 'python_log' ? 'Verified battle measurement from local python.log' : 'Screenshot attachment · ' + name));
      evidenceGroup.append(label); evidenceInputs.set(key,input);
    }
    function paintDataPreferences() {
      retention.value = preferences.retention || '48_hours_after_resolution';
      for (const [key,input] of evidenceInputs) input.checked = ['required','optional'].includes(preferences.evidence?.[key] ?? (key === 'python_log' ? 'required' : 'optional'));
    }
    paintDataPreferences();
    const startupLabel = document.createElement('label');
    const startupDefault = document.createElement('input');
    startupDefault.type = 'checkbox';
    startupDefault.setAttribute('form',form.id);
    startupDefault.checked = preferences.startWithWindows === true;
    startupLabel.className = 'application-checkbox';
    startupLabel.append(startupDefault,document.createTextNode('Start DWBOT automatically when I sign in to Windows'));
    const save = document.createElement('button');
    save.id='application-save-defaults';save.type='submit';
    save.setAttribute('aria-keyshortcuts','Control+S');
    save.className = 'button primary';
    save.textContent = 'Save application defaults';
    const message = document.createElement('p');
    message.setAttribute('role','status');
    form.append(hostHeading,label,startupLabel,save,message,navigation);
    const defaultsFingerprint = () => JSON.stringify([zone.value,retention.value,startupDefault.checked,[...evidenceInputs].map(([key,input])=>[key,input.checked])]);
    let savedDefaultsFingerprint = defaultsFingerprint();
    const defaultsChanged = () => defaultsFingerprint() !== savedDefaultsFingerprint;
    const stopReadiness = () => { clearTimeout(readinessTimer); readinessVersion++; };
    const warnUnsavedDefaults = event => {
      if (form.isConnected && (defaultsChanged() || save.disabled)) { event.preventDefault(); event.returnValue = ''; }
    };
    const mayLeaveDefaults = () => {
      if (save.disabled) { message.textContent = 'Finish saving application defaults first.'; return false; }
      return !defaultsChanged() || globalThis.window?.confirm?.('Leave application settings without saving your changes to the defaults?') === true;
    };
    if (returningToOrganizer) {
      returnButton = document.createElement('button');
      returnButton.type = 'button';
      returnButton.className = 'button secondary';
      returnButton.textContent = 'Return to tournament setup';
      returnButton.disabled = true;
      returnButton.onclick = () => {
        if (returnButton.disabled || !mayLeaveDefaults()) return;
        stopApprovalAutoCheck(); stopReadiness();
        globalThis.window?.removeEventListener('beforeunload',warnUnsavedDefaults);
        returnToOrganizer().catch(() => { if(form.isConnected){globalThis.window?.addEventListener('beforeunload',warnUnsavedDefaults); message.textContent = 'Could not reopen tournament setup. Try again.'; void refreshReadiness().catch(()=>{});} });
      };
      navigation.append(returnButton);
    } else {
      const proceed = document.createElement('button');
      proceed.type = 'button';
      proceed.className = 'button primary';
      proceed.textContent = 'Continue to tournament selection';
      proceed.dataset.applicationContinue = 'true';
      proceed.disabled = true;
      proceed.onclick = () => {
        if (proceed.disabled || !mayLeaveDefaults()) return;
        stopApprovalAutoCheck(); stopReadiness();
        globalThis.window?.removeEventListener('beforeunload',warnUnsavedDefaults);
        choose().catch(() => { if(form.isConnected){globalThis.window?.addEventListener('beforeunload',warnUnsavedDefaults); message.textContent = 'Could not open tournament selection. Refresh DWBOT and retry.'; void refreshReadiness().catch(()=>{});} });
      };
      navigation.append(proceed);
      readiness.dataset.continueButton = 'true';
    }
    const discord = document.createElement('section'); discord.className = 'application-discord-settings';
    const discordHeading = document.createElement('h2');
    discordHeading.textContent = 'Discord bot connection';
    const discordStatus = document.createElement('p');
    discordStatus.setAttribute('role','status');
    const credentialForm = document.createElement('form');
    const credentialLabel = document.createElement('label');
    credentialLabel.textContent = 'Discord bot token';
    const token = document.createElement('input');
    token.type = 'password';
    token.autocomplete = 'new-password';
    token.required = true;
    credentialLabel.append(token);
    const verify = document.createElement('button');
    verify.className = 'button secondary';
    verify.textContent = 'Verify and save token';
    credentialForm.append(credentialLabel,verify);
    credentialForm.hidden = true;
    discord.append(discordHeading,discordStatus,credentialForm);
    const workspaceHeading = document.createElement('h3');
    workspaceHeading.textContent = 'Default Discord workspace';
    const workspaceStatus = document.createElement('p');
    workspaceStatus.setAttribute('role','status');
    const workspaceForm = document.createElement('form');
    const workspaceFields = {};
    for (const [key,labelText,placeholder] of [
      ['server','Discord server name or ID',''],['owner','Organizer Discord name or ID',''],
      ['adminRoles','Administrator role IDs','Optional, comma separated'],
      ['playerRoles','Participant role IDs','Optional, comma separated'],
    ]) {
      const label = document.createElement('label');
      label.textContent = labelText;
      const input = document.createElement('input');
      input.name = key;
      input.maxLength = key.endsWith('Roles') ? 1200 : 100;
      input.placeholder = placeholder;
      if (['server','owner'].includes(key)) input.required = true;
      label.append(input);
      workspaceForm.append(label);
      workspaceFields[key] = input;
    }
    const workspaceActions = document.createElement('div');
    workspaceActions.className = 'action-row';
    const checkWorkspace = document.createElement('button');
    checkWorkspace.type = 'button';
    checkWorkspace.className = 'button secondary';
    checkWorkspace.textContent = 'Check Discord access';
    checkWorkspace.disabled = true;
    const prepareWorkspace = document.createElement('button');
    prepareWorkspace.type = 'button';
    prepareWorkspace.className = 'button secondary';
    prepareWorkspace.textContent = 'Prepare Discord approval';
    prepareWorkspace.disabled = true;
    const saveWorkspace = document.createElement('button');
    saveWorkspace.type = 'submit';
    saveWorkspace.className = 'button primary';
    saveWorkspace.textContent = 'Save default workspace';
    saveWorkspace.disabled = true;
    workspaceActions.append(checkWorkspace,prepareWorkspace,saveWorkspace);
    const approval = document.createElement('a');
    approval.hidden = true;
    approval.target = '_blank';
    approval.rel = 'noopener noreferrer';
    const workspaceMessage = document.createElement('p');
    workspaceMessage.setAttribute('role','status');
    const roleDiscovery = document.createElement('details');
    roleDiscovery.hidden = true;
    const roleDiscoverySummary = document.createElement('summary');
    roleDiscoverySummary.textContent = 'Choose roles by name';
    roleDiscovery.append(roleDiscoverySummary);
    function invalidateWorkspaceCheck() {
      workspaceCheckRevision++;
      discordAccessReady = false;
      saveWorkspace.disabled = true;
      consent.checked = false;
      approval.hidden = true;
      approval.removeAttribute('href');
      stopApprovalAutoCheck();
      workspaceMessage.textContent = 'Workspace details changed. Check Discord access again before saving.';
    }
    function renderDiscoveredRoles(roles) {
      const safeRoles = Array.isArray(roles) ? roles.filter(role => role && /^\d{17,24}$/.test(role.id || '') && typeof role.name === 'string' && role.name.length <= 100) : [];
      roleDiscovery.hidden = safeRoles.length === 0;
      roleDiscovery.replaceChildren(roleDiscoverySummary);
      for (const [field,title] of [['adminRoles','Administrator roles'],['playerRoles','Participant roles']]) {
        const group = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.textContent = title;
        group.append(legend);
        for (const role of safeRoles) {
          const label = document.createElement('label');
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.checked = workspaceFields[field].value.split(',').map(value=>value.trim()).includes(role.id);
          checkbox.addEventListener('change',() => {
            const selected = new Set(workspaceFields[field].value.split(',').map(value=>value.trim()).filter(Boolean));
            if (checkbox.checked) selected.add(role.id); else selected.delete(role.id);
            workspaceFields[field].value = [...selected].join(', ');
            invalidateWorkspaceCheck();
          });
          label.append(checkbox,document.createTextNode(' '+role.name));
          group.append(label);
        }
        roleDiscovery.append(group);
      }
    }
    for (const [key,field] of Object.entries(workspaceFields)) field.addEventListener('input',() => {
      invalidateWorkspaceCheck();
      if (key === 'server') renderDiscoveredRoles([]);
    });
    const channels = document.createElement('details'); channels.className = 'application-discord-channels';
    const channelSummary = document.createElement('summary'); channelSummary.textContent = 'Standard Discord channels and permissions';
    const channelIntro = document.createElement('p');
    channelIntro.textContent = 'After authorization, DWBOT creates the standard tournament category and these fixed channels:';
    const channelList = document.createElement('ul');
    for (const text of ['#tournament-information — approved updates','#tournament-chat — conversation','#tournament-help — support','#admin-operations — private administration','#replay-intake — private, reserved']) {
      const row = document.createElement('li'); row.textContent = text; channelList.append(row);
    }
    const channelNote = document.createElement('p');
    channelNote.textContent = 'Channel names and purposes are fixed. Existing tournaments retain their saved channel bindings. DWBOT does not rename existing channels.';
    channels.append(channelSummary,channelIntro,channelList,channelNote);

    const approvalLabel = document.createElement('label');
    const consent = document.createElement('input');
    consent.type = 'checkbox'; consent.required = true;
    approvalLabel.className = 'application-checkbox';
    approvalLabel.append(consent,document.createTextNode('I authorize DWBOT to create the listed channels and register participant commands in this server.'));
    workspaceForm.append(approvalLabel);
    workspaceForm.append(workspaceActions,roleDiscovery,approval,workspaceMessage);
    const editWorkspace = document.createElement('button');
    editWorkspace.type = 'button';
    editWorkspace.className = 'button secondary';
    editWorkspace.textContent = 'Configure or replace workspace';
    let workspaceList = [];
    let discordAccessReady = false, workspaceCheckRevision = 0;
    let workspaceCheckInFlight = false, workspaceSaveInFlight = false;
    let verifiedDiscordCredential = false;
    let approvalAutoCheck = null;
    function stopApprovalAutoCheck() {
      if (approvalAutoCheck) document.removeEventListener('visibilitychange',approvalAutoCheck);
      approvalAutoCheck = null;
    }
    async function refreshWorkspace() {
      const revision=workspaceCheckRevision;
      const result = await request('/api/setup/discord-workspace');
      if(!form.isConnected||revision!==workspaceCheckRevision)return;
      workspaceList = Array.isArray(result.workspaces) ? result.workspaces : [];
      if (workspaceList.length === 1) {
        const workspace = workspaceList[0];
        workspaceStatus.textContent = `Saved default server ${workspace.guildId}; category ${workspace.categoryName}. New tournaments inherit this workspace.`;
        if (!workspaceFields.server.value) workspaceFields.server.value = workspace.guildId;
        if (!workspaceFields.owner.value) workspaceFields.owner.value = workspace.ownerDiscordUserId || '';
        if (!workspaceFields.adminRoles.value) workspaceFields.adminRoles.value = (workspace.roles || []).filter(role=>role.kind==='administrator').map(role=>role.roleId).join(', ');
        if (!workspaceFields.playerRoles.value) workspaceFields.playerRoles.value = (workspace.roles || []).filter(role=>role.kind==='participant').map(role=>role.roleId).join(', ');
        workspaceForm.hidden = true;
        editWorkspace.hidden = false;
      } else {
        const prior = draftDefaults?.discord || {};
        if (!workspaceFields.server.value) workspaceFields.server.value = prior.server || '';
        if (!workspaceFields.owner.value) workspaceFields.owner.value = prior.owner || '';
        if (!workspaceFields.adminRoles.value) workspaceFields.adminRoles.value = prior.adminRoles || '';
        if (!workspaceFields.playerRoles.value) workspaceFields.playerRoles.value = prior.playerRoles || '';
        workspaceStatus.textContent = workspaceList.length > 1
          ? 'More than one workspace is saved. Configure a single default workspace before creating tournaments.'
          : 'Set up the Discord workspace once. New tournaments will inherit it.';
        workspaceForm.hidden = false;
        channels.open=true;
        editWorkspace.hidden = true;
      }
    }
    editWorkspace.onclick = () => {
      if(workspaceSaveInFlight)return;
      workspaceForm.hidden = !workspaceForm.hidden;
      if(!workspaceForm.hidden){channels.open=true;workspaceFields.server.focus();}
    };
    async function checkDiscordWorkspace(action) {
      const revision = workspaceCheckRevision;
      const server = workspaceFields.server.value.trim();
      const target = /^\d{17,24}$/.test(server) ? {guildId:server,guildName:''} : {guildId:'',guildName:server};
      const result = await request('/api/setup/discord-authorization',{method:'POST',body:JSON.stringify({action,...target,existingChannelId:'',includeDetails:true})});
      if(revision!==workspaceCheckRevision||!form.isConnected)return;
      if (action === 'prepare') {
        approval.href = result.url;
        approval.textContent = 'Open Discord approval';
        approval.hidden = false;
        workspaceMessage.textContent = 'Approve the requested DWBOT server access. DWBOT checks it automatically when you return.';
        stopApprovalAutoCheck();
        approvalAutoCheck = () => {
          if (document.visibilityState !== 'visible') return;
          stopApprovalAutoCheck();
          if (verifiedDiscordCredential && !workspaceForm.hidden) void runWorkspaceCheck();
        };
        document.addEventListener('visibilitychange',approvalAutoCheck);
        return;
      }
      discordAccessReady = result.ready === true;
      saveWorkspace.disabled = !discordAccessReady;
      if (typeof result.serverName === 'string' && result.serverName.trim()) workspaceStatus.textContent = `Connected to ${result.serverName.trim()}.`;
      renderDiscoveredRoles(result.roles);
      workspaceMessage.textContent = discordAccessReady
        ? 'Discord access is ready. Save the workspace to make it the default for new tournaments.'
        : 'Discord access is not ready. Check the bot permissions and try again.';
    }
    async function runWorkspaceCheck() {
      if (!verifiedDiscordCredential || workspaceCheckInFlight || workspaceSaveInFlight) return;
      if(!workspaceFields.server.reportValidity())return;
      workspaceCheckInFlight = true;
      const revision=workspaceCheckRevision;
      discordAccessReady=false; saveWorkspace.disabled=true;
      checkWorkspace.disabled=true; prepareWorkspace.disabled=true;
      workspaceMessage.textContent='Checking access to the selected Discord server…';
      try { await checkDiscordWorkspace('check'); }
      catch { if(revision===workspaceCheckRevision){discordAccessReady=false;saveWorkspace.disabled=true;workspaceMessage.textContent='Discord access could not be checked. Verify the server name and bot token, then retry.';} }
      finally { workspaceCheckInFlight=false;checkWorkspace.disabled=!verifiedDiscordCredential;prepareWorkspace.disabled=!verifiedDiscordCredential; }
    }
    checkWorkspace.onclick = () => runWorkspaceCheck();
    prepareWorkspace.onclick = async () => {
      if(!verifiedDiscordCredential||workspaceCheckInFlight||workspaceSaveInFlight||!workspaceFields.server.reportValidity())return;
      workspaceCheckInFlight=true;
      const revision=workspaceCheckRevision;
      discordAccessReady=false;saveWorkspace.disabled=true;
      prepareWorkspace.disabled=true;checkWorkspace.disabled=true;
      try { await checkDiscordWorkspace('prepare'); }
      catch { if(revision===workspaceCheckRevision)workspaceMessage.textContent='Discord approval could not be prepared. Verify the server and retry.'; }
      finally { workspaceCheckInFlight=false;prepareWorkspace.disabled=!verifiedDiscordCredential;checkWorkspace.disabled=!verifiedDiscordCredential; }
    };
    workspaceForm.onsubmit = async event => {
      event.preventDefault();
      if (!verifiedDiscordCredential || !discordAccessReady || !consent.checked || saveWorkspace.disabled || workspaceSaveInFlight || workspaceCheckInFlight) return;
      workspaceSaveInFlight=true;
      saveWorkspace.disabled = true; editWorkspace.disabled=true;
      const disabledBefore=[...workspaceForm.querySelectorAll('input,button,select')].filter(field=>!field.disabled);
      for(const field of disabledBefore)field.disabled=true;
      let saved=false;
      const server = workspaceFields.server.value.trim();
      const ids = key => workspaceFields[key].value.split(',').map(value=>value.trim()).filter(Boolean);
      try {
        await request('/api/setup/discord-workspace',{method:'POST',body:JSON.stringify({
          guildId:/^\d{17,24}$/.test(server)?server:'',guildName:/^\d{17,24}$/.test(server)?'':server,
          existingChannelId:'',ownerUserId:workspaceFields.owner.value.trim(),categoryName:'DWBOT Tournament',
          administratorRoleIds:ids('adminRoles'),participantRoleIds:ids('playerRoles'),includeReplayIntake:true,
          enableReplayRelay:false,enableParticipantCommands:true,confirmCreate:true,
        })});
        saved=true;discordAccessReady=false;consent.checked=false;
        workspaceMessage.textContent='Default Discord workspace saved.';
        await refreshWorkspace().catch(()=>{workspaceMessage.textContent='Workspace saved, but its current status could not be reloaded. Reopen application settings before making another change.';});
        await refreshReadiness().catch(()=>{});
      } catch {
        workspaceMessage.textContent='The workspace save was not confirmed. Check Discord access and reload the saved workspace before retrying.';
        discordAccessReady=false;consent.checked=false;
      } finally {
        workspaceSaveInFlight=false;editWorkspace.disabled=false;
        for(const field of disabledBefore)field.disabled=false;
        saveWorkspace.disabled=true;
        checkWorkspace.disabled=prepareWorkspace.disabled=!verifiedDiscordCredential;
        if(saved)workspaceCheckRevision++;
      }
    };
    discord.append(workspaceHeading,workspaceStatus,channels,editWorkspace,workspaceForm);
    if (discordEnabled) void refreshWorkspace().catch(()=>{workspaceStatus.textContent='Could not load the saved Discord workspace. Refresh application settings to retry.';});
    const storage = document.createElement('section'); storage.className = 'application-backup-status';
    const storageHeading = document.createElement('h3');
    storageHeading.textContent = 'Automatic local protection';
    const backupStatus = document.createElement('p');
    backupStatus.setAttribute('role','status');
    const retryBackup = document.createElement('button');
    retryBackup.type = 'button';
    retryBackup.textContent = 'Retry local backup';
    retryBackup.className = 'button secondary';
    retryBackup.hidden = true;
    const backupPolicy = document.createElement('p'); backupPolicy.className = 'help'; backupPolicy.textContent = 'Automatic backup every six hours; up to five verified managed copies.';
    storage.append(storageHeading,backupStatus,backupPolicy,retryBackup);
    const usage = createPilotRuntimeNotice();
    const windowsHelp = document.createElement('p');
    windowsHelp.textContent = 'When AutoStart is off, open DWBOT after signing in. To uninstall an installed copy, use Windows Settings > Apps > Installed apps and choose whether to keep tournament data.';
    usage.append(windowsHelp);
    const dataSettings = document.createElement('section');
    dataSettings.id = 'application-data-settings';
    dataSettings.setAttribute('aria-label','Tournament data and evidence defaults');
    const retentionSettings = document.createElement('section');
    retentionSettings.className = 'application-data-question';
    retentionSettings.append(retentionLabel,policy,storage);
    const maintenance = document.createElement('details');
    maintenance.id = 'application-maintenance-details';
    const maintenanceSummary = document.createElement('summary');
    maintenanceSummary.textContent = 'Backups, recovery and maintenance';
    maintenance.append(maintenanceSummary);
    if (typeof options.attachMaintenance === 'function') retentionSettings.append(maintenance);
    dataSettings.append(retentionSettings,evidenceGroup);
    options.parkMaintenance?.();
    root.replaceChildren(heading,communication,readiness,discord,dataSettings,usage,form);
    if (!discordEnabled) {
      const note = document.createElement('p');
      note.textContent = 'Discord is disabled in the active mode.';
      discord.replaceChildren(note);
    }
    options.attachMaintenance?.(maintenance);
    if (typeof options.attachMaintenance === 'function') { heading.focus(); globalThis.window?.addEventListener('beforeunload',warnUnsavedDefaults); }
    let releaseSection = null;
    if (typeof options.updateReleasePreference === 'function') {
      const release = document.createElement('section'); releaseSection = release; release.className = 'setup-release-preferences';
      const title = document.createElement('h2'); title.textContent = 'Release notifications';
      const label = document.createElement('label'); label.textContent = 'Notify me about';
      const select = document.createElement('select'); select.id = 'release-channel'; select.disabled = true;
      for (const [value, text] of [['stable','Stable releases'],['beta','Stable and Beta releases']]) {
        const option = document.createElement('option'); option.value = value; option.textContent = text; select.append(option);
      }
      label.append(select);
      const status = document.createElement('p'); status.id = 'release-preference-status'; status.className = 'help'; status.setAttribute('role','status'); status.textContent = 'Checking saved preference…';
      const retry = document.createElement('button'); retry.id = 'release-preference-retry'; retry.type = 'button'; retry.className = 'button secondary'; retry.textContent = 'Retry release check';
      retry.onclick = () => { void options.updateReleasePreference(); };
      select.onchange = () => { void options.updateReleasePreference(select.value); };
      release.append(title,label,status,retry); root.insertBefore(release,usage);
      void options.updateReleasePreference();
    }
    const settingsTabs = mountWorkflowTabs(root,'application-settings',[
      ['host','Host & Updates',[hostHeading,label,startupLabel,releaseSection]],
      ['discord','Discord Connection',[discord]],
      ['storage','Evidence & Storage',[dataSettings]],
    ],{before:discord,label:'Application settings'});
    for (const field of [zone,retention,...evidenceInputs.values()]) {
      field.addEventListener('invalid',() => settingsTabs.reveal(field));
    }
    let readinessState = {ready:false,checks:[]};
    let readinessPolls = 0;
    let readinessTimer, readinessVersion=0;
    retryReadiness.onclick = () => { void refreshReadiness().catch(()=>{}); };
    async function refreshReadiness() {
      clearTimeout(readinessTimer);
      readinessTimer = undefined;
      const version=++readinessVersion;
      retryReadiness.disabled=true;
      let result;
      try { result = await request('/api/setup/application-readiness'); }
      catch(error) {
        if(version===readinessVersion && form.isConnected) {
          readinessState={ready:false,checks:[]};
          readinessStatus.textContent='Could not check application readiness. Retry before continuing.';
          retryReadiness.hidden=false; retryReadiness.disabled=false;
          const proceed=form.querySelector('[data-application-continue]'); if(proceed)proceed.disabled=true;
          if(returnButton)returnButton.disabled=true;
        }
        throw error;
      }
      if(version!==readinessVersion||!form.isConnected)return readinessState;
      const validReadiness=Boolean(result && typeof result.ready === 'boolean' && Array.isArray(result.checks));
      retryReadiness.disabled=false; retryReadiness.hidden=validReadiness;
      readinessState = validReadiness ? result : {ready:false,checks:[]};
      readinessChecks.replaceChildren(); completedChecks.replaceChildren();
      for (const check of readinessState.checks) {
        const item = document.createElement('li'); item.dataset.state = check.status;
        const title = document.createElement('strong');
        title.textContent = `${check.label}: ${check.status === 'ready' ? 'Ready' : check.status === 'not_applicable' ? 'Not applicable' : check.status === 'blocked' ? 'Needs attention' : 'Pending'}`;
        item.append(title);
        if (check.detail) {
          const detail = document.createElement('p'); detail.textContent = check.detail; item.append(detail);
        }
        (check.status === 'ready' ? completedChecks : readinessChecks).append(item);
      }
      const completeCount = completedChecks.childElementCount;
      readinessChecks.hidden = readinessChecks.childElementCount === 0;
      readyDetails.hidden = completeCount === 0;
      readySummary.textContent = `Completed checks (${completeCount})`;
      readinessStatus.textContent = readinessState.ready
        ? 'Application is ready.'
        : readinessState.checks.length
          ? `${completeCount} of ${readinessState.checks.length} checks ready. Resolve the items below.`
          : 'Readiness checks are not available yet. Refresh to retry.';
      const proceed = form.querySelector('[data-application-continue]');
      if (proceed) proceed.disabled = !readinessState.ready || preferences.revision === 0;
      if (returnButton) returnButton.disabled = !readinessState.ready;
      if (readinessState.ready) readinessPolls = 0;
      else if (readinessPolls < 5 && readinessState.checks.some(check=>check.id==='discord-participant-commands'&&check.status==='pending')) {
        readinessPolls++;
        readinessTimer=setTimeout(()=>{void refreshReadiness().catch(()=>{});},1500);
      }
      if (form.isConnected && readinessState.checks.some(check => check.id === 'discord-bot-token' && check.status === 'ready') && !readinessTimer) {
        readinessTimer = setTimeout(() => {
          readinessTimer = undefined;
          if (form.isConnected && !document.hidden) void refreshReadiness().catch(() => {});
          else if (form.isConnected) document.addEventListener('visibilitychange', () => {
            if (form.isConnected) void refreshReadiness().catch(() => {});
          }, { once: true });
        }, 10_000);
      }
      return readinessState;
    }
    void refreshReadiness().catch(() => {});
    function displayBackup(ready) {
      backupStatus.textContent = ready ? 'Local backup ready.' : 'Backup pending. Check available disk space if retry is needed.';
      retryBackup.hidden = ready;
    }
    backupStatus.textContent = 'Checking local backup…';
    void request('/api/admin/backups').then(({primary}) => {
      displayBackup(primary?.backupExists === true && primary.state === 'scheduled');
    }).catch(() => displayBackup(false));
    retryBackup.onclick = async () => {
      retryBackup.disabled = true;
      try {
        const result = await request('/api/setup/pilot/backup',{method:'POST',body:'{}'});
        displayBackup(result.ready === true);
      } catch {
        displayBackup(false);
      } finally {
        retryBackup.disabled = false;
        await refreshReadiness().catch(() => {});
      }
    };
    async function refreshDiscordStatus() {
      const result = await request('/api/setup/credentials');
      if(!form.isConnected)return;
      const credential = result.credentials?.find(item => item.name === 'discord-bot-token');
      verifiedDiscordCredential = credential?.status === 'verified';
      if(!verifiedDiscordCredential){discordAccessReady=false;saveWorkspace.disabled=true;consent.checked=false;}
      discordStatus.textContent = verifiedDiscordCredential ? 'Discord bot identity verified.'
        : 'Verify a bot token to prepare Discord operations.';
      credentialForm.hidden = credential?.status === 'verified';
      checkWorkspace.disabled = !verifiedDiscordCredential;
      prepareWorkspace.disabled = !verifiedDiscordCredential;
    }
    if (discordEnabled) await refreshDiscordStatus().catch(() => {
      discordStatus.textContent = 'Could not read Discord credential status. Reopen application settings to retry.';
      checkWorkspace.disabled = true;
      prepareWorkspace.disabled = true;
    });
    credentialForm.onsubmit = async event => {
      event.preventDefault();
      verify.disabled = true;
      const secret = token.value.trim();
      token.value = '';
      try {
        await request('/api/setup/credentials',{method:'POST',body:JSON.stringify({action:'verify-discord',secret})});
        await refreshDiscordStatus().catch(()=>{discordStatus.textContent='Token saved, but verification status could not be reloaded. Reopen settings before configuring Discord.';});
        await refreshReadiness().catch(()=>{});
      } catch {
        discordStatus.textContent = 'Could not verify and save the token. Check the token and connection, then retry.';
      } finally {
        verify.disabled = false;
      }
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      const invalid=[...form.elements].find(field=>field.willValidate&&!field.validity.valid);
      if(invalid){settingsTabs.reveal(invalid);invalid.reportValidity();return;}
      const submittedFingerprint = defaultsFingerprint();
      const evidence = Object.fromEntries([...evidenceInputs].map(([key,input]) => {
        const prior = preferences.evidence?.[key];
        return [key, input.checked ? (['required','optional'].includes(prior) ? prior : key === 'python_log' ? 'required' : 'optional') : 'not_collected'];
      }));
      if (!Object.values(evidence).some(value => value !== 'not_collected')) {
        message.textContent = 'Select at least one evidence type.'; const first = evidenceInputs.values().next().value; settingsTabs.reveal(first); first.focus(); return;
      }
      save.disabled = true;
      try {
        preferences = await request(preferencesPath, {method:'POST',body:JSON.stringify({timezone:zone.value.trim(),publish:preferences.publish,
          reader:preferences.reader,startWithWindows:startupDefault.checked,signedUpdateFormats:preferences.signedUpdateFormats,signedUpdatePublishLocation:preferences.signedUpdatePublishLocation,
          retention:retention.value,evidence,revision:preferences.revision})});
        savedDefaultsFingerprint = submittedFingerprint;
        message.textContent = defaultsChanged() ? 'Earlier defaults saved. Save your latest edits before continuing.' : 'Application defaults saved for new tournaments.';
        save.disabled = false;
        await refreshReadiness().catch(()=>{});
      } catch (error) {
        if (error.message === 'application_preferences_changed') {
          const current = await request(preferencesPath).catch(() => null);
          if (current) {
            preferences = current;
            zone.value = current.timezone;
            startupDefault.checked = current.startWithWindows === true;
            paintDataPreferences();
            savedDefaultsFingerprint = defaultsFingerprint();
          }
          message.textContent = current ? 'Settings changed in another window. Review the current defaults before saving again.'
            : 'Settings changed in another window. Reopen application settings to load the latest version.';
        } else {
          message.textContent = error.message === 'windows_startup_unavailable'
            ? 'Windows could not update sign-in startup. Turn that option off or check your Windows account permissions, then retry.'
            : 'Could not save application settings. Check the connection and try again.';
        }
        save.disabled = false;
      }
    };
  }
  async function open(state,format) {
    options.parkMaintenance?.();
    const path=format===FOUR_NIGHT_BETA_FORMAT?'four-night':'one-night';
    history.replaceState(null,'','/organizer/'+path);
    document.body.dataset.tournament=path;
    const module=format===FOUR_NIGHT_BETA_FORMAT
      ? await import('./four-night-organizer.js') : await import('./single-night-organizer.js');
    await module.mountOrganizer({...options,initialState:state,chooseFormat:choose,
      openApplicationSettings:(draftDefaults)=>showApplicationSettings(async()=>open(await request('/api/setup/pilot'),format),draftDefaults),
      createNext:async()=>{
        const next=await request('/api/setup/pilot/new',{method:'POST',body:'{}'});
        await choose(next);
      }});
  }
  async function choose(initial) {
    const state=initial ?? await request('/api/setup/pilot');
    if (!state.applicationReady) {
      await showApplicationSettings(async()=>choose(await request('/api/setup/pilot')));
      return;
    }
    options.parkMaintenance?.();
    history.replaceState(null,'','/');
    document.body.dataset.tournament='choose';
    const heading=document.createElement('h1');
    heading.textContent='One-night or four-night tournament?';
    const usageNote=createPilotRuntimeNotice();
    root.replaceChildren(heading);
    const form=document.createElement('form');
    const choices=document.createElement('fieldset');
    heading.id='format-question';
    choices.setAttribute('aria-labelledby',heading.id);
    form.append(choices);
    root.append(form);
    root.append(usageNote);
    const settings = document.createElement('button');
    settings.type = 'button';
    settings.id = 'application-settings-entry';
    settings.className = 'button secondary';
    settings.textContent = 'Application settings';
    settings.onclick = () => showApplicationSettings(choose,state.draft).catch(() => { settings.textContent='Reload application settings'; });
    root.append(settings);
    for(const [format,label] of [[SINGLE_NIGHT_PILOT_FORMAT,'One night'],[FOUR_NIGHT_BETA_FORMAT,'Four nights']]) {
      const row=document.createElement('label');
      row.className='pilot-check';
      const input=document.createElement('input');
      input.type='radio';input.name='format';input.value=format;input.required=true;
      input.checked=format===(state.draft?.format || SINGLE_NIGHT_PILOT_FORMAT);
      row.append(input,document.createTextNode(label));choices.append(row);
    }
    const next=document.createElement('button');
    next.className='button primary';next.textContent='Continue to setup';form.append(next);
    form.onsubmit=async event=>{
      event.preventDefault();
      if(next.disabled)return;
      const format=new FormData(form).get('format');
      next.disabled=true;choices.disabled=true;
      try {
        const saved=await request('/api/setup/pilot',{method:'POST',body:JSON.stringify({revision:state.revision,draft:{...state.draft,format}})});
        if (!saved.applicationReady) await showApplicationSettings(async()=>choose(await request('/api/setup/pilot')),saved.draft);
        else await open(saved,format);
      } catch {
        const status=document.createElement('p');
        status.setAttribute('role','alert');
        status.textContent='Could not confirm whether this setup choice was saved. Reload saved setup and status before trying again.';
        root.append(status);
        const reload=document.createElement('button');
        reload.type='button';reload.className='button secondary';reload.textContent='Reload saved setup and status';
        reload.onclick=()=>location.reload();
        status.append(reload);
      }
    };
  }
  options.registerApplicationSettings?.(async () => {
    const state = await request('/api/setup/pilot');
    if (state.draft?.format) return showApplicationSettings(async () => open(await request('/api/setup/pilot'), state.draft.format), state.draft);
    return showApplicationSettings(choose, state.draft);
  });
  const state=initialState ?? await request('/api/setup/pilot');
  const applicationReady = state.applicationReady === true;
  if(state.event || state.accepted)
    await open(state,state.draft?.format || SINGLE_NIGHT_PILOT_FORMAT);
  else if (state.draft?.format && !applicationReady) {
    await showApplicationSettings(async()=>open(await request('/api/setup/pilot'),state.draft.format),state.draft);
  }
  else if (state.draft?.format)
    await open(state,state.draft.format);
  else if (!applicationReady || (await request(preferencesPath)).revision === 0) await showApplicationSettings();
  else await choose(state);
}
