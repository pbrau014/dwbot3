import { METRIC_CATALOG } from '../scoring/metric-catalog.js';

export function renderAdminGames(target,{games=[]}={},eventId){
 target.replaceChildren();const document=target.ownerDocument;const rounds=new Set();
 for(const game of games){const item=document.createElement('li');const summary=document.createElement('p');const metric=METRIC_CATALOG.find(entry=>entry.id===(game.primary_metric||game.score_kind));const scoringLabel=metric?game.score_kind+' formula · '+metric.label+' primary':game.score_kind;summary.textContent='Round '+game.round_number+' · Game '+game.game_number+' · '+scoringLabel+' · '+game.status+' · '+game.map_name+' · '+game.battle_mode+' · '+game.starts_at+' to '+game.ends_at;item.append(summary);
  if (['planned', 'open'].includes(game.status)) {
    const transition = document.createElement('form');
    transition.dataset.gameTransition = game.game_id;
    transition.dataset.gameTransitionEvent = eventId;
    transition.dataset.nextStatus = game.status === 'open' ? 'closed' : 'open';
    const label = document.createElement('label');
    label.textContent = 'Reason for changing game status ';
    const reason = document.createElement('input');
    reason.name = 'reason';
    reason.required = true;
    reason.maxLength = 500;
    label.append(reason);
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = game.status === 'open' ? 'button secondary danger-action' : 'button primary';
    submit.textContent = (game.status === 'open' ? 'Close' : 'Open') +
      ' round ' + game.round_number + ' game ' + game.game_number;
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    transition.append(label, submit, status);
    item.append(transition);
  }
  if (game.locksAt) {
    const deadline=document.createElement('p');
    deadline.textContent='Evening settings '+(game.locked?'locked ':'lock ')+game.locksAt+'.';
    item.append(deadline);
  }
  if(game.status==='planned' && !game.locked && game.evidencePolicyVersion!=null) {
  const policyForm=document.createElement('form');policyForm.dataset.occurrenceEvidencePolicy=game.game_id;
  policyForm.dataset.expectedVersion=String(game.evidencePolicyVersion);
  const policyTitle=document.createElement('h4');policyTitle.textContent='Evening evidence settings';policyForm.append(policyTitle);
  const policyScopeNote = document.createElement('p');
  policyScopeNote.textContent = 'The Participant Reader shows these settings only when the tournament uses per-game evidence overrides. With a tournament-wide policy, participants see the tournament checklist.';
  policyForm.append(policyScopeNote);
  const categories=[['personal_score','Personal Score'],['team_score','Team Score'],['detailed_report','Detailed Report'],['credits_xp','Credits and XP'],['replay','Replay'],['python_log','Local log measurements only']];
  const prior=new Map((Array.isArray(game.evidencePolicy)?game.evidencePolicy:[]).map(entry=>[entry.id,entry.status]));
  for(const [id,label] of categories){const wrapper=document.createElement('label');wrapper.textContent=label+' ';const select=document.createElement('select');select.name=id;for(const [value,text] of [['required','Required'],['optional','Optional'],['not_collected','Not collected']]){const option=document.createElement('option');option.value=value;option.textContent=text;select.append(option);}select.value=prior.get(id)||'not_collected';wrapper.append(select);policyForm.append(wrapper);}
  const reasonLabel=document.createElement('label');reasonLabel.textContent='Reason for this occurrence policy ';const reason=document.createElement('input');reason.name='reason';reason.maxLength=500;reason.required=true;reason.placeholder='For example: night two requires replay evidence and a score value';reasonLabel.append(reason);policyForm.append(reasonLabel);
  const save=document.createElement('button');save.type='submit';save.textContent=game.evidencePolicyVersion?'Save occurrence policy v'+(game.evidencePolicyVersion+1):'Set occurrence evidence policy';const policyStatus=document.createElement('p');policyStatus.setAttribute('role','status');policyForm.append(save,policyStatus);item.append(policyForm);
  } else {
    const note=document.createElement('p');
    note.textContent=game.evidencePolicyVersion==null?'Uses the tournament evidence policy.':'Evidence requirements are frozen for this match.';
    item.append(note);
  }
  if(['race','grand'].includes(game.score_kind)){if(['open','closed'].includes(game.status)){const button=document.createElement('button');button.type='button';button.textContent='Load assigned players and timing';button.dataset.loadScoringInputs=game.game_id;button.dataset.scoringTimeEvent=eventId;const inputs=document.createElement('div');inputs.dataset.scoringInputsFor=game.game_id;item.append(button,inputs);}else{const note=document.createElement('p');note.textContent='Timing entry is available after this game is opened.';item.append(note);}}target.append(item);rounds.add(game.round_number);}
 for(const round of rounds){const item=document.createElement('li');
  const settingsLocked=games.some(game=>game.round_number===round && game.locked);
  if(settingsLocked){
    const message=document.createElement('p');message.textContent='Round '+round+' settings locked. Check readiness or recalculate after corrections.';item.append(message);
  } else {
    const profileButton=document.createElement('button');profileButton.type='button';profileButton.textContent='Load this night’s coefficient controls — round '+round;profileButton.dataset.loadScoringCoefficients='true';profileButton.dataset.scoringCoefficientEvent=eventId;profileButton.dataset.scoringCoefficientRound=String(round);item.append(profileButton);
  const profileTarget=document.createElement('div');profileTarget.dataset.scoringCoefficientsFor=String(round);item.append(profileTarget);
  }
  for(const [action,label] of [['readiness','Check round readiness'],['calculate','Calculate and save confirmed round scores']]){const button=document.createElement('button');button.type='button';button.textContent=label+' — round '+round;button.dataset.roundEvent=eventId;button.dataset.roundNumber=String(round);button.dataset.roundAction=action;button.className=action==='calculate'?'button primary':'button secondary';item.append(button);}
  const status=document.createElement('p');status.setAttribute('role','status');item.append(status);target.append(item);
 }
 if(!games.length){const item=document.createElement('li');item.textContent='No games are configured for this event yet.';target.append(item);}
 return {gameCount:games.length,roundCount:rounds.size};
}

