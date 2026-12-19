import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {openDatabase} from '../../src/persistence/database.js';
import {createOrganizerSetupDraftService} from '../../src/application/organizer-setup-drafts.js';
import {createOrganizerSetupReadinessService} from '../../src/application/organizer-setup-readiness.js';
import {createPilotSetupService} from '../../src/application/pilot-setup.js';
import {createReaderMatchReports} from '../../src/application/reader-match-reports.js';
import {starterRoster} from '../../src/domain/pilot-setup.js';

export async function matchEvent(t,{metric='damage',requiredMetrics=[],evidence={},perGameEvidence=false,
  teamSize=1,settings={},initialTime='2026-11-23T16:30:00.000Z'}={}) {
  const dir=await mkdtemp(path.join(os.tmpdir(),'dwbot-reader-confirmation-'));
  const opened=openDatabase({dataDir:dir});
  t.after(async()=>{await opened.close();await rm(dir,{recursive:true,force:true});});
  const actor={identity:'synthetic-admin',role:'administrator'};
  const prefs=opened.repositories.applicationPreferences;
  const saved=prefs.read();
  prefs.save({...saved,evidence:Object.fromEntries(Object.keys(saved.evidence).map(key=>[key,evidence[key]||'optional']))},saved.revision);
  let at=initialTime;
  const now=()=>at,clock=()=>new Date(at);
  const options={writeQueue:opened.writeQueue,authorize:()=>true,now};
  const setup=createOrganizerSetupDraftService({...options,repository:opened.repositories.organizerSetupDrafts});
  const readiness=createOrganizerSetupReadinessService({...options,setupDraftService:setup,
    repository:opened.repositories.organizerSetupReadiness,
    prerequisitesProvider:()=>({checks:[{id:'discord-workspace',label:'Offline fixture',required:true,status:'ready'}]})});
  const pilot=createPilotSetupService({opened,setup,readiness,applicationReadiness:{getStatus:async()=>({ready:true})},now,
    checkAccess:async()=>({ready:true,guildId:'11111111111111111'}),
    provisionWorkspace:async()=>({channels:{'tournament-information':{channelId:'22222222222222222'}}})});
  let state=await pilot.get(actor);
  const draft=state.draft;
  Object.assign(draft,{name:'Reader Synthetic Finals',teamSize,metric,requiredMetrics,weights:[1,1,1],tierPower:1},settings);
  if(perGameEvidence){draft.perGameEvidence=true;draft.gameEvidence={...draft.evidence,...evidence};}
  draft.roster=starterRoster(teamSize).map(p=>({...p,sample:false}));
  draft.discord.server='11111111111111111';draft.discord.owner='33333333333333333';
  state=await pilot.save(actor,{revision:state.revision,draft});
  assert.deepEqual(state.issues,[]);
  await pilot.start(actor,{revision:state.revision,reviewKey:state.reviewKey});
  const {event_id:eventId,event_code:eventCode}=opened.db.prepare('SELECT event_id,event_code FROM events').get();
  const game=opened.repositories.eventGames.list({eventId})[0];
  const gameId=game.game_id;
  const participants=opened.repositories.events.getEventDetails({eventId}).participants
    .filter(p=>['participant','captain'].includes(p.eventRole)).map(({participantId})=>({participantId,eventId,eventCode}));
  assert.equal(participants.length,2*teamSize);
  const api=createReaderMatchReports(opened,clock);
  const send=(index,body={eventCode},authorize)=>api(participants[index],body,authorize);
  const report=async(index,extra={})=>{
    const [match]=(await send(index)).matches;
    assert.equal(match.state,'ready');
    return {eventCode,gameId,retryKey:randomUUID(),revision:match.revision,confirmed:true,
      arenaId:'2092681662513669',outcome:index?'loss':'win',
      values:match.inputs.map(({id})=>({id,value:100+index,source:'participant'})),...extra};
  };
  const close=()=>opened.repositories.eventGames.transition({gameId,nextStatus:'closed',actor,reason:'Synthetic game complete',occurredAt:now()});
  at=game.ends_at;
  async function overlap(){
    const current=at;
    at=initialTime;
    try {
      const next=await pilot.createNext(actor);
      const roster=opened.repositories.events.getEventDetails({eventId}).participants;
      const reuse=draft.roster.map(slot=>({...slot,participantId:roster.find(p=>p.rosterAssignment===slot.slot).participantId}));
      const second=await pilot.save(actor,{revision:next.revision,draft:{...draft,roster:reuse,name:'Concurrent Final'}});
      assert.deepEqual(second.issues,[]);
      await pilot.start(actor,{revision:second.revision,reviewKey:second.reviewKey});
      const id=opened.db.prepare('SELECT event_id AS eventId,event_code AS eventCode FROM events WHERE event_id<>?').get(eventId);
      const [otherGame]=opened.repositories.eventGames.list({eventId:id.eventId});
      assert.equal(otherGame.starts_at,game.starts_at);
      return {...id,gameId:otherGame.game_id};
    } finally {at=current;}
  }
  return {opened,actor,participants,eventId,eventCode,gameId,game,clock,send,report,close,overlap,setTime:v=>{at=v;}};
}
