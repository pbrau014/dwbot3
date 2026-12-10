import test from 'node:test';
import assert from 'node:assert/strict';
import { bindEventSideAwards } from '../src/ui/event-side-awards-controller.js';

function makeRoot(){const listeners={};return {addEventListener(name,fn){listeners[name]=fn;},dispatch(name,event){return listeners[name](event);}};}

test('side-award UI loads administrator awards and renders them in the selected event',async()=>{
 const root=makeRoot();const calls=[];const renders=[];
 bindEventSideAwards({root,requestJson:async(url,options)=>{calls.push({url,options});return {awards:[{definition:{awardName:'Night award'}}]};},render:(target,payload,eventId)=>renders.push({target,payload,eventId})});
 const target={};const button={dataset:{loadEventSideAwards:'event_1'},disabled:false,parentElement:{querySelector:()=>target}};
 await root.dispatch('click',{target:{closest:selector=>selector==='button[data-load-event-side-awards]'?button:null}});
 assert.deepEqual(calls,[{url:'/api/events/event_1/side-awards',options:undefined}]);
 assert.equal(renders[0].target,target);assert.equal(renders[0].eventId,'event_1');assert.equal(renders[0].payload.awards[0].definition.awardName,'Night award');
});

test('side-award definition form normalizes scope-specific fields, versions, and reloads after save',async()=>{
 const root=makeRoot();const calls=[];const renders=[];
 bindEventSideAwards({root,getFormValues:()=>({get:name=>({awardName:'Damage prize',awardScope:'event_night',tournamentPhase:'regular_season',scoringNightKey:'2026-11-20',gameId:'',eligibility:'Registered players',achievementCondition:'Highest damage',awardType:'game_currency',amount:'300',amountUnit:'doubloons',itemDescription:'',tieHandling:'Shared award',fulfillmentOwner:'Organizer',fulfillmentMethod:'Discord DM',deliveryTiming:'After lock',publicDisplayApproved:'on',publicDescription:'Night damage award',reason:'Add prize'}[name]??'')}),requestJson:async(url,options)=>{calls.push({url,options});return url.endsWith('/side-awards')?{awardId:'award_1'}:{awards:[]};},render:(target,payload,eventId)=>renders.push({target,payload,eventId})});
 const target={};const status={textContent:''};const form={dataset:{sideAwardEvent:'event_1',awardId:'',expectedVersion:'0'},querySelector:selector=>selector==='[role="status"]'?status:null,closest:selector=>selector==='form[data-side-award-definition]'?form:null};
 await root.dispatch('submit',{target:{closest:selector=>selector==='form[data-side-award-definition]'?form:null},preventDefault(){}});
 assert.equal(calls[0].url,'/api/events/event_1/side-awards');
 assert.deepEqual(JSON.parse(calls[0].options.body),{awardId:null,expectedVersion:0,reason:'Add prize',definition:{awardScope:'event_night',tournamentPhase:'regular_season',scoringNightKey:'2026-11-20',gameId:null,awardName:'Damage prize',eligibility:'Registered players',achievementCondition:'Highest damage',awardType:'game_currency',amount:300,amountUnit:'doubloons',itemDescription:null,tieHandling:'Shared award',fulfillmentOwner:'Organizer',fulfillmentMethod:'Discord DM',deliveryTiming:'After lock',publicDisplayApproved:true,publicDescription:'Night damage award'}});
 assert.equal(calls[1].url,'/api/events/event_1/side-awards');assert.equal(renders.length,1);assert.equal(status.textContent,'Side-award definition saved as a new version.');
});

test('side-award fulfillment submits the immutable definition version and private status choice',async()=>{
 const root=makeRoot();const calls=[];
 bindEventSideAwards({root,getFormValues:()=>({get:name=>({definitionVersion:'2',expectedVersion:'3',state:'awarded',recipientParticipantId:'participant_1',privateNote:'Delivered directly',publicStatusApproved:'on',reason:'Confirmed delivery'}[name]??'')}),requestJson:async(url,options)=>{calls.push({url,options});return url.endsWith('/fulfillment')?{state:'awarded'}:{awards:[]};},render:()=>{}});
 const status={textContent:''};const form={dataset:{sideAwardEvent:'event_1',awardId:'award_1',definitionVersion:'2',expectedVersion:'3'},querySelector:selector=>selector==='[role="status"]'?status:null};
 await root.dispatch('submit',{target:{closest:selector=>selector==='form[data-side-award-fulfillment]'?form:null},preventDefault(){}});
 assert.equal(calls[0].url,'/api/events/event_1/side-awards/award_1/fulfillment');
 assert.deepEqual(JSON.parse(calls[0].options.body),{definitionVersion:2,expectedVersion:3,state:'awarded',recipientParticipantId:'participant_1',privateNote:'Delivered directly',publicStatusApproved:true,reason:'Confirmed delivery'});
 assert.ok(status.textContent.includes('saved as a new version'));
});

test('reports a saved side award when its refreshed list cannot be loaded', async () => {
 const root=makeRoot();let calls=0;
 bindEventSideAwards({root,getFormValues:()=>({get:name=>({awardName:'Award',awardScope:'event_night',eligibility:'Players',achievementCondition:'Winner',awardType:'recognition',tieHandling:'Shared',fulfillmentOwner:'Host',fulfillmentMethod:'In person',deliveryTiming:'After event',reason:'Set award'}[name]??'')}),requestJson:async()=>{calls+=1;if(calls===1)return {awardId:'award_1'};throw new Error('refresh failed');},render:()=>{}});
 const status={textContent:''};const submit={disabled:false};const target={replaceChildren(){},ownerDocument:{createElement:()=>({setAttribute(){},textContent:''})}};
 const form={dataset:{sideAwardEvent:'event_1',awardId:'',expectedVersion:'0'},querySelector:selector=>selector==='[role="status"]'?status:selector==='button[type="submit"]'?submit:null,closest:selector=>selector==='form[data-side-award-definition]'?form:selector==='section[data-event-side-awards-for]'?target:null};
 await root.dispatch('submit',{target:{closest:selector=>selector==='form[data-side-award-definition]'?form:null},preventDefault(){}});
 assert.equal(calls,2);
 assert.match(status.textContent,/Side-award definition was saved/);
 assert.match(status.textContent,/before making another change/);
 assert.equal(submit.disabled,true);
});