export function renderScoringCoefficientControls(target,payload={}){
 target.replaceChildren();const document=target.ownerDocument;
 if(!payload.ready){const note=document.createElement('p');note.textContent='Coefficient controls are unavailable: '+(payload.blockers||[]).map(item=>item.code.replaceAll('_',' ')).join('; ');target.append(note);return {ready:false};}
 const form=document.createElement('form');form.dataset.scoringCoefficientRound=String(payload.roundNumber);form.dataset.scoringCoefficientEvent=payload.eventId;form.dataset.scoringCoefficientVersion=String(payload.profileVersion);form.dataset.scoringCoefficientPreviewToken='';
 const heading=document.createElement('h4');heading.textContent='Coefficient controls · '+payload.scoringNightKey+' · '+payload.scoreKind+' formula';form.append(heading);
 const note=document.createElement('p');note.textContent='The neutral starting value is 1.0 for adjustable coefficients. The equation pool scales score points and is separate from actual prizes. '+(payload.poolScheduleChoice==='amount_by_night'?'Assign a pool amount to this scoring night.':payload.poolScheduleChoice==='amount_by_phase'?'This night inherits its phase default unless you save a night-specific override.':payload.poolScheduleChoice==='same_each_night'?'Use the same pool amount on every scoring night.':'Set the applicable pool before finalizing a scoring night.')+' Preview impact before saving. A saved change creates an audited version; it does not publish or recalculate scores.';form.append(note);
 const addDial=(group,key,value,label,min,max,step)=>{
  const wrapper=document.createElement('fieldset');const legend=document.createElement('legend');legend.textContent=label+' · '+(key==='pool'?'base award amount':'coefficient');wrapper.append(legend);
  const input=document.createElement('input');input.type='number';input.name=group+'__'+key;input.min=String(min);input.max=String(max);input.step=String(step);if(typeof value==='number'&&Number.isFinite(value))input.value=String(value);else input.placeholder='Enter this night’s pool';input.required=true;input.setAttribute('aria-label',label+' value');wrapper.append(input);
  if(key!=='pool'){for(const [direction,sign,text] of [['down',-1,'Decrease by 0.1'],['up',1,'Increase by 0.1']]){const button=document.createElement('button');button.type='button';button.textContent=text;button.dataset.coefficientAdjust='true';button.dataset.coefficientGroup=group;button.dataset.coefficientKey=key;button.dataset.coefficientDirection=String(sign);wrapper.append(button);}}
  form.append(wrapper);
 };
 const settingLabels={pool:'Equation pool amount',multiplier:'Doubloon multiplier',tierPower:'Tier adjustment',tierWeight:'Tier weight',damageWeight:'Damage weight',killsWeight:'Kills weight',timeWeight:'Time weight'};
 for(const [key,value] of Object.entries(payload.settings||{})) addDial('setting',key,value,settingLabels[key]||key,key==='pool'?0:0.1,key==='pool'?1_000_000_000:5,key==='pool'?1:0.1);
 for(const [key,value] of Object.entries(payload.classWeights||{})) addDial('classWeight',key,value,key+' class weight',0.1,5,0.1);
 const reasonLabel=document.createElement('label');reasonLabel.textContent='Reason for this scoring change';const reason=document.createElement('input');reason.name='reason';reason.maxLength=500;reason.required=true;reason.placeholder='Describe why this event-night value is changing';reasonLabel.append(reason);form.append(reasonLabel);
 const preview=document.createElement('button');preview.type='button';preview.textContent='Preview impact';preview.dataset.scoringCoefficientPreview='true';form.append(preview);
 const reset=document.createElement('button');reset.type='button';reset.textContent='Reset coefficients to 1.0';reset.dataset.scoringCoefficientReset='true';form.append(reset);
 const save=document.createElement('button');save.type='submit';save.textContent='Save coefficient version';save.disabled=true;form.append(save);
 const impact=document.createElement('div');impact.dataset.scoringCoefficientImpact='true';const status=document.createElement('p');status.setAttribute('role','status');form.append(impact,status);target.append(form);return {ready:true,profileVersion:payload.profileVersion};
}

