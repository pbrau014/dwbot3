import { createHash } from 'node:crypto';
import { FIXED_METRIC_TIEBREAKS, fixtureStandings } from './fixture-standings.js';

const formats = new Set(['single_elimination', 'double_elimination', 'swiss', 'round_robin', 'cumulative']);
function reject(message) { throw Object.assign(new Error(message), { status: 409 }); }
function integer(value, min, max) { return Number.isSafeInteger(value) && value >= min && value <= max; }
function digest(salt, id) { return createHash('sha256').update(JSON.stringify([salt, id])).digest('hex'); }

export function publishedFixturePolicy(input) {
  const p = input || {};
  if (!Array.isArray(p.stages) || !p.stages.length || p.stages.length > 8 ||
      !p.stages.every((stage, i) => stage && formats.has(stage.format) &&
        (stage.format !== 'swiss' && stage.format !== 'cumulative' || integer(stage.rounds, 1, 100)) &&
        (i === p.stages.length - 1 || integer(stage.advance, 1, 128)))) reject('Choose valid stages, qualification limits and round counts.');
  if (!['registration', 'ranking', 'random'].includes(p.seeding) || !['folded', 'snake', 'adjacent'].includes(p.placement) ||
      typeof p.reseed !== 'boolean' || typeof p.separate !== 'boolean' || typeof p.resetFinal !== 'boolean' ||
      (p.lateEntry !== undefined && typeof p.lateEntry !== 'boolean') ||
      !['points','record'].includes(p.scoring) ||
      !['win','draw','loss','byePoints'].every(k => integer(p[k], -1000000, 1000000)) ||
      !(p.bestN === null || integer(p.bestN,1,100)) || !Array.isArray(p.tiebreaks) ||
      new Set(p.tiebreaks).size !== p.tiebreaks.length ||
      !(p.tiebreaks.every(t => ['head_to_head','tied_record','differential','buchholz','omw'].includes(t)) ||
        JSON.stringify(p.tiebreaks) === JSON.stringify(FIXED_METRIC_TIEBREAKS)) ||
      typeof p.drawSeed !== 'string' || !p.drawSeed.trim() || p.drawSeed.length > 100) reject('Review the published seeding, scoring and tie-break settings.');
  return { stages:p.stages.map(({format,rounds,advance})=>({format,rounds,advance})), seeding:p.seeding, placement:p.placement,
    reseed:p.reseed, separate:p.separate, resetFinal:p.resetFinal, lateEntry:p.lateEntry===true, scoring:p.scoring, win:p.win, draw:p.draw, loss:p.loss,
    byePoints:p.byePoints, bestN:p.bestN, tiebreaks:p.tiebreaks, drawSeed:p.drawSeed };
}

export function initialSeeds(entries, policy) {
  if (entries.length < 2 || entries.length > 128 || new Set(entries.map(e=>e.id)).size !== entries.length) reject('A stage needs 2 to 128 distinct entrants.');
  if (policy.seeding === 'ranking' && entries.some(e => !Number.isFinite(e.rating))) reject('Enter a published rating for each entrant.');
  return [...entries].sort((a,b) => (policy.seeding === 'random' ? digest(policy.drawSeed,a.id).localeCompare(digest(policy.drawSeed,b.id)) :
    policy.seeding === 'ranking' ? b.rating-a.rating : 0) || a.registration-b.registration || a.id.localeCompare(b.id)).map(e=>e.id);
}

function fixture(a,b, lane) {
  return {a,b,lane,pointsA:null,pointsB:null,outcome:b===null?'a':null,...(b===null?{bye:true}:{})};
}
function seedSlots(ids, placement) {
  let size=2; while(size<ids.length) size*=2;
  let order=[1,2];
  if (placement==='folded') while(order.length<size) order=order.flatMap(seed=>[seed,2*order.length+1-seed]);
  else if(placement==='snake') order=Array.from({length:size/2},(_,i)=>[i+1,size-i]).flat();
  else {
    order=[];
    let index=1, vacant=size-ids.length;
    while(vacant>0) order.push(index++,ids.length+vacant--);
    while(index<=ids.length) order.push(index++);
  }
  return order.map(seed=>ids[seed-1]??null);
}
function pairs(ids,lane) {
  const result=[];
  for(let i=0;i<ids.length;i+=2) {
    const a=ids[i], b=ids[i+1]??null;
    if(a!==null || b!==null)result.push(fixture(a??b,a===null?null:b,lane));
  }
  return result;
}
function swissPairs(ids, played, groups, separate) {
  const seen=new Set(), key=(a,b)=>JSON.stringify([a,b].sort());
  for(const match of played) if(match.b!==null) seen.add(key(match.a,match.b));
  let budget=150000;
  function match(remaining) {
    if(!remaining.length)return [];
    if(--budget<0)reject('No draw was found within the pairing limit. Review the published pairing rules before continuing.');
    const possible=a=>remaining.filter(b=>a!==b&&!seen.has(key(a,b)));
    let a=remaining[0], options=possible(a);
    for(const id of remaining.slice(1)){ const choices=possible(id);if(choices.length<options.length){a=id;options=choices;} }
    if(separate)options.sort((b,c)=>Number(Boolean(groups[a])&&groups[a]===groups[b])-Number(Boolean(groups[a])&&groups[a]===groups[c]));
    for(const b of options){const rest=match(remaining.filter(id=>id!==a&&id!==b));if(rest)return [fixture(a,b,'swiss'),...rest];}
    return null;
  }
  return match(ids);
}

