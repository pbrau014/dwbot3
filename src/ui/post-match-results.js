const report = document.querySelector('#match-report');
const picker = document.querySelector('#match-report-picker');
const status = document.querySelector('#match-report-status');
let matches = [];

function add(parent, tag, text) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  parent.append(node);
  return node;
}
const format = value => Number.isFinite(value) ? value.toLocaleString() : '—';
const winnerName = team => team === 0 || team === 1 ? 'Team ' + team : 'Draw / Undecided';
function total(rows, field) {
  if (!rows.length || rows.some(row => row[field] == null)) return null;
  return rows.reduce((sum,row) => sum + Number(row[field]),0);
}

async function load(arena) {
  try {
    const res = await fetch('/api/admin/post-match-replays');
    if (!res.ok) throw new Error('Administrator access required.');
    const data = await res.json();
    matches = data.matches;
    picker.replaceChildren();
    for (const m of matches) add(picker,'option',[m.arenaId ?? 'Pending arena',m.matchStartedAt ?? m.endedAt].filter(Boolean).join(' · '));
    const index = matches.findIndex(m => m.arenaId === arena);
    if (index >= 0) picker.selectedIndex = index;
    status.textContent = data.enabled ? matches.length + ' match reports' : 'Watcher disabled';
    render();
  } catch (error) { status.textContent = error.message; }
}

function render() {
  report.replaceChildren();
  const m = matches[picker.selectedIndex];
  if (!m) return;
  const board = m.finalResults ?? m.partialScoreboard ?? {};
  const meta = board.metadata ?? {};
  const rows = board.players ?? [];
  const decisions = m.decisions ?? [];
  const override = decisions.filter(d => d.action === 'override').at(-1);
  const winner = override?.winner ?? meta.winner_team_id;
  add(report,'h3',[meta.map ?? 'Unknown map', meta.game_type ?? 'Unknown mode'].join(' · '));
  add(report,'p',[m.arenaId ?? 'Arena pending',m.matchStartedAt ?? m.endedAt ?? 'Time unavailable'].join(' · '));
  add(report,'strong',winnerName(winner) + ' · Survivors ' + [0,1].map(t=>format(total(rows.filter(p=>p.team_id===t),'survived'))).join(' vs. '));
  add(report,'p',board.complete ? (board.source === 'merged_replays' ? 'OFFICIAL (Merged Dual-Replay)' : 'OFFICIAL (Single Replay)') : 'PARTIAL / NEEDS REVIEW');
  for (const type of new Set(Object.values(board.perspective_types ?? {}))) add(report,'span',type+' Perspective ');
  if (board.source === 'merged_replays') add(report,'p','Distinct recorded perspectives: '+board.perspectives.length);
  for (const a of m.archives ?? []) {
    const link = add(report,'a','Download '+a.filename);
    link.href='/api/admin/post-match-replays/'+m.arenaId+'/archive/'+encodeURIComponent(a.filename);
    add(report,'br');
  }
  for (const team of winner === 1 ? [1,0] : [0,1]) {
    const members = rows.filter(p=>p.team_id===team).sort((a,b)=>(b.damage??-1)-(a.damage??-1));
    add(report,'h4','Team '+team+(team===winner?' · Winning team':''));
    const table=add(report,'table'), head=add(add(table,'thead'),'tr');
    for (const label of ['Role','Player / Clan','Ship','Status','Damage','Kills','Base XP']) add(head,'th',label);
    const body=add(table,'tbody');
    for(const p of members) {
      const tr=add(body,'tr');
      for (const value of [p.is_bot?'[BOT]':'—',[p.clan?'['+p.clan+']':'',p.name].filter(Boolean).join(' '),
        [p.ship_name??p.ship_id,p.ship_tier?'Tier '+p.ship_tier:'',p.ship_class].filter(Boolean).join(' · '),
        p.survived===true?'Survived':p.survived===false?'Destroyed':'—',format(p.damage),format(p.kills),
        p.base_xp===0 && meta.game_type==='TrainingBattle'?'0 (Training)':format(p.base_xp)]) {
        const cell=add(tr,'td',value);
        if (value==='Survived' || value==='Destroyed') cell.className=value.toLowerCase();
        if (value==='[BOT]') cell.className='bot';
      }
    }
    const foot=add(add(table,'tfoot'),'tr');
    add(foot,'th','Team totals').colSpan=3;
    for(const field of ['survived','damage','kills']) add(foot,'td',format(total(members,field)));
    add(foot,'td','—');
  }
  const drawer=add(report,'details');
  add(drawer,'summary','Admin Audit & Merge');
  for(const line of [...(m.notes??[]),...(m.partialResults??[]).map(p=>'Personal log · '+p.fieldCode+' '+p.value),
    ...decisions.map(d=>[d.at,d.actor,d.action,d.note].join(' · '))]) add(drawer,'p',line);
  if(!m.arenaId) return;
  const file=add(add(drawer,'label','Opposing captain replay '),'input');
  file.type='file'; file.accept='.wowsreplay';
  const note=add(add(drawer,'label','Audit note '),'input');
  note.maxLength=500;
  const select=add(add(drawer,'label','Declared winner '),'select');
  for(const team of [0,1,-1]) add(select,'option',winnerName(team)).value=team;
  for(const [action,title] of [['merge','Attach second replay'],['confirm','Confirm official result'],['override','Override winner'],['void','Void / remake match']]) {
    const btn=add(drawer,'button',title);
    btn.type='button';
    btn.onclick=async()=>{
      btn.disabled=true;
      try {
        if (action==='merge'&&!file.files.length) throw new Error('Choose a replay first.');
        if (action!=='merge'&&!note.value.trim()) throw new Error('Enter an audit note.');
        const merge=action==='merge';
        const res=await fetch('/api/admin/post-match-replays/'+m.arenaId+'/'+(merge?'merge':'decision'),{
          method:'POST',headers:{'Content-Type':merge?'application/octet-stream':'application/json'},
          body:merge?file.files[0]:JSON.stringify({action,note:note.value,winner:Number(select.value)})});
        if(!res.ok) throw new Error((await res.json()).error);
        await load(m.arenaId);
      } catch(error){status.textContent=error.message;} finally {btn.disabled=false;}
    };
  }
}
document.querySelector('#load-match-results').onclick=()=>load();
picker.onchange=render;
const linkedArena = new URLSearchParams(location.search).get('arena');
if (/^[1-9][0-9]{0,39}$/.test(linkedArena ?? '')) {
  document.querySelector('#load-match-results').onclick=async()=>{
    await load(linkedArena);
    const drawer=report.querySelector('details');
    if(drawer) {drawer.open=true;drawer.scrollIntoView();}
  };
}
