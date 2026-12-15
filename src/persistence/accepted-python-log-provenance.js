import { createHash } from 'node:crypto';
import { inspectRetainedPythonLog, inspectRequiredReplay } from './physical-evidence-integrity.js';

const fail=code=>{throw Object.assign(new Error(code),{code,status:409});};
const HASH=/^[a-f0-9]{64}$/;
const canonicalTime=value=>typeof value==='string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===value;
const fields=Object.freeze({damage:{path:'data.damage',unit:'damage'},kills:{path:'data.shipsKilled',unit:'ships'}});

// Existing identity/provenance readers do not revalidate physical files. The
// separate physical reader below verifies selected bytes, not policy, team
// aggregation, decoded output bytes or approval to write official scores.
export function createAcceptedPythonLogProvenanceReader({db,inspectOpeningBound,artifactsPath}) {
  const selected=db.prepare(`SELECT f.selected_value_json,f.review_state,f.selected_candidate_id,
    f.selected_replay_candidate_id,f.selected_correction_id,
    c.candidate_id,c.submission_id,c.field_code,c.normalized_value_json,c.raw_value_json,c.unit,
    c.source_path,c.source_line_number,c.candidate_status,c.parser_version,c.mapping_version,
    c.arena_unique_id,c.evidence_id,c.evidence_sha256,c.event_configuration_id,
    c.event_configuration_version,c.event_configuration_sha256,c.client_build,c.client_build_status,
    e.submission_id AS evidence_submission_id,e.evidence_type,e.content_sha256,e.deletion_state,e.storage_key,
    v.configuration_version,v.configuration_sha256,
    l.event_id AS link_event_id,l.participant_id AS link_participant_id,l.game_id AS link_game_id,
    l.evidence_kind,l.evidence_category,l.association_method,l.associated_at
    FROM reconciled_fields f JOIN python_log_field_candidates c ON c.candidate_id=f.selected_python_log_candidate_id
    JOIN evidence_records e ON e.evidence_id=c.evidence_id
    JOIN event_configuration_versions v ON v.event_configuration_id=? AND v.event_id=?
    LEFT JOIN evidence_occurrence_links l ON l.evidence_submission_id=c.submission_id
    WHERE f.record_id=? AND f.field_name=?`);
  const competing=db.prepare("SELECT COUNT(*) AS n FROM python_log_field_candidates WHERE submission_id=? AND field_code=? AND candidate_status<>'missing'");
  const replay=db.prepare("SELECT replay_artifact_id,sha256 FROM replay_artifacts WHERE submission_id=? AND deletion_state='present' ORDER BY replay_artifact_id LIMIT 2");
  function inspect(input={}) {
    if(!db.isTransaction)fail('transaction_required');
    const metric=input.metric;
    if(typeof metric!=='string'||!Object.hasOwn(fields,metric))fail('unsupported_log_provenance_metric');
    const result=inspectOpeningBound(input);
    const row=selected.get(result.configurationId,result.eventId,result.recordId,metric);
    if(!row||row.review_state!=='populated'||row.selected_candidate_id!==null||row.selected_replay_candidate_id!==null||row.selected_correction_id!==null||
        row.submission_id!==result.submissionId||row.field_code!==metric||row.candidate_status!=='mapped')fail('selected_log_provenance_unavailable');
    let value;try{value=JSON.parse(row.selected_value_json);}catch{fail('invalid_log_metric_value');}
    if(!Number.isSafeInteger(value)||value<0||row.normalized_value_json!==row.selected_value_json||row.raw_value_json!==row.selected_value_json||
        row.unit!==fields[metric].unit||row.source_path!==fields[metric].path||!Number.isSafeInteger(row.source_line_number)||row.source_line_number<1||
        row.parser_version!=='1'||row.mapping_version!=='python-log-crosswalk-2026-11-12.v1'||!/^\d{1,40}$/.test(row.arena_unique_id||''))fail('invalid_log_metric_provenance');
    if(row.event_configuration_id!==result.configurationId||row.event_configuration_version!==row.configuration_version||
        row.event_configuration_sha256!==row.configuration_sha256||!HASH.test(row.configuration_sha256||''))fail('log_configuration_conflict');
    if(row.evidence_submission_id!==result.submissionId||row.evidence_type!=='participant_python_log'||row.deletion_state!=='present'||
        !HASH.test(row.evidence_sha256||'')||row.evidence_sha256!==row.content_sha256||!row.storage_key)fail('log_evidence_unavailable');
    if(row.link_event_id!==result.eventId||row.link_participant_id!==result.participantId||row.link_game_id!==result.gameId||
        row.evidence_kind!=='replay_python_log'||row.evidence_category!=='replay_python_log')fail('log_occurrence_conflict');
    if(competing.get(result.submissionId,metric).n!==1)fail('ambiguous_log_source');
    const artifacts=replay.all(result.submissionId);
    if(artifacts.length!==1||!HASH.test(artifacts[0].sha256||''))fail('retained_replay_identity_unavailable');
    const provenanceRevision=createHash('sha256').update(JSON.stringify([
      'dwbot3-opening-bound-python-log-provenance-v1',result.openingBoundRevision,metric,row,artifacts[0],
    ])).digest('hex');
    return Object.freeze({...result,metric,value,measurementScope:'participant',candidateId:row.candidate_id,
      evidenceId:row.evidence_id,arenaUniqueId:row.arena_unique_id,provenanceRevision});
  }
  function verify(input={}) {
    if(typeof input.expectedProvenanceRevision!=='string'||!HASH.test(input.expectedProvenanceRevision))fail('provenance_revision_required');
    const result=inspect(input);
    if(result.provenanceRevision!==input.expectedProvenanceRevision)fail('stale_log_provenance_revision');
    return result;
  }
  // A separate, stricter gate: a retained replay alone cannot prove that the
  // selected log field belongs to the same arena or accepted participant.
  function readArenaBound(input={}, physical=false) {
    const result=inspect(input);
    const runs=db.prepare(`SELECT r.replay_run_id,r.metadata_json,r.output_sha256,r.output_byte_length,
      a.replay_artifact_id,a.sha256,i.identity_review_id,i.game_account_link_id,i.replay_account_db_id,
      ac.account_db_id,ac.realm,ac.verified_at AS account_verified_at,ac.revoked_at AS account_revoked_at,
      i.verified_at AS identity_verified_at,g.assigned_at,c.evidence_sha256,c.event_configuration_version,c.event_configuration_sha256,c.source_path
      FROM submission_game_assignments g JOIN replay_parse_runs r ON r.replay_run_id=g.evidence_reference
      JOIN replay_artifacts a ON a.replay_artifact_id=r.replay_artifact_id AND a.submission_id=g.submission_id
      JOIN replay_identity_reviews i ON i.replay_run_id=r.replay_run_id
      JOIN participant_game_accounts ac ON ac.game_account_link_id=i.game_account_link_id AND ac.participant_id=i.participant_id
      JOIN python_log_field_candidates c ON c.candidate_id=? AND c.submission_id=g.submission_id
      WHERE g.submission_id=? AND g.game_id=? AND g.assignment_method='verified_schedule_match'
      AND a.deletion_state='present' AND i.participant_id=? AND i.verification_status='confirmed'
      AND i.verification_method='automatic_roster_match'
      ORDER BY i.identity_review_id LIMIT 2`).all(result.candidateId,result.submissionId,result.gameId,result.participantId);
    if(runs.length!==1)fail('verified_replay_run_unavailable');
    const run=runs[0];
    if(!HASH.test(run.output_sha256||'')||!Number.isSafeInteger(run.output_byte_length)||run.output_byte_length<=0||
       !HASH.test(run.sha256||'')||run.replay_account_db_id!==run.account_db_id)fail('verified_replay_run_unavailable');
    // Automatic acceptance confirms the identity and assigns the game in the
    // same transaction with the same acceptedAt. Later revocation is not a
    // retrospective correction. Current admission is checked separately.
    const {account_revoked_at:revokedAt,...historicalRun}=run;
    if(!canonicalTime(run.account_verified_at)||!canonicalTime(run.identity_verified_at)||
       !canonicalTime(run.assigned_at)||run.identity_verified_at!==run.assigned_at||
       run.account_verified_at>run.assigned_at||
       (revokedAt!==null&&(!canonicalTime(revokedAt)||revokedAt<=run.assigned_at)))fail('historical_account_authorization_unavailable');
    let metadata;try{metadata=JSON.parse(run.metadata_json);}catch{fail('replay_log_arena_conflict');}
    const correlation=metadata?.participantPythonLogCorrelation;
    const anchor=correlation?.replayMetadataAnchor;
    const schedule=metadata?.scheduledGameAssessment;
    if(!/^[0-9]{1,40}$/.test(result.arenaUniqueId)||/^0+$/.test(result.arenaUniqueId)||
       metadata?.arenaUniqueId!==result.arenaUniqueId||correlation?.expectedArenaUniqueId!==result.arenaUniqueId||
       correlation.status!=='matched'||correlation.matchCount!==1||correlation.source?.sha256!==run.evidence_sha256||
       correlation.parser?.name!=='dwbot-python-log-structural'||correlation.parser.version!=='1'||
       correlation.mappingVersion!=='python-log-crosswalk-2026-11-12.v1'||
       !Array.isArray(correlation.candidatePaths)||!correlation.candidatePaths.includes(run.source_path)||
       anchor?.method!=='arena-id-only'||anchor.parser?.name!=='wows-replay-parser'||
       typeof anchor.parser.version!=='string'||!/^\d+\.\d+\.\d+$/.test(anchor.parser.version)||
       metadata.eventConfigurationId!==result.configurationId||metadata.eventConfigurationVersion!==run.event_configuration_version||
       metadata.eventConfigurationSha256!==run.event_configuration_sha256||schedule?.matches!==true||
       schedule.matchingGameCount!==1||schedule.matchedGameId!==result.gameId||
       metadata.replayIdentity?.realm!==run.realm||metadata.replayIdentity?.accountDbId!==run.account_db_id)fail('replay_log_arena_conflict');
    const arenaBoundRevision=createHash('sha256').update(JSON.stringify([
      'dwbot3-opening-bound-log-arena-v2',result.provenanceRevision,historicalRun,
    ])).digest('hex');
    const bound=Object.freeze({...result,replayRunId:run.replay_run_id,arenaBoundRevision});
    if(!physical)return bound;
    // Use the verified selected candidate and assigned parse run, never a
    // caller-supplied hash or a different log satisfying collection policy.
    const log=inspectRetainedPythonLog({db,artifactsPath,submissionId:result.submissionId,expectedSha256:run.evidence_sha256});
    if(!log||log.evidenceId!==result.evidenceId||log.sha256!==run.evidence_sha256)fail('selected_log_physical_evidence_unavailable');
    const replayReceipt=inspectRequiredReplay({db,artifactsPath,submissionId:result.submissionId});
    if(!replayReceipt||replayReceipt.artifactId!==run.replay_artifact_id||replayReceipt.sha256!==run.sha256)fail('assigned_replay_physical_evidence_unavailable');
    const physicalEvidence=Object.freeze([log,replayReceipt]);
    const physicalArenaBoundRevision=createHash('sha256').update(JSON.stringify([
      'dwbot3-physical-log-arena-v1',arenaBoundRevision,physicalEvidence,
    ])).digest('hex');
    return Object.freeze({...bound,physicalEvidence,physicalArenaBoundRevision});
  }
  function inspectArenaBound(input={}) { return readArenaBound(input); }
  function inspectPhysicalArenaBound(input={}) { return readArenaBound(input,true); }
  function verifyPhysicalArenaBound(input={}) {
    if(typeof input.expectedPhysicalArenaBoundRevision!=='string'||!HASH.test(input.expectedPhysicalArenaBoundRevision))fail('physical_arena_bound_revision_required');
    const result=inspectPhysicalArenaBound(input);
    if(result.physicalArenaBoundRevision!==input.expectedPhysicalArenaBoundRevision)fail('stale_physical_arena_bound_revision');
    return result;
  }
  function verifyArenaBound(input={}) {
    if(typeof input.expectedArenaBoundRevision!=='string'||!HASH.test(input.expectedArenaBoundRevision))fail('arena_bound_revision_required');
    const result=inspectArenaBound(input);
    if(result.arenaBoundRevision!==input.expectedArenaBoundRevision)fail('stale_arena_bound_revision');
    return result;
  }
  return Object.freeze({inspect,verify,inspectArenaBound,verifyArenaBound,inspectPhysicalArenaBound,verifyPhysicalArenaBound});
}
