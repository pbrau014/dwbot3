import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAdminGames, renderTimingInputs, renderScoringCoefficientControls, renderTournamentPrizePoolSummary, renderTournamentPhasePoolEditor, renderEventSideAwards } from '../src/ui/admin-game-view.js';

class Element {
 constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.attributes={};this.textContent='';this.value='';this.checked=false;}
 append(...items){this.children.push(...items);}
 replaceChildren(...items){this.children=[...items];}
 setAttribute(key,value){this.attributes[key]=value;}
}
const document={createElement(tag){return new Element(tag);},createTextNode(text){const node=new Element('#text');node.textContent=text;return node;}};
function descendants(node){return node.children.flatMap(child=>[child,...descendants(child)]);}

test('admin game screen offers timing entry only for opened Race and Grand games',()=>{
 const target=new Element('ul');target.ownerDocument=document;
 renderAdminGames(target,{games:[
  {game_id:'race1',round_number:1,game_number:1,score_kind:'race',status:'open',map_name:'Map',battle_mode:'Race',starts_at:'start',ends_at:'end'},
  {game_id:'grand1',round_number:1,game_number:2,score_kind:'grand',status:'closed',map_name:'Map',battle_mode:'Grand',starts_at:'start',ends_at:'end'},
  {game_id:'race2',round_number:1,game_number:3,score_kind:'race',status:'planned',map_name:'Map',battle_mode:'Race',starts_at:'start',ends_at:'end'},
  {game_id:'damage1',round_number:1,game_number:4,score_kind:'damage',status:'open',map_name:'Map',battle_mode:'Random',starts_at:'start',ends_at:'end'},
 ]},'event1');
 const controls=descendants(target).filter(item=>item.dataset.loadScoringInputs);
 assert.deepEqual(controls.map(item=>item.dataset.loadScoringInputs),['race1','grand1']);
 assert.ok(descendants(target).some(item=>item.textContent.includes('available after this game is opened')));
});

test('timing form shows audited source fields and preserves existing entry context',()=>{
 const target=new Element('div');target.ownerDocument=document;
 const result=renderTimingInputs(target,{gameId:'race1',metricCode:'race_elapsed_seconds',assignments:[{participantId:'p1',displayName:'Pilot',scoreInput:{value:88.1}}]});
 assert.equal(result.assignmentCount,1);
 const nodes=descendants(target);
 const form=target.children[0];
 assert.equal(form.dataset.scoringTimeParticipant,'p1');
 assert.equal(nodes.find(item=>item.name==='value').required,true);
 assert.equal(nodes.find(item=>item.name==='reason').required,true);
 assert.equal(nodes.find(item=>item.name==='sourceReference').required,true);
 assert.equal(nodes.find(item=>item.name==='value').value,'88.1');
 assert.ok(nodes.some(item=>item.textContent.includes('replacement will preserve the prior value')));
});

test('admin rounds expose occurrence-scoped coefficient loading and neutral bounded controls',()=>{
 const target=new Element('ul');target.ownerDocument=document;
 renderAdminGames(target,{games:[{game_id:'g1',round_number:2,game_number:1,score_kind:'damage',status:'planned',map_name:'Map',battle_mode:'Random',starts_at:'start',ends_at:'end'}]},'event1');
 const nodes=descendants(target);assert.ok(nodes.some(item=>item.dataset.loadScoringCoefficients==='true'));assert.ok(nodes.some(item=>item.dataset.scoringCoefficientsFor==='2'));
 const profileTarget=new Element('div');profileTarget.ownerDocument=document;
 const rendered=renderScoringCoefficientControls(profileTarget,{ready:true,eventId:'event1',roundNumber:2,scoringNightKey:'2026-11-10',scoreKind:'damage',profileVersion:0,settings:{pool:100,multiplier:1,tierPower:1},classWeights:{Destroyer:1,Cruiser:1,Battleship:1}});
 assert.equal(rendered.ready,true);const controls=descendants(profileTarget);assert.ok(controls.some(item=>item.textContent.includes('neutral starting value is 1.0')));
 assert.ok(controls.filter(item=>item.dataset.coefficientAdjust==='true').length>0);assert.ok(controls.some(item=>item.textContent==='Preview impact'));assert.ok(controls.some(item=>item.textContent==='Reset coefficients to 1.0'));assert.ok(controls.some(item=>item.textContent==='Save coefficient version'));
 assert.equal(controls.find(item=>item.name==='setting__tierPower').value,'1');assert.equal(controls.find(item=>item.name==='reason').required,true);
});

test('admin game list distinguishes the formula family from a selected manual metric',()=>{
 const target=new Element('ul');target.ownerDocument=document;
 renderAdminGames(target,{games:[{game_id:'g1',round_number:2,game_number:1,score_kind:'damage',primary_metric:'spotting_damage',status:'planned',map_name:'Map',battle_mode:'Random',starts_at:'start',ends_at:'end'}]},'event1');
 assert.ok(descendants(target).some(item=>item.textContent.includes('damage formula · Spotting damage primary')));
});