export function renderTournamentPrizePoolSummary(target,payload={}){
 target.replaceChildren();const document=target.ownerDocument;
 const heading=document.createElement('h4');heading.textContent='Scoring equation pools by night';target.append(heading);
 const note=document.createElement('p');note.textContent='This is the sum of assigned score-equation pools, not the value or fulfillment status of actual prizes. The fixed Grand YOLO formula does not use a pool amount.';target.append(note);
 const nights=Array.isArray(payload.nights)?payload.nights:[];
 const list=document.createElement('ul');
 for(const night of nights){const item=document.createElement('li');const amount=night.poolStatus==='assigned'?new Intl.NumberFormat().format(night.poolAmount):night.poolStatus==='not_used_by_fixed_grand_formula'?'Not used by the fixed Grand YOLO formula':'Unassigned';item.textContent=night.scoringNightKey+' · '+night.scoreKind+' · '+amount+(night.poolStatus==='assigned'?' equation-pool points':'')+' · '+night.gameCount+' '+(night.gameCount===1?'game':'games');list.append(item);}
 target.append(list);
 const total=document.createElement('p');total.setAttribute('role','status');total.textContent=payload.status==='ready'?`Overall assigned equation-pool total: ${new Intl.NumberFormat().format(payload.totalEquationPool)} points across ${payload.equationPoolNightCount} ${payload.equationPoolNightCount===1?'scoring night':'scoring nights'}.`:'Overall total is unavailable until every scheduled pool has a valid assignment.';target.append(total);
 if(payload.blockers?.length){const blocked=document.createElement('p');blocked.textContent='Needs attention: '+payload.blockers.map(item=>item.code.replaceAll('_',' ')).join('; ');target.append(blocked);}
 const awards=document.createElement('p');awards.textContent='Actual side-prize totals and fulfillment are tracked separately and are not yet calculated here.';target.append(awards);
 if(payload.poolScheduleChoice==='amount_by_phase'){
  const phaseHeading=document.createElement('h4');phaseHeading.textContent='Phase default equation pools';target.append(phaseHeading);
  const phaseNote=document.createElement('p');phaseNote.textContent='Set one default pool for each scheduled phase. A saved night-specific profile overrides its phase default. Preview the score impact before saving.';target.append(phaseNote);
  const phases=[...new Set(nights.map(night=>night.tournamentPhase).filter(Boolean))].sort();
  for(const phase of phases){const wrapper=document.createElement('section');wrapper.dataset.phasePoolEditor=phase;const load=document.createElement('button');load.type='button';load.textContent='Load '+phase.replaceAll('_',' ')+' phase pool';load.dataset.loadPhasePool=phase;load.dataset.phasePoolEvent=payload.eventId;wrapper.append(load);const editor=document.createElement('div');editor.dataset.phasePoolForm=phase;wrapper.append(editor);target.append(wrapper);}
 }
 return Object.freeze({nightCount:nights.length,status:payload.status||'incomplete'});
}

