function add(parent,tag,text) {
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  parent.append(node);
  return node;
}
function button(parent,label,action){
  const node=add(parent,'button',label);node.type='button';node.className='button secondary';
  node.addEventListener('click',action);return node;
}
const describe=item=>[item.night,item.round?'Round '+item.round:'',item.number?'Game '+item.number:'',
  item.name,item.field?.replaceAll('_',' '),item.label].filter(Boolean).join(' · ');

export function installTournamentActivity({panel,live,requestJson,eventId,openControl,onPanel}) {
  const card=add(panel,'section');card.className='card admin-operation-group';
  const heading=add(card,'h3','Tournament activity');heading.tabIndex=-1;
  const tools=add(card,'div');tools.className='action-row';
  const status=add(card,'p');status.setAttribute('role','status');
  const content=add(card,'div');
  const bar=document.createElement('div');bar.className='status-box';live.prepend(bar);
  const state=add(bar,'strong','Waiting for the event schedule');
  const route=add(bar,'p');route.className='help';
  const toQueue=button(bar,'Open Activity',()=>{onPanel('activity');heading.focus();});
  const archiveStatus=add(bar,'p');archiveStatus.setAttribute('role','status');
  const archive=button(bar,'Open Replay Archive',async()=>{
    archive.disabled=true;
    try{
      const result=await requestJson('/api/admin/open-replay-archive',{method:'POST',body:'{}'});
      archiveStatus.textContent=result.opened?'Opened the replay archive in File Explorer.':result.reason==='archive_missing'
        ? 'No replay archive exists for this organizer profile yet.':'The replay archive is unavailable. Check the local data folder.';
    }catch{archiveStatus.textContent='Could not open the local archive. Check your organizer session and File Explorer.';}
    finally{archive.disabled=false;}
  });
  let generation=0,busy=false,timer,visibleEvent='',activePrompt;
  const path=id=>'/api/events/'+encodeURIComponent(id)+'/activity';
  const clearPrompt=()=>{activePrompt?.node.remove();activePrompt=null;};
  const reload=button(tools,'Refresh Activity',()=>refresh());
  document.addEventListener('dwbot-activity-changed',()=>refresh());
  function update(view) {
    const next=view.nights.find(n=>n.live)||view.nights.find(n=>!n.closed)||view.nights.at(-1);
    const queue=view.items.filter(i=>!i.waiting);
    state.textContent=(next?.live?'Live Tournament Controls':next?.played?'Evening results':'Upcoming matches')+
      (next?' · '+next.night:'');
    route.textContent='Reader '+view.reader+' · Discord '+view.discord;
    toQueue.textContent='Open Activity ('+queue.length+' to review)';
    if(activePrompt&&!view.items.some(i=>i.id===activePrompt.id))clearPrompt();
    if(panel.hidden)return;
    const focused=content.contains(document.activeElement)?document.activeElement.dataset.action:null;
    content.replaceChildren();heading.textContent='Activity · '+view.event.name;
    for(const [title,items] of [['Action required',queue],['Waiting on participant',view.items.filter(i=>i.waiting)]]){
      add(content,'h4',title+' ('+items.length+')');
      if(!items.length)add(content,'p','No outstanding items.').className='help';
      const list=add(content,'ul');list.className='event-list';
      for(const item of items){
        const li=add(list,'li');add(li,'p',describe(item));
        const open=button(li,'Review',()=>openItem(item));open.dataset.action=item.id;
        open.setAttribute('aria-label','Review '+describe(item));
      }
    }
    add(content,'h4','Evening schedule and results');
    add(content,'p',route.textContent);
    const lineups=add(content,'details');add(lineups,'summary','Assigned teams and players ('+view.roster.length+')');
    const people=add(lineups,'ul');
    for(const player of view.roster)add(people,'li',[player.team||'Individual',player.name,player.role,player.assignment,
      player.firstRound>1?'Eligible from round '+player.firstRound:'',player.withdrawnFrom?'Withdrawn from round '+player.withdrawnFrom:''].filter(Boolean).join(' · '));
    for(const night of view.nights) {
      const section=add(content,'section');section.className='status-box';
      add(section,'h4',night.night+' · '+(night.closed?'Finished':night.live?'Live Tournament Controls':night.played?'Results review':'Scheduled'));
      const games=add(section,'ul');
      for(const game of night.schedule){
        const time=new Date(game.startsAt).toLocaleString(undefined,{timeZone:view.event.timezone,timeZoneName:'short'});
        add(games,'li',time+' · Round '+game.round+' · Game '+game.number+' · '+game.map+' · '+game.mode+
          ' · '+(game.scoreLabel||game.metric||game.scoreKind).replaceAll('_',' ')+' · '+game.status);
      }
      for(const round of night.summaries)add(section,'p','Round '+round.round+' · '+round.participants+' players · '+(round.current?'Scores current':'Review needed'));
      if(night.canFinish)button(section,'Finish Evening',()=>save(view.event.id,
        {action:'finish',night:night.night,revision:night.revision},'Finish '+night.night+' using the reviewed scores?')).dataset.action=night.revision;
    }
    add(content,'h4','Organizer standings preview');
    if(view.final.pendingRounds.length)add(content,'p','Recheck rounds '+view.final.pendingRounds.join(', ')+' before publishing.');
    if(view.final.standings.length){
      const table=add(content,'table'),head=add(add(table,'thead'),'tr');
      for(const label of ['Player','Team','Battles','Score'])add(head,'th',label).scope='col';
      const body=add(table,'tbody');
      for(const row of view.final.standings){
        const tr=add(body,'tr');
        for(const value of [row.displayName,row.team||'—',row.battleCount,
          Number.isSafeInteger(row.scoreTotalMicrounits)?(row.scoreTotalMicrounits/1e6).toLocaleString(undefined,{maximumFractionDigits:6}):'Pending'])add(tr,'td',value);
      }
    }
    const d=view.final.destinations;
    const audiences=[d.offline?'offline distribution by signed file':'',d.reader?'authorized Readers':'',...d.discord.map(p=>'Discord '+p),d.feed?'participant feed':''].filter(Boolean).join(', ');
    if(view.final.canPublish){
      add(content,'p','Review final standings for '+audiences+'.');
      button(content,d.offline?'Approve Offline Results':'Publish Final Results',()=>save(view.event.id,{action:'publish',revision:view.final.revision},
        d.offline?'Approve these results for offline distribution? Download, share and confirm the signed file under Publication & Archives.':'Publish this final revision for '+audiences+'?')).dataset.action='publish';
    }else if(view.final.approved)add(content,'p','Approved for publication '+view.final.publishedAt+'. Check delivery under Publication & Archives.');
    else add(content,'p','Final publication requires current scores, finished evenings and an enabled destination.');
    const decisions=add(content,'details');add(decisions,'summary','Dispute decisions ('+(view.decisions.length+(view.outcomeDecisions?.length||0))+')');
    for(const row of view.outcomeDecisions||[]) {
      add(decisions,'p',row.at+' · Round '+row.round+' · Game '+row.game+' · '+row.team+' · '+row.result+' · '+row.reason);
    }
    for(const row of view.decisions){
      add(decisions,'p',row.at+' · '+row.submissionId+' · Retained '+row.originalId);
      for(const c of row.changes)add(decisions,'p',c.field+' · '+(c.priorValue??'missing')+' → '+c.value+' · '+c.reason);
    }
    if(focused)Array.from(content.querySelectorAll('button')).find(b=>b.dataset.action===focused)?.focus({preventScroll:true});
  }
  async function refresh(message=''){
    const id=eventId(),version=++generation;clearTimeout(timer);
    if(id!==visibleEvent){content.replaceChildren();state.textContent='Waiting for the event schedule';route.textContent='';clearPrompt();visibleEvent=id;}
    if(!id){status.textContent='Choose a tournament.';return;}
    reload.disabled=true;
    try{
      const view=await requestJson(path(id));
      if(version!==generation||id!==eventId())return;
      update(view);
      status.textContent=message||'Updated '+new Date(view.at).toLocaleTimeString();
      const starts=view.nights.flatMap(n=>n.schedule).filter(g=>g.status==='planned'&&g.startsAt>view.at)
        .map(g=>Date.parse(g.startsAt)-Date.parse(view.at)+200);
      timer=setTimeout(()=>{if(!document.hidden&&(!panel.hidden||!live.hidden)&&!busy)void refresh();},
        Math.max(1000,Math.min(30000,...starts)));
      return view;
    }catch{
      if(version===generation){content.replaceChildren();status.textContent='Activity unavailable. Refresh before acting.';route.textContent='Check the organizer connection.';}
    }finally{if(version===generation)reload.disabled=false;}
  }
  async function openItem(item){
    if(busy)return;
    const id=eventId(),view=await refresh();
    if(!view||id!==eventId())return;
    const current=view.items.find(i=>i.id===item.id);
    if(!current){status.textContent='Already resolved or changed. The queue has been refreshed.';return;}
    if(current.control==='outcome'){
      clearPrompt();
      const form=add(card,'section');activePrompt={id:current.id,node:form};
      content.before(form);form.className='status-box';
      const title=add(form,'h4',describe(current));title.tabIndex=-1;
      const base={action:'resolve_outcome',gameId:current.gameId,revision:current.revision};
      for(const claim of current.claims) {
        const row=add(form,'div');
        add(row,'span',claim.name+' · '+claim.team+' reported '+claim.outcome+' in the Reader. ');
        button(row,'Accept '+claim.name+'’s result',()=>save(id,{...base,reportId:claim.reportId},
          'Record '+claim.normalized+' for '+current.first+' and update both perspectives?'));
      }
      const label=add(form,'label','Correct the result for '+current.first+' ');
      const selected=add(label,'select');
      for(const text of ['Choose result','Win','Loss','Draw'])add(selected,'option',text).value=text==='Choose result'?'':text.toLowerCase();
      const reason=add(add(form,'label','Reason for correction '),'input');reason.maxLength=500;
      button(form,'Save corrected result',()=>{
        if(!selected.value){selected.focus();return;}
        if(!reason.value.trim()){reason.focus();return;}
        return save(id,{...base,outcome:selected.value,reason:reason.value.trim()},
          'Record '+selected.value+' for '+current.first+' and update both perspectives?');
      });
      button(form,'Cancel',clearPrompt);
      title.focus();return;
    }
    if(current.control==='policy'){
      await save(id,{action:'approve_measurements',gameId:current.gameId,revision:current.revision},
        describe(current)+'? Only verified battle measurements can qualify. Historical files stay untouched. Each submission still requires its own evidence checks.');
      return;
    }
    try{
      const target=await openControl(current,id);
      if(!target||id!==eventId()||!target.isConnected)return;
      clearPrompt();
      const note=document.createElement('p');note.className='status-box';note.textContent=describe(current);
      target.before(note);activePrompt={id:item.id,node:note};
      if(!target.matches('button,input,select,textarea'))target.tabIndex=-1;
      target.focus();note.scrollIntoView({block:'center'});
    }catch{onPanel('activity');status.textContent='Could not open this item. Refresh the queue and retry.';}
  }
  async function save(id,action,question){
    if(busy||id!==eventId()||!window.confirm(question))return;
    busy=true;status.textContent='Rechecking the saved results…';
    try{
      const answer=await requestJson(path(id),{method:'POST',body:JSON.stringify({...action,confirmed:true})});
      await refresh(action.action==='publish'?'Publication approved. Check the delivery status.':
        action.action==='resolve_outcome'?(answer?.recalculated?'Match result saved and round recalculated.':'Result saved. Finish outstanding round checks before scoring.'):
        action.action==='approve_measurements'?'Measurement policy approved for this match. Review fresh evidence.':'Evening finished.');
    }catch{await refresh('The action was not confirmed. Review current scores, destinations and outstanding items.');}
    finally{busy=false;}
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&eventId()&&!busy)void refresh();});
  return {refresh,select:id=>{if(id!==visibleEvent)void refresh();}};
}
