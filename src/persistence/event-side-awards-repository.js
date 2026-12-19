import { createHash, randomUUID } from 'node:crypto';
import { assertSettingsEditable } from './settings-deadline.js';

const ID=/^[A-Za-z0-9_-]{1,100}$/;
const PHASES=new Set(['pilot','single_event','regular_season','postseason','grand_yolo_final','custom']);
const SCOPES=new Set(['event_night','regular_season','postseason','grand_final','game_match_round','team_award']);
const TYPES=new Set(['cash','game_currency','item','recognition','other']);
const STATES=new Set(['pending','awarded','void']);
const UTC=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function timestamp(value){return typeof value==='string'&&UTC.test(value)&&!Number.isNaN(Date.parse(value))&&new Date(value).toISOString()===value;}
function requiredText(value,max){return typeof value==='string'&&value.trim().length>0&&value.trim().length<=max;}
function hash(value){return createHash('sha256').update(JSON.stringify(value)).digest('hex');}

function checkedDefinition(value={}){
 if(!SCOPES.has(value.awardScope)||!PHASES.has(value.tournamentPhase)&&value.tournamentPhase!==null||
    !(value.scoringNightKey===null||/^\d{4}-\d{2}-\d{2}$/.test(value.scoringNightKey))||
    !(value.gameId===null||ID.test(value.gameId||''))||!requiredText(value.awardName,160)||!requiredText(value.eligibility,2000)||
    !requiredText(value.achievementCondition,2000)||!TYPES.has(value.awardType)||!requiredText(value.tieHandling,1000)||
    !requiredText(value.fulfillmentOwner,160)||!requiredText(value.fulfillmentMethod,1000)||!requiredText(value.deliveryTiming,500)||
    typeof value.publicDisplayApproved!=='boolean'||(value.publicDisplayApproved&&!requiredText(value.publicDescription,1000))||
    (value.publicDescription!==null&&value.publicDescription!==undefined&&(typeof value.publicDescription!=='string'||value.publicDescription.length>1000))||
    (['cash','game_currency'].includes(value.awardType)?typeof value.amount!=='number'||!Number.isFinite(value.amount)||value.amount<0||!requiredText(value.amountUnit,40):value.amount!==null||value.amountUnit!==null)||
    (value.awardType==='item'?!requiredText(value.itemDescription,1000):value.itemDescription!==null)){
  throw Object.assign(new Error('Side award definition is invalid.'),{code:'invalid_side_award_definition'});
 }
 if((value.awardScope==='event_night')!==(value.scoringNightKey!==null)||(value.awardScope==='game_match_round')!==(value.gameId!==null)){
  throw Object.assign(new Error('Side award scope needs its matching event-night or game association.'),{code:'side_award_scope_association_invalid'});
 }
 return Object.freeze({awardScope:value.awardScope,tournamentPhase:value.tournamentPhase,scoringNightKey:value.scoringNightKey,gameId:value.gameId,
  awardName:value.awardName.trim(),eligibility:value.eligibility.trim(),achievementCondition:value.achievementCondition.trim(),awardType:value.awardType,
  amount:value.amount,amountUnit:value.amountUnit, itemDescription:value.itemDescription, tieHandling:value.tieHandling.trim(),
  fulfillmentOwner:value.fulfillmentOwner.trim(),fulfillmentMethod:value.fulfillmentMethod.trim(),deliveryTiming:value.deliveryTiming.trim(),
  publicDisplayApproved:value.publicDisplayApproved,publicDescription:value.publicDisplayApproved?value.publicDescription.trim():null});
}

