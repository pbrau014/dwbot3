import { createHash } from 'node:crypto';
import { readGameOpeningSnapshot } from './game-opening-snapshot.js';
import { inspectRequiredScreenshot } from './physical-evidence-integrity.js';

const HASH=/^[a-f0-9]{64}$/;
const categories=Object.freeze(['personal_score','team_score','detailed_report','credits_xp','replay','python_log']);
const statuses=new Set(['required','optional','not_collected']);
const fail=code=>{throw Object.assign(new Error(code),{code,status:409});};
const digest=value=>createHash('sha256').update(value).digest('hex');
const parse=(value,code)=>{try{return JSON.parse(value);}catch{fail(code);}};

function normalizeItems(items) {
  if(!Array.isArray(items)||items.length!==categories.length||
     items.some(item=>!item||!categories.includes(item.id)||!statuses.has(item.status)))fail('fixture_evidence_policy_invalid');
  const byId=new Map(items.map(item=>[item.id,item.status]));
  if(byId.size!==categories.length)fail('fixture_evidence_policy_invalid');
  return Object.freeze(categories.map(id=>Object.freeze({id,status:byId.get(id)})));
}

// Internal review authority only. The trusted physical reader supplies the
// accepted source lineage inside the same transaction, never a caller receipt.
// This does not authorize a team total, complete schedule or official score.
export function createFixtureLogPolicyAuthority({db,artifactsPath,inspectPhysicalArenaBound}) {
  function inspect(input={}) {
    if(!db.isTransaction)fail('transaction_required');
    const bound=inspectPhysicalArenaBound(input);
    if(!HASH.test(bound?.physicalArenaBoundRevision||'')||!Array.isArray(bound.physicalEvidence)||bound.physicalEvidence.length!==2||
       !['python_log','replay'].every(category=>bound.physicalEvidence.filter(receipt=>receipt?.category===category).length===1))fail('fixture_physical_authority_unavailable');
    const {eventId,gameId,configurationId,participantId,submissionId}=bound;
    const opening=readGameOpeningSnapshot({db,eventId,gameId});
    if(!opening)fail('opening_snapshot_missing');
    const {snapshot,snapshotSha256}=opening;
    if(snapshotSha256!==bound.openingSnapshotSha256||snapshot.configurationId!==configurationId)fail('opening_policy_conflict');
    const config=db.prepare(`SELECT c.configuration_json,c.configuration_sha256,c.setup_confirmation_id,
      k.artifact_sha256,p.policy_version,p.statuses_json
      FROM event_games g JOIN event_configuration_versions c ON c.event_configuration_id=g.event_configuration_id AND c.event_id=g.event_id
      JOIN organizer_setup_readiness_confirmations k ON k.confirmation_id=c.setup_confirmation_id
      LEFT JOIN event_game_evidence_policies p ON p.game_id=g.game_id
      WHERE g.event_id=? AND g.game_id=? AND c.event_configuration_id=? AND g.status IN ('open','closed')`).get(eventId,gameId,configurationId);
    if(!config||!HASH.test(config.configuration_sha256||'')||typeof config.configuration_json!=='string'||
       digest(config.configuration_json)!==config.configuration_sha256||config.artifact_sha256!==config.configuration_sha256||
       snapshot.configurationSha256!==config.configuration_sha256)fail('fixture_policy_configuration_unverified');
    const policy=parse(config.configuration_json,'fixture_policy_configuration_unverified')?.rulePackage?.evidenceCollectionPolicy;
    if(policy?.schemaVersion!==1||!['tournament_wide','per_occurrence_override'].includes(policy.scope)||
       policy.status!==(policy.scope==='per_occurrence_override'?'host_selected_policy_occurrence_enforced':'host_selected_policy_tournament_wide'))fail('fixture_evidence_policy_invalid');
    const defaults=normalizeItems(policy.items);
    const current=config.policy_version===null?null:{version:config.policy_version,items:parse(config.statuses_json,'opening_policy_conflict')};
    if(JSON.stringify(snapshot.occurrencePolicy)!==JSON.stringify(current))fail('opening_policy_conflict');
    let effective=defaults,occurrenceVersion=null;
    if(policy.scope==='per_occurrence_override') {
      if(!current||!Number.isSafeInteger(current.version)||current.version<1)fail('fixture_evidence_policy_invalid');
      effective=normalizeItems(current.items);occurrenceVersion=current.version;
    } else if(current!==null)fail('fixture_evidence_policy_invalid');
    // Selected sources must both be collected, even when optional. Their
    // exact physical receipts were verified by the preceding trusted reader.
    if(effective.some(item=>['replay','python_log'].includes(item.id)&&item.status==='not_collected'))fail('selected_source_not_collected');
    const requiredScreenshotEvidence=[];
    for(const item of effective) {
      if(item.status!=='required'||['replay','python_log'].includes(item.id))continue;
      const result=inspectRequiredScreenshot({db,artifactsPath,eventId,participantId,submissionId,gameId,category:item.id,scope:policy.scope});
      if(!result.receipt)fail(result.reason||'required_screenshot_integrity_invalid');
      requiredScreenshotEvidence.push(result.receipt);
    }
    const evidencePolicy=Object.freeze({scope:policy.scope,configurationId,configurationSha256:config.configuration_sha256,
      confirmationId:config.setup_confirmation_id,occurrenceVersion,items:effective});
    const policyBoundRevision=digest(JSON.stringify(['dwbot3-fixture-log-policy-v1',bound.physicalArenaBoundRevision,
      snapshotSha256,evidencePolicy,requiredScreenshotEvidence]));
    return Object.freeze({...bound,evidencePolicy,requiredScreenshotEvidence:Object.freeze(requiredScreenshotEvidence),policyBoundRevision});
  }
  function verify(input={}) {
    if(typeof input.expectedPolicyBoundRevision!=='string'||!HASH.test(input.expectedPolicyBoundRevision))fail('policy_bound_revision_required');
    const result=inspect(input);
    if(result.policyBoundRevision!==input.expectedPolicyBoundRevision)fail('stale_policy_bound_revision');
    return result;
  }
  return Object.freeze({inspect,verify});
}