export function renderTournamentPhasePoolEditor(target,payload={}){
 target.replaceChildren();const document=target.ownerDocument;
 if(!payload.ready){const note=document.createElement('p');note.textContent='Phase-pool controls are unavailable: '+(payload.blockers||[]).map(item=>item.code.replaceAll('_',' ')).join('; ');target.append(note);return {ready:false};}
 const form=document.createElement('form');form.dataset.phasePoolPhase=payload.tournamentPhase;form.dataset.phasePoolEvent=payload.eventId;form.dataset.phasePoolVersion=String(payload.profileVersion);form.dataset.phasePoolPreviewToken='';
 const label=document.createElement('label');label.textContent=payload.tournamentPhase.replaceAll('_',' ')+' equation pool';const amount=document.createElement('input');amount.name='poolAmount';amount.type='number';amount.min='0';amount.max='1000000000';amount.step='1';amount.required=true;amount.value=payload.poolAmount===null?'':String(payload.poolAmount);label.append(amount);form.append(label);
 const note=document.createElement('p');note.textContent='Applies as the default to '+payload.roundCount+' scheduled '+(payload.roundCount===1?'scoring round':'scoring rounds')+'. Night-specific settings remain in force as overrides.';form.append(note);
 const reasonLabel=document.createElement('label');reasonLabel.textContent='Reason for this phase-pool change';const reason=document.createElement('input');reason.name='reason';reason.maxLength=500;reason.required=true;reason.placeholder='Explain this phase default';reasonLabel.append(reason);form.append(reasonLabel);
 const preview=document.createElement('button');preview.type='button';preview.textContent='Preview phase impact';preview.dataset.previewPhasePool='true';form.append(preview);const save=document.createElement('button');save.type='submit';save.textContent='Save phase pool';save.disabled=true;form.append(save);
 const impact=document.createElement('ul');impact.dataset.phasePoolImpact='true';const status=document.createElement('p');status.setAttribute('role','status');form.append(impact,status);target.append(form);return {ready:true,profileVersion:payload.profileVersion};
}

