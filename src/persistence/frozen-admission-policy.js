import {createHash} from 'node:crypto';
import {readGameOpeningSnapshot} from './game-opening-snapshot.js';
const HASH=/^[a-f0-9]{64}$/;
const ids=['personal_score','team_score','detailed_report','credits_xp','replay','python_log'];
const digest=s=>createHash('sha256').update(s).digest('hex');
const deny=()=>{throw Error('Unverified frozen admission policy');};
function normalize(items){
 if(!Array.isArray(items)||items.length!==ids.length||new Set(items.map(x=>x?.id)).size!==ids.length||items.some(x=>!ids.includes(x?.id)||!['required','optional','not_collected'].includes(x.status)))deny();
 return Object.freeze(ids.map(id=>Object.freeze({id,status:items.find(x=>x.id===id).status})));
}
// Read-only policy resolver. A null result marks an unbound legacy occurrence,
// never a verified frozen policy. New persistence must independently revalidate.
export function readFrozenAdmissionPolicy({db,eventId,gameId}){
 const ownsTransaction=!db.isTransaction;
 if(ownsTransaction)db.exec('BEGIN');
 try{
  const result=read();
  if(ownsTransaction)db.exec('COMMIT');
  return result;
 }catch(error){if(ownsTransaction&&db.isTransaction)db.exec('ROLLBACK');throw error;}
 function read(){
  const game=db.prepare(`SELECT g.event_configuration_id,g.primary_metric,g.score_kind,c.configuration_json,c.configuration_sha256,
   c.setup_confirmation_id,k.artifact_sha256,p.policy_version,p.statuses_json
   FROM event_games g LEFT JOIN event_configuration_versions c ON c.event_configuration_id=g.event_configuration_id AND c.event_id=g.event_id
   LEFT JOIN organizer_setup_readiness_confirmations k ON k.confirmation_id=c.setup_confirmation_id
   LEFT JOIN event_game_evidence_policies p ON p.game_id=g.game_id
   WHERE g.event_id=? AND g.game_id=? AND g.status IN ('open','closed')`).get(eventId,gameId);
  if(!game)deny();
  const opening=readGameOpeningSnapshot({db,eventId,gameId});
  if(!opening){
   if(db.prepare('SELECT 1 FROM fixture_game_bindings WHERE event_id=? AND game_id=?').get(eventId,gameId))deny();
   return null;
  }
  const {snapshot,snapshotSha256}=opening;
  if(typeof game.configuration_json!=='string'||!HASH.test(game.configuration_sha256||'')||digest(game.configuration_json)!==game.configuration_sha256||
   game.artifact_sha256!==game.configuration_sha256||snapshot.configurationId!==game.event_configuration_id||snapshot.configurationSha256!==game.configuration_sha256||
   snapshot.primaryMetric!==game.primary_metric||snapshot.scoreKind!==game.score_kind)deny();
  const policy=JSON.parse(game.configuration_json)?.rulePackage?.evidenceCollectionPolicy;
  if(policy?.schemaVersion!==1||!['tournament_wide','per_occurrence_override'].includes(policy.scope)||policy.status!==(policy.scope==='tournament_wide'?'host_selected_policy_tournament_wide':'host_selected_policy_occurrence_enforced'))deny();
  let effective=normalize(policy.items);
  const current=game.policy_version===null?null:{version:game.policy_version,items:JSON.parse(game.statuses_json)};
  if(JSON.stringify(snapshot.occurrencePolicy)!==JSON.stringify(current))deny();
  if(policy.scope==='per_occurrence_override'){
   if(!current||!Number.isSafeInteger(current.version)||current.version<1)deny();
   effective=normalize(current.items);
  }else if(current!==null||game.statuses_json!==null)deny();
  return Object.freeze({scope:policy.scope,configurationId:game.event_configuration_id,configurationSha256:game.configuration_sha256,confirmationId:game.setup_confirmation_id,openingSnapshotSha256:snapshotSha256,occurrenceVersion:current?.version??null,items:effective,configuredMetric:game.primary_metric||game.score_kind});
 }
}