export function createEventSideAwardsRepository({db,adminAudit}={}){
 if(!db||typeof db.prepare!=='function'||typeof db.exec!=='function'||typeof adminAudit?.insertInTransaction!=='function')throw new Error('Side-award persistence dependencies are required.');
 function getLatestDefinition({eventId,awardId}){
  const row=db.prepare('SELECT d.* FROM event_side_award_definition_versions d JOIN event_side_awards a ON a.award_id=d.award_id WHERE d.event_id=? AND d.award_id=? ORDER BY d.definition_version DESC LIMIT 1').get(eventId,awardId);
  return row?Object.freeze({awardId:row.award_id,eventId:row.event_id,eventConfigurationId:row.event_configuration_id,definitionVersion:row.definition_version,
   awardScope:row.award_scope,tournamentPhase:row.tournament_phase,scoringNightKey:row.scoring_night_key,gameId:row.game_id,awardName:row.award_name,eligibility:row.eligibility,
   achievementCondition:row.achievement_condition,awardType:row.award_type,amount:row.amount,amountUnit:row.amount_unit,itemDescription:row.item_description,
   tieHandling:row.tie_handling,fulfillmentOwner:row.fulfillment_owner,fulfillmentMethod:row.fulfillment_method,deliveryTiming:row.delivery_timing,
   publicDisplayApproved:Boolean(row.public_display_approved),publicDescription:row.public_description,definitionSha256:row.definition_sha256,createdBy:row.created_by,createdAt:row.created_at,reason:row.reason}):null;
 }
 function getLatestFulfillment({eventId,awardId}){
  const row=db.prepare('SELECT * FROM event_side_award_fulfillment_versions WHERE event_id=? AND award_id=? ORDER BY fulfillment_version DESC LIMIT 1').get(eventId,awardId);
  return row?Object.freeze({awardId:row.award_id,eventId:row.event_id,fulfillmentVersion:row.fulfillment_version,definitionVersion:row.definition_version,
   state:row.fulfillment_state,recipientParticipantId:row.recipient_participant_id,privateNote:row.private_fulfillment_note,publicStatusApproved:Boolean(row.public_status_approved),
   fulfillmentSha256:row.fulfillment_sha256,createdBy:row.created_by,createdAt:row.created_at,reason:row.reason}):null;
 }
 function listForEvent({eventId}={}){
  return db.prepare('SELECT award_id FROM event_side_awards WHERE event_id=? ORDER BY created_at,award_id').all(eventId).map(row=>Object.freeze({definition:getLatestDefinition({eventId,awardId:row.award_id}),fulfillment:getLatestFulfillment({eventId,awardId:row.award_id})}));
 }
 function saveDefinition({eventId,eventConfigurationId,awardId=null,expectedVersion=0,definition,actor,reason,createdAt=new Date().toISOString()}={}){
  if(actor?.role!=='administrator'||!requiredText(actor.identity,100)||!ID.test(eventId||'')||!ID.test(eventConfigurationId||'')||
    !(awardId===null||ID.test(awardId||''))||!Number.isSafeInteger(expectedVersion)||expectedVersion<0||!requiredText(reason,500)||!timestamp(createdAt)){
   throw Object.assign(new Error('Administrator side-award save is invalid.'),{code:'invalid_side_award_save'});
  }
  const item=checkedDefinition(definition);const id=awardId||randomUUID();
  db.exec('BEGIN IMMEDIATE');try{
   const config=db.prepare('SELECT event_id FROM event_configuration_versions WHERE event_configuration_id=?').get(eventConfigurationId);
   if(!config||config.event_id!==eventId)throw new Error('Side award must use the current configuration for this event.');
   assertSettingsEditable(db,{eventId,at:createdAt});
   const prior=getLatestDefinition({eventId,awardId:id});const actual=prior?.definitionVersion||0;
   if(actual!==expectedVersion)throw Object.assign(new Error('Side-award definition changed since it was loaded.'),{code:'side_award_version_conflict'});
   if(!prior)db.prepare('INSERT INTO event_side_awards(award_id,event_id,created_by,created_at) VALUES(?,?,?,?)').run(id,eventId,actor.identity.trim(),createdAt);
   const definitionVersion=actual+1;const payload={awardId:id,eventId,eventConfigurationId,definitionVersion,...item};const definitionSha256=hash(payload);
   db.prepare(`INSERT INTO event_side_award_definition_versions(award_id,definition_version,event_id,event_configuration_id,award_scope,tournament_phase,scoring_night_key,game_id,award_name,eligibility,achievement_condition,award_type,amount,amount_unit,item_description,tie_handling,fulfillment_owner,fulfillment_method,delivery_timing,public_display_approved,public_description,definition_sha256,created_by,created_at,reason)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,definitionVersion,eventId,eventConfigurationId,item.awardScope,item.tournamentPhase,item.scoringNightKey,item.gameId,item.awardName,item.eligibility,item.achievementCondition,item.awardType,item.amount,item.amountUnit,item.itemDescription,item.tieHandling,item.fulfillmentOwner,item.fulfillmentMethod,item.deliveryTiming,item.publicDisplayApproved?1:0,item.publicDescription,definitionSha256,actor.identity.trim(),createdAt,reason.trim());
   if(!prior){const fulfillment={awardId:id,fulfillmentVersion:1,definitionVersion,eventId,state:'pending',recipientParticipantId:null,privateNote:null,publicStatusApproved:false};const fulfillmentSha256=hash(fulfillment);
    db.prepare('INSERT INTO event_side_award_fulfillment_versions(award_id,fulfillment_version,definition_version,event_id,fulfillment_state,recipient_participant_id,private_fulfillment_note,public_status_approved,fulfillment_sha256,created_by,created_at,reason) VALUES(?,1,1,?,\'pending\',NULL,NULL,0,?,?,?,?)').run(id,eventId,fulfillmentSha256,actor.identity.trim(),createdAt,'Initial pending fulfillment');}
   adminAudit.insertInTransaction({actor,action:prior?'side_award.definition.update':'side_award.definition.create',targetType:'event_side_award',targetId:id,occurredAt:createdAt,before:prior?{definitionVersion:prior.definitionVersion,definitionSha256:prior.definitionSha256}:null,after:{definitionVersion,eventConfigurationId,definitionSha256,scope:item.awardScope,publicDisplayApproved:item.publicDisplayApproved,reason:reason.trim()}});
   db.exec('COMMIT');return Object.freeze({definition:getLatestDefinition({eventId,awardId:id}),fulfillment:getLatestFulfillment({eventId,awardId:id})});
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 function recordFulfillment({eventId,awardId,definitionVersion,expectedVersion,state,recipientParticipantId=null,privateNote=null,publicStatusApproved=false,actor,reason,createdAt=new Date().toISOString()}={}){
  if(actor?.role!=='administrator'||!requiredText(actor.identity,100)||!ID.test(eventId||'')||!ID.test(awardId||'')||!Number.isSafeInteger(definitionVersion)||definitionVersion<1||!Number.isSafeInteger(expectedVersion)||expectedVersion<1||!STATES.has(state)||
   !(recipientParticipantId===null||ID.test(recipientParticipantId||''))||!(privateNote===null||typeof privateNote==='string'&&privateNote.length<=2000)||typeof publicStatusApproved!=='boolean'||!requiredText(reason,500)||!timestamp(createdAt)||
   ((state==='awarded')!==(recipientParticipantId!==null)))throw Object.assign(new Error('Administrator side-award fulfillment update is invalid.'),{code:'invalid_side_award_fulfillment'});
  db.exec('BEGIN IMMEDIATE');try{
   const definition=getLatestDefinition({eventId,awardId});if(!definition||definition.definitionVersion!==definitionVersion)throw Object.assign(new Error('Side-award definition changed; reload before recording fulfillment.'),{code:'side_award_definition_conflict'});
   const prior=getLatestFulfillment({eventId,awardId});if(!prior||prior.fulfillmentVersion!==expectedVersion)throw Object.assign(new Error('Side-award fulfillment changed since it was loaded.'),{code:'side_award_fulfillment_conflict'});
   if(publicStatusApproved&&!definition.publicDisplayApproved)throw new Error('A private award definition cannot publish fulfillment status.');
   const fulfillmentVersion=expectedVersion+1;const payload={awardId,fulfillmentVersion,definitionVersion,eventId,state,recipientParticipantId,privateNote,publicStatusApproved};const fulfillmentSha256=hash(payload);
   db.prepare('INSERT INTO event_side_award_fulfillment_versions(award_id,fulfillment_version,definition_version,event_id,fulfillment_state,recipient_participant_id,private_fulfillment_note,public_status_approved,fulfillment_sha256,created_by,created_at,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(awardId,fulfillmentVersion,definitionVersion,eventId,state,recipientParticipantId,privateNote,publicStatusApproved?1:0,fulfillmentSha256,actor.identity.trim(),createdAt,reason.trim());
   adminAudit.insertInTransaction({actor,action:'side_award.fulfillment.record',targetType:'event_side_award',targetId:awardId,occurredAt:createdAt,before:{fulfillmentVersion:prior.fulfillmentVersion,state:prior.state,recipientParticipantId:prior.recipientParticipantId},after:{fulfillmentVersion,state,recipientParticipantId,publicStatusApproved,reason:reason.trim()}});
   db.exec('COMMIT');return getLatestFulfillment({eventId,awardId});
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 return Object.freeze({listForEvent,getLatestDefinition,getLatestFulfillment,saveDefinition,recordFulfillment});
}