export function renderEventSideAwards(target,payload={},eventId){
 target.replaceChildren();const document=target.ownerDocument;const awards=Array.isArray(payload.awards)?payload.awards:[];
 const intro=document.createElement('p');intro.textContent='Side awards are separate from scoring pools. Recipient identity and fulfillment notes are private to administrators; only approved public descriptions/statuses may be projected. An organizer-recorded “awarded” status is not proof of payment or delivery.';target.append(intro);
 const summary=document.createElement('section');summary.dataset.sideAwardSummary='true';const summaryHeading=document.createElement('h4');summaryHeading.textContent='Fulfillment overview';summary.append(summaryHeading);
 const states={pending:0,awarded:0,void:0,needsConfirmation:0};const amounts=new Map();
 for(const item of awards){const definition=item?.definition;if(!definition)continue;const fulfillment=item.fulfillment;const current=fulfillment?.definitionVersion===definition.definitionVersion;const state=current?fulfillment?.state:null;
  if(Object.hasOwn(states,state))states[state]++;else states.needsConfirmation++;
  if(!['cash','game_currency'].includes(definition.awardType)||!Number.isFinite(definition.amount)||definition.amount<0||typeof definition.amountUnit!=='string'||!definition.amountUnit.trim())continue;
  const key=definition.awardType+'\0'+definition.amountUnit.trim();const entry=amounts.get(key)||{type:definition.awardType,unit:definition.amountUnit.trim(),defined:0,awarded:0};
  if(state!=='void')entry.defined+=definition.amount;if(state==='awarded')entry.awarded+=definition.amount;amounts.set(key,entry);
 }
 const countList=document.createElement('ul');for(const [key,label] of [['pending','Pending'],['awarded','Organizer-recorded awarded'],['void','Void'],['needsConfirmation','Needs confirmation']]){const row=document.createElement('li');row.textContent=label+': '+states[key];countList.append(row);}summary.append(countList);
 const amountList=document.createElement('ul');for(const entry of [...amounts.values()].sort((a,b)=>a.type.localeCompare(b.type)||a.unit.localeCompare(b.unit))){const row=document.createElement('li');row.textContent=(entry.type==='cash'?'Cash':'Game currency')+' ('+entry.unit+'): '+new Intl.NumberFormat().format(entry.defined)+' defined; '+new Intl.NumberFormat().format(entry.awarded)+' organizer-recorded awarded';amountList.append(row);}
 if(amountList.children.length)summary.append(amountList);else{const empty=document.createElement('p');empty.textContent='No cash or game-currency amounts are defined.';summary.append(empty);}target.append(summary);
 const addText=(form,name,label,value='',type='text',required=false)=>{const wrapper=document.createElement('label');wrapper.textContent=label;const input=document.createElement('input');input.name=name;input.type=type;input.value=value??'';input.required=required;if(type==='number'){input.min='0';input.step='any';}wrapper.append(input);form.append(wrapper);return input;};
 const addSelect=(form,name,label,options,value)=>{const wrapper=document.createElement('label');wrapper.textContent=label;const select=document.createElement('select');select.name=name;for(const [optionValue,optionLabel] of options){const option=document.createElement('option');option.value=optionValue;option.textContent=optionLabel;select.append(option);}select.value=value??'';wrapper.append(select);form.append(wrapper);return select;};
 const definitionForm=(existing=null)=>{const definition=existing?.definition||{};const form=document.createElement('form');form.dataset.sideAwardDefinition='true';form.dataset.sideAwardEvent=eventId;form.dataset.awardId=existing?.definition?.awardId||'';form.dataset.expectedVersion=String(definition.definitionVersion||0);
  const title=document.createElement('h5');title.textContent=existing?'Edit '+(definition.awardName||'side award')+' · version '+definition.definitionVersion:'Add a side award';form.append(title);
  addText(form,'awardName','Award name',definition.awardName,'text',true);addSelect(form,'awardScope','Scope',[['event_night','Specific event night'],['regular_season','Regular-season standing'],['postseason','Postseason/playoff placement'],['grand_final','Final Grand YOLO'],['game_match_round','Specific game, match or round'],['team_award','Team award']],definition.awardScope||'event_night');
  const phase=addSelect(form,'tournamentPhase','Tournament phase',[['','Not specified'],['pilot','Pilot · Beta available'],['single_event','Single event · Beta available'],['regular_season','Regular season · Not available in this beta'],['postseason','Postseason · Not available in this beta'],['grand_yolo_final','Grand YOLO final · Not available in this beta'],['custom','Custom · Not available in this beta']],definition.tournamentPhase||'');
  for(const option of Array.from(phase.options||[]))if(['regular_season','postseason','grand_yolo_final','custom'].includes(option.value))option.disabled=true;
  addText(form,'scoringNightKey','Scoring night key (YYYY-MM-DD when scope is a night)',definition.scoringNightKey||'');addText(form,'gameId','Scheduled game ID (required for a specific game)',definition.gameId||'');
  addText(form,'eligibility','Recipient eligibility',definition.eligibility,'text',true);addText(form,'achievementCondition','Placement or achievement condition',definition.achievementCondition,'text',true);
  addSelect(form,'awardType','Award type',[['cash','Cash'],['game_currency','Game currency'],['item','Item'],['recognition','Recognition'],['other','Other']],definition.awardType||'cash');
  addText(form,'amount','Amount (cash/game currency)',definition.amount??'','number');addText(form,'amountUnit','Currency/unit',definition.amountUnit||'');addText(form,'itemDescription','Item details',definition.itemDescription||'');
  addText(form,'tieHandling','Tie handling',definition.tieHandling,'text',true);addText(form,'fulfillmentOwner','Fulfillment owner',definition.fulfillmentOwner,'text',true);addText(form,'fulfillmentMethod','Fulfillment method',definition.fulfillmentMethod,'text',true);addText(form,'deliveryTiming','Delivery timing',definition.deliveryTiming,'text',true);
  const publicLabel=document.createElement('label');const publicToggle=document.createElement('input');publicToggle.type='checkbox';publicToggle.name='publicDisplayApproved';publicToggle.checked=definition.publicDisplayApproved===true;publicLabel.append(publicToggle,document.createTextNode(' Approve this award name and description for display to all participants'));form.append(publicLabel);addText(form,'publicDescription','Approved public description',definition.publicDescription||'');
  addText(form,'reason','Reason for this version','','text',true);const save=document.createElement('button');save.type='submit';save.textContent=existing?'Save new definition version':'Create side award';const status=document.createElement('p');status.setAttribute('role','status');form.append(save,status);target.append(form);};
 for(const item of awards){const definition=item?.definition;if(!definition)continue;const fulfillment=item.fulfillment;const currentFulfillment=fulfillment?.definitionVersion===definition.definitionVersion;const box=document.createElement('section');const h=document.createElement('h4');h.textContent=definition.awardName+' · '+definition.awardScope.replaceAll('_',' ');box.append(h);const details=document.createElement('p');details.textContent=definition.eligibility+' · '+definition.achievementCondition+' · '+(currentFulfillment?'fulfillment '+(fulfillment?.state||'unknown'):'fulfillment needs confirmation for the current award definition')+(definition.publicDisplayApproved?' · public description approved':' · private');box.append(details);target.append(box);definitionForm(item);
  const stateForm=document.createElement('form');stateForm.dataset.sideAwardFulfillment='true';stateForm.dataset.sideAwardEvent=eventId;stateForm.dataset.awardId=definition.awardId;stateForm.dataset.definitionVersion=String(definition.definitionVersion);stateForm.dataset.expectedVersion=String(item.fulfillment?.fulfillmentVersion||1);
  const fulfillmentTitle=document.createElement('h5');fulfillmentTitle.textContent='Record fulfillment · '+definition.awardName;stateForm.append(fulfillmentTitle);if(!currentFulfillment){const notice=document.createElement('p');notice.textContent='The prior fulfillment belongs to an older award definition. Confirm the current award status; the previous recipient and private note are not carried forward.';stateForm.append(notice);}addSelect(stateForm,'state','Fulfillment state',[['pending','Pending'],['awarded','Awarded'],['void','Void']],currentFulfillment?fulfillment?.state:'pending');addText(stateForm,'recipientParticipantId','Recipient participant ID (required when awarded)',currentFulfillment?fulfillment?.recipientParticipantId||'':'');addText(stateForm,'privateNote','Private fulfillment note',currentFulfillment?fulfillment?.privateNote||'':'');const statusLabel=document.createElement('label');const statusCheck=document.createElement('input');statusCheck.type='checkbox';statusCheck.name='publicStatusApproved';statusCheck.checked=currentFulfillment&&fulfillment?.publicStatusApproved===true;statusLabel.append(statusCheck,document.createTextNode(' Approve fulfillment status for public display'));stateForm.append(statusLabel);addText(stateForm,'reason','Reason for fulfillment update','','text',true);const submit=document.createElement('button');submit.type='submit';submit.textContent='Save fulfillment version';const status=document.createElement('p');status.setAttribute('role','status');stateForm.append(submit,status);target.append(stateForm);}
 definitionForm();return Object.freeze({awardCount:awards.length});
}