export function nextFixtureRound(state) {
  const {policy,entrants,rounds,stageIndex,stageSeeds}=state;
  const stage=policy.stages[stageIndex], played=rounds.flat(), previous=rounds.at(-1)||[];
  if(previous.some(m=>!m.outcome))reject('Record the verified outcome of each open fixture first.');
  const ranking=fixtureStandings(stageSeeds,rounds,policy,{validateMetricRanges:true});
  const ordered=ranking.map(r=>r.id), eligible=stageSeeds.filter(id=>!state.withdrawn.includes(id));
  if(eligible.length<2)return [];
  if(stage.format==='round_robin'){
    const ring=[...eligible];if(ring.length%2)ring.push(null);
    // Roster changes alter the rotation. Preserve recorded pairs and draw only opponents who have not met.
    const playedPairs=new Set(played.filter(m=>m.b!==null).map(m=>JSON.stringify([m.a,m.b].sort())));
    const byeRecipients=new Set(played.filter(m=>m.bye).map(m=>m.a));
    for(let index=0;index<ring.length-1;index++){
      const matches=[];
      for(let i=0;i<ring.length/2;i++){
        const a=ring[i], b=ring[ring.length-i-1];
        if(a!==null&&b!==null&&!playedPairs.has(JSON.stringify([a,b].sort())))matches.push(fixture(a,b,'round_robin'));
        else if(a===null&&!byeRecipients.has(b)) matches.push(fixture(b,null,'round_robin'));
        else if(b===null&&!byeRecipients.has(a)) matches.push(fixture(a,null,'round_robin'));
      }
      if(matches.length)return matches.map(match=>({...match,scheduleIndex:index}));
      ring.splice(1,0,ring.pop());
    }
    return [];
  }
  if(stage.format==='swiss'||stage.format==='cumulative'){
    if(rounds.length>=stage.rounds)return [];
    const ids=(rounds.length?ordered:stageSeeds).filter(id=>eligible.includes(id));
    if(stage.format==='cumulative')return ids.map(id=>({...fixture(id,null,'individual'),bye:false,outcome:null}));
    const groups=Object.fromEntries(entrants.map(e=>[e.id,e.group]));
    if(ids.length%2===0){const draw=swissPairs(ids,played,groups,policy.separate);if(draw)return draw;}
    else {
      const byeCount=id=>played.filter(m=>m.bye&&m.a===id).length;
      for(const bye of [...ids].reverse().sort((a,b)=>byeCount(a)-byeCount(b))){
        const draw=swissPairs(ids.filter(id=>id!==bye),played,groups,policy.separate);
        if(draw)return [...draw,fixture(bye,null,'swiss')];
      }
    }
    reject('No repeat-free pairing exists for these entrants. Review the remaining Swiss schedule.');
  }
  const wins=m=>m.outcome==='a'?m.a:m.b, loses=m=>m.outcome==='a'?m.b:m.a;
  const lossCount=id=>played.filter(m=>m.b!==null && loses(m)===id).length;
  const orderedLane=(ids)=>policy.reseed?ids.sort((a,b)=>ordered.indexOf(a)-ordered.indexOf(b)):ids;
  if(!rounds.length)return pairs(seedSlots(eligible,policy.placement),'upper');
  if(stage.format==='single_elimination'){
    const alive=orderedLane(previous.map(wins).filter(id=>eligible.includes(id)));
    return alive.length<2?[]:pairs(policy.reseed?seedSlots(alive,policy.placement):alive,'upper');
  }
  if(previous.some(m=>m.lane==='reset'))return [];
  const final=previous.find(m=>m.lane==='final');
  if(final)return policy.resetFinal&&final.outcome==='b'&&eligible.includes(final.a)&&eligible.includes(final.b)?[fixture(final.a,final.b,'reset')]:[];
  const laneOrder=[...new Set([...previous.map(wins),...previous.map(loses),...eligible])].filter(id=>eligible.includes(id));
  const upper=orderedLane(laneOrder.filter(id=>lossCount(id)===0)),lower=orderedLane(laneOrder.filter(id=>lossCount(id)===1));
  if(upper.length===1&&lower.length===1)return [fixture(upper[0],lower[0],'final')];
  return [...(upper.length>1?pairs(upper,'upper'):[]),...(lower.length>1?pairs(lower,'lower'):[])];
}

