import { createHash } from 'node:crypto';
import { readGameOpeningSnapshot } from './game-opening-snapshot.js';

const fail = code => { throw Object.assign(new Error(code), { code, status: 409 }); };
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const HASH = /^[a-f0-9]{64}$/;
const usable = new Set(['populated', 'human_reviewed']);

// Internal identity gate only. This does not approve metrics, satisfy the
// evidence policy, or publish official results. The caller owns the transaction.
export function createAcceptedFixtureResultReader({ db, resolveBinding }) {
  const assignment = db.prepare(`SELECT s.event_id,s.participant_id,s.submission_id,s.event_metadata_json,
    a.game_id,a.assignment_method,a.assigned_by,a.assigned_at,a.evidence_reference,
    g.event_configuration_id,g.status AS game_status,c.configuration_json,
    p.policy_version,p.statuses_json
    FROM submissions s JOIN submission_game_assignments a USING(submission_id)
    JOIN event_games g ON g.game_id=a.game_id AND g.event_id=s.event_id
    JOIN event_configuration_versions c ON c.event_configuration_id=g.event_configuration_id AND c.event_id=g.event_id
    LEFT JOIN event_game_evidence_policies p ON p.game_id=g.game_id
    WHERE s.event_id=? AND a.game_id=? AND s.submission_id=? AND s.status='completed'
    AND g.status IN ('open','closed')`);
  const records = db.prepare(`SELECT record_id,record_schema_version,status,selected_at,reconciliation_method,
    reconciliation_version,required_fields_json FROM reconciled_records WHERE submission_id=?
    ORDER BY selected_at DESC,record_id DESC LIMIT 2`);
  const fields = db.prepare(`SELECT field_name,selected_value_json,review_state,selected_candidate_id,
    selected_replay_candidate_id,selected_python_log_candidate_id,selected_correction_id
    FROM reconciled_fields WHERE record_id=? ORDER BY field_name`);

  function inspect({ eventId, gameId, fixtureKey, expectedRevision, submissionId, recordId } = {}) {
    if (!db.isTransaction) fail('transaction_required');
    if (![eventId,gameId,submissionId,recordId].every(v => typeof v === 'string' && ID.test(v)) ||
        typeof fixtureKey !== 'string' || !HASH.test(fixtureKey) ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) fail('invalid_result_identity');
    const a = assignment.get(eventId,gameId,submissionId);
    if (!a) fail('accepted_submission_scope_mismatch');
    let metadata;
    try { metadata=JSON.parse(a.event_metadata_json || '{}'); }
    catch { fail('invalid_submission_metadata'); }
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) fail('invalid_submission_metadata');
    // Legacy replay packages can record a null occurrence before a verified
    // assignment. A supplied non-null game must agree with that assignment.
    if (metadata.occurrence_game_id != null && metadata.occurrence_game_id !== gameId) fail('accepted_submission_scope_mismatch');
    const [record,next] = records.all(submissionId);
    if (!record) fail('accepted_record_missing');
    if (next && next.selected_at === record.selected_at) fail('ambiguous_result_revision');
    if (record.record_id !== recordId) fail('stale_result_record');
    if (!['complete','corrected'].includes(record.status)) fail('accepted_record_unavailable');
    if (typeof record.selected_at !== 'string' || !Number.isFinite(Date.parse(record.selected_at)) ||
        new Date(record.selected_at).toISOString() !== record.selected_at) fail('invalid_result_revision');
    const selected=fields.all(recordId);
    let required;
    try { required=JSON.parse(record.required_fields_json); }
    catch { fail('invalid_required_result_fields'); }
    if (!Array.isArray(required) || required.length===0 || new Set(required).size!==required.length ||
        required.some(name=>typeof name!=='string'||!name)) fail('invalid_required_result_fields');
    for (const name of required) {
      const field=selected.find(f=>f.field_name===name);
      if (!field || !usable.has(field.review_state) || field.selected_value_json===null) fail('required_result_field_unavailable');
      try { if (JSON.parse(field.selected_value_json)===null) fail('required_result_field_unavailable'); }
      catch { fail('required_result_field_unavailable'); }
    }
    const binding=resolveBinding({eventId,gameId,fixtureKey,expectedRevision,participantId:a.participant_id});
    if (binding.configurationId!==a.event_configuration_id) fail('accepted_submission_scope_mismatch');
    // Current policy observation, not a historical policy snapshot. The hash
    // covers the exact selected values and lineage, without returning raw fields.
    const resultRevision=createHash('sha256').update(JSON.stringify([
      'dwbot3-accepted-fixture-result-v1', binding,
      a.submission_id,a.assignment_method,a.assigned_by,a.assigned_at,a.evidence_reference,
      a.game_status,a.configuration_json,a.policy_version,a.statuses_json,
      record, selected,
    ])).digest('hex');
    return Object.freeze({...binding,submissionId,recordId,selectedAt:record.selected_at,
      observedEvidencePolicyVersion:a.policy_version??null,resultRevision});
  }

  function verify(input = {}) {
    if (typeof input.expectedResultRevision !== 'string' || !HASH.test(input.expectedResultRevision)) fail('result_revision_required');
    const result=inspect(input);
    if (result.resultRevision!==input.expectedResultRevision) fail('stale_result_revision');
    return result;
  }
  // This stricter gate is for future automated result promotion. Preserve
  // the legacy identity reader for manual review, but never infer old openings.
  function inspectOpeningBound(input = {}) {
    const result=inspect(input);
    const {eventId,gameId,fixtureKey,participantId}=result;
    const opening=readGameOpeningSnapshot({db,eventId,gameId});
    if (!opening) fail('opening_snapshot_missing');
    const {snapshot,snapshotSha256}=opening;
    const scope=db.prepare(`SELECT b.configuration_id,b.selection_revision,b.identity_json,
      c.configuration_sha256,p.policy_version,p.statuses_json
      FROM fixture_game_bindings b JOIN event_configuration_versions c
      ON c.event_configuration_id=b.configuration_id AND c.event_id=b.event_id
      LEFT JOIN event_game_evidence_policies p ON p.game_id=b.game_id
      WHERE b.event_id=? AND b.game_id=? AND b.fixture_key=?`).get(eventId,gameId,fixtureKey);
    if (!scope || snapshot.configurationId!==result.configurationId ||
        scope.configuration_id!==result.configurationId ||
        snapshot.configurationSha256!==scope.configuration_sha256 ||
        !Number.isSafeInteger(snapshot.fixtureRevision) || snapshot.fixtureRevision<scope.selection_revision ||
        snapshot.fixtureRevision>result.currentRevision || !Array.isArray(snapshot.fixtureKeys) ||
        snapshot.fixtureKeys.filter(key=>key===fixtureKey).length!==1) fail('opening_fixture_conflict');
    if (!Array.isArray(snapshot.roster)) fail('opening_roster_conflict');
    const members=snapshot.roster.filter(member=>member?.participantId===participantId);
    if (members.length!==1 || !['participant','captain'].includes(members[0].eventRole)) fail('opening_roster_conflict');
    const [mode,a,b]=JSON.parse(scope.identity_json);
    const entrant=mode==='team'?members[0].teamId:members[0].participantId;
    if (entrant==null || (entrant!==a && entrant!==b) || (entrant===a?'a':'b')!==result.side) fail('opening_roster_conflict');
    // A changed override is not silently applied to an earlier game. A later
    // audited policy/correction workflow must reconcile such conflicts.
    let currentPolicy=null;
    if (scope.policy_version!==null) {
      try { currentPolicy={version:scope.policy_version,items:JSON.parse(scope.statuses_json)}; }
      catch { fail('opening_policy_conflict'); }
    }
    if (JSON.stringify(snapshot.occurrencePolicy)!==JSON.stringify(currentPolicy)) fail('opening_policy_conflict');
    const openingBoundRevision=createHash('sha256').update(JSON.stringify([
      'dwbot3-opening-bound-result-v1',result.resultRevision,snapshotSha256,
    ])).digest('hex');
    return Object.freeze({...result,openingFixtureRevision:snapshot.fixtureRevision,
      openingSnapshotSha256:snapshotSha256,openingBoundRevision});
  }
  function verifyOpeningBound(input = {}) {
    if (typeof input.expectedOpeningBoundRevision!=='string'||!HASH.test(input.expectedOpeningBoundRevision)) fail('opening_bound_revision_required');
    const result=inspectOpeningBound(input);
    if (result.openingBoundRevision!==input.expectedOpeningBoundRevision) fail('stale_opening_bound_revision');
    return result;
  }
  return Object.freeze({inspect,verify,inspectOpeningBound,verifyOpeningBound});
}