test('admin pool summary exposes phase defaults and nightly override controls',()=>{
 const target=new Element('section');target.ownerDocument=document;
 renderTournamentPrizePoolSummary(target,{eventId:'e1',poolScheduleChoice:'amount_by_phase',nights:[{scoringNightKey:'2026-11-20',scoreKind:'damage',poolStatus:'unassigned',tournamentPhase:'regular_season',gameCount:7}],status:'incomplete',blockers:[]});
 const nodes=descendants(target);assert.ok(nodes.some(item=>item.textContent.includes('Phase default equation pools')));assert.ok(nodes.some(item=>item.dataset.loadPhasePool==='regular_season'));assert.ok(nodes.some(item=>item.textContent.includes('night-specific profile overrides')));
});

test('admin phase-pool editor requires preview and reason before save',()=>{
 const target=new Element('div');target.ownerDocument=document;
 const result=renderTournamentPhasePoolEditor(target,{ready:true,eventId:'e1',tournamentPhase:'regular_season',profileVersion:2,poolAmount:180,roundCount:3});
 assert.equal(result.ready,true);const nodes=descendants(target);assert.equal(nodes.find(item=>item.name==='poolAmount').value,'180');assert.equal(nodes.find(item=>item.name==='reason').required,true);assert.ok(nodes.some(item=>item.textContent==='Preview phase impact'));assert.equal(nodes.find(item=>item.textContent==='Save phase pool').disabled,true);
});

test('admin side-award view separates private fulfillment from approved public copy and exposes versioned forms',()=>{
 const target=new Element('section');target.ownerDocument=document;
 const result=renderEventSideAwards(target,{awards:[{definition:{awardId:'award1',definitionVersion:2,awardName:'Night award',awardScope:'event_night',eligibility:'Registered players',achievementCondition:'Highest damage',awardType:'game_currency',amount:500,amountUnit:'doubloons',tieHandling:'Shared award',fulfillmentOwner:'Organizer',fulfillmentMethod:'Discord DM',deliveryTiming:'After results lock',publicDisplayApproved:false,publicDescription:null},fulfillment:{fulfillmentVersion:3,definitionVersion:2,state:'awarded',recipientParticipantId:'participant1',privateNote:'Delivered privately',publicStatusApproved:false}}]},'event1');
 const nodes=descendants(target);assert.equal(result.awardCount,1);assert.equal(nodes.filter(item=>item.dataset.sideAwardDefinition==='true').length,2);assert.equal(nodes.filter(item=>item.dataset.sideAwardFulfillment==='true').length,1);
 const edit=nodes.find(item=>item.dataset.sideAwardDefinition==='true'&&item.dataset.expectedVersion==='2');assert.equal(edit.dataset.awardId,'award1');
 const fulfillment=nodes.find(item=>item.dataset.sideAwardFulfillment==='true');assert.equal(fulfillment.dataset.definitionVersion,'2');assert.equal(fulfillment.dataset.expectedVersion,'3');
 assert.ok(nodes.some(item=>item.textContent.includes('private to administrators')));assert.ok(nodes.some(item=>item.name==='privateNote'));assert.ok(nodes.some(item=>item.name==='publicDisplayApproved'&&item.checked===false));
 assert.ok(nodes.some(item=>item.textContent.includes('Approve this award name and description for display to all participants')));
});

test('side-award summary excludes stale fulfillment and never carries an old recipient into a revised award',()=>{
 const target=new Element('section');target.ownerDocument=document;
 renderEventSideAwards(target,{awards:[{definition:{awardId:'award1',definitionVersion:2,awardName:'Night award',awardScope:'event_night',eligibility:'Registered players',achievementCondition:'Highest damage',awardType:'game_currency',amount:500,amountUnit:'doubloons',itemDescription:null,tieHandling:'Shared award',fulfillmentOwner:'Organizer',fulfillmentMethod:'Discord DM',deliveryTiming:'After results lock',publicDisplayApproved:false,publicDescription:null},fulfillment:{fulfillmentVersion:3,definitionVersion:1,state:'awarded',recipientParticipantId:'former-recipient',privateNote:'old private note',publicStatusApproved:true}}]},'event1');
 const nodes=descendants(target);const fulfillment=nodes.find(item=>item.dataset.sideAwardFulfillment==='true');
 assert.equal(fulfillment.dataset.definitionVersion,'2');assert.equal(nodes.find(item=>item.name==='state').value,'pending');
 assert.equal(nodes.find(item=>item.name==='recipientParticipantId').value,'');assert.equal(nodes.find(item=>item.name==='privateNote').value,'');
 assert.equal(nodes.find(item=>item.name==='publicStatusApproved').checked,false);
 assert.ok(nodes.some(item=>item.textContent.includes('needs confirmation for the current award definition')));
 assert.ok(nodes.some(item=>item.tagName==='li'&&item.textContent.includes('Needs confirmation: 1')));
 assert.ok(nodes.some(item=>item.tagName==='li'&&item.textContent.includes('Organizer-recorded awarded: 0')));
 assert.equal(nodes.some(item=>item.textContent.includes('former-recipient')||item.textContent.includes('old private note')),false);
});