function checkedMetricState(state) {
  if (FIXED_METRIC_TIEBREAKS.includes(state.policy.tiebreaks[0])) {
    fixtureStandings(state.stageSeeds,state.rounds,state.policy,{validateMetricRanges:true});
  }
  return state;
}

export function recordFixtureOutcome(state, input) {
  const round = state.rounds.at(-1);
  if (!integer(input?.index,0,(round?.length??0)-1)) reject('Select an unresolved fixture from the current round.');
  const match = round[input.index];
  if (!match || match.bye || match.outcome) reject('Select an unresolved fixture from the current round.');
  const stage = state.policy.stages[state.stageIndex];
  const elimination = stage.format.endsWith('_elimination');
  const individual = match.lane === 'individual';
  if (!['a','b','draw'].includes(input.outcome) ||
      (individual && input.outcome !== 'a') || (elimination && input.outcome === 'draw') ||
      !integer(input.pointsA,0,1_000_000_000) ||
      (individual ? input.pointsB !== null : !integer(input.pointsB,0,1_000_000_000)) ||
      typeof input.forfeit !== 'boolean' || (input.forfeit && (individual || input.outcome === 'draw'))) {
    reject('Enter scores and a verified outcome that the published rules allow.');
  }
  return checkedMetricState({...state,rounds:state.rounds.map((round,index)=>index!==state.rounds.length-1?round:
    round.map((item,position)=>position!==input.index?item:{...item,pointsA:input.pointsA,pointsB:input.pointsB,
      outcome:input.outcome,forfeit:input.forfeit}))});
}

export function recordFixtureTiebreakMetrics(state, input) {
  if (!integer(input?.roundIndex,0,state.rounds.length-1)) reject('Choose a completed fixture that uses the fixed tiebreaker order.');
  const round = state.rounds[input.roundIndex];
  if (!integer(input.index,0,(round?.length??0)-1)) reject('Choose a completed fixture that uses the fixed tiebreaker order.');
  const match = round[input.index];
  if (!match?.outcome || match.bye || !FIXED_METRIC_TIEBREAKS.includes(state.policy.tiebreaks[0])) {
    reject('Choose a completed fixture that uses the fixed tiebreaker order.');
  }
  const sides = match.b === null ? ['metricsA'] : ['metricsA', 'metricsB'];
  if (match.b === null && input.metricsB !== undefined) reject('An individual fixture has only one entrant.');
  for (const side of sides) {
    const values = input[side];
    if (!values || typeof values !== 'object' || Array.isArray(values) ||
        Object.entries(values).some(([metric, value]) => !FIXED_METRIC_TIEBREAKS.includes(metric) ||
          !Number.isSafeInteger(value) || value < 0)) reject('Enter valid whole-number tiebreaker values.');
  }
  return checkedMetricState({ ...state, rounds: state.rounds.map((round, roundIndex) => roundIndex !== input.roundIndex ? round :
    round.map((item, index) => index !== input.index ? item : {
      ...item, ...Object.fromEntries(sides.map(side => [side, input[side]])),
    })) });
}

export function advanceFixtureStage(state) {
  if (state.finished) reject('The tournament fixtures are already final.');
  const next=nextFixtureRound(state);
  if(next.length)return {...state,rounds:[...state.rounds,next]};
  const stage=state.policy.stages[state.stageIndex];
  const standings=fixtureStandings(state.stageSeeds,state.rounds,state.policy).filter(row=>!state.withdrawn.includes(row.id));
  const pendingTiebreak = standings.find(row => row.pendingTiebreak)?.pendingTiebreak;
  if (pendingTiebreak) reject('Complete the missing tiebreaker metric before finalizing this stage: ' + pendingTiebreak);
  const final=state.rounds.at(-1)?.find(match=>['upper','final','reset'].includes(match.lane)&&!match.bye);
  const elimination=stage.format.endsWith('_elimination');
  const champion=elimination&&final?(final.outcome==='a'?final.a:final.b):null;
  const completed=[...state.completed,{stageIndex:state.stageIndex,rounds:state.rounds,standings,champion}];
  if(state.stageIndex===state.policy.stages.length-1)return {...state,completed,finished:true};
  if(elimination&&stage.advance!==1)reject('An elimination stage may advance only its verified winner.');
  if(!elimination && standings[stage.advance]?.rank === standings[stage.advance-1]?.rank) {
    reject('A tie crosses the qualification cutoff. Apply the published tie procedure before advancing.');
  }
  const stageSeeds=elimination?standings.filter(row=>row.id===champion).map(row=>row.id):standings.slice(0,stage.advance).map(row=>row.id);
  if(stageSeeds.length<2)reject('The next stage requires at least two eligible qualifiers.');
  return {...state,completed,stageIndex:state.stageIndex+1,stageSeeds,rounds:[]};
}