export function renderTimingInputs(target,payload={}){
 target.replaceChildren();const document=target.ownerDocument;const assignments=Array.isArray(payload.assignments)?payload.assignments:[];
 if(!assignments.length){const note=document.createElement('p');note.textContent='No completed participant submissions are assigned to this game yet.';target.append(note);return {assignmentCount:0};}
 const metricLabel=payload.metricCode==='race_elapsed_seconds'?'Race finish time':'Grand YOLO elapsed time';
 for(const assignment of assignments){const form=document.createElement('form');form.dataset.scoringTimeGame=payload.gameId;form.dataset.scoringTimeParticipant=assignment.participantId;form.dataset.scoringTimeMetric=payload.metricCode;form.dataset.scoringTimeIdempotencyKey='';
  const heading=document.createElement('h4');heading.textContent=assignment.displayName+' · '+metricLabel;form.append(heading);
  const current=document.createElement('p');current.textContent=assignment.scoreInput?`Current saved value: ${assignment.scoreInput.value} seconds. A replacement will preserve the prior value in history.`:'No time recorded yet.';form.append(current);
  const timeLabel=document.createElement('label');timeLabel.textContent='Elapsed seconds';const input=document.createElement('input');input.name='value';input.type='number';input.min='0.000001';input.step='any';input.required=true;if(assignment.scoreInput)input.value=String(assignment.scoreInput.value);timeLabel.append(input);form.append(timeLabel);
  const reasonLabel=document.createElement('label');reasonLabel.textContent='Reason and source note';const reason=document.createElement('input');reason.name='reason';reason.maxLength=500;reason.required=true;reason.placeholder='For example: transcribed from the in-game results screen';reasonLabel.append(reason);form.append(reasonLabel);
  const sourceLabel=document.createElement('label');sourceLabel.textContent='Evidence reference (required)';const source=document.createElement('input');source.name='sourceReference';source.maxLength=500;source.required=true;source.placeholder='For example: game scoreboard, round and results reference';sourceLabel.append(source);form.append(sourceLabel);
  const button=document.createElement('button');button.type='submit';button.textContent='Save audited time';const status=document.createElement('p');status.setAttribute('role','status');form.append(button,status);target.append(form);
 }
 return {assignmentCount:assignments.length};
}
