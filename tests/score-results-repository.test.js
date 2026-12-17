import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { FIELD_NAMES } from '../src/domain/field-candidate-parser.js';
import { captureGameOpeningSnapshot } from '../src/persistence/game-opening-snapshot.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-score-results-'));
  const opened = openDatabase({ dataDir: parent });
  const now = '2026-11-08T12:00:00.000Z';
  opened.db.prepare(
    "INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, deletion_state) VALUES ('p1', 'discord-1', 'Synthetic Pilot', ?, ?, 'active')",
  ).run(now, now);
  opened.db.prepare(
    "INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('rules1', 'synthetic-v1', 'synthetic-rule', ?, 'active')",
  ).run('a'.repeat(64));
  opened.db.prepare(
    "INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', 'active', 'synthetic-v1', 'rules1', ?, ?)",
  ).run(now, now);
  opened.db.prepare(
    "INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)",
  ).run(now);
  opened.db.prepare(
    "INSERT INTO submissions (submission_id, event_id, participant_id, idempotency_key, status, received_at, event_metadata_json) VALUES ('s1', 'e1', 'p1', 'synthetic-1', 'received', ?, '{}')",
  ).run(now);
  const fields = FIELD_NAMES.map((fieldName) => ({
    fieldName, selectedValue: fieldName === 'result' ? 'Victory' : null,
    selectedCandidateId: null, reviewState: fieldName === 'result' ? 'populated' : 'absent',
  }));
  opened.repositories.reconciliations.createRecord({
    record: {
      recordId: 'record1', submissionId: 's1', recordSchemaVersion: 'ten-fields-v1',
      status: 'review_required', selectedAt: now, reconciliationMethod: 'synthetic-explicit', reconciliationVersion: '1',
    }, fields,
  });
  try { await fn(opened); } finally { opened.close(); await fs.rm(parent, { recursive: true, force: true }); }
}

test('score result repository stores a versioned calculation and reuses an identical retry', async () => {
  await withDataDir(async (opened) => {
    const repository = opened.repositories.scoreResults;
    assert.equal(typeof repository?.saveCalculatedResult, 'function');
    const calculation = {
      scoreResultId: 'score1', eventId: 'e1', submissionId: 's1', recordId: 'record1',
      ruleSetId: 'rules1', calculationVersion: 'synthetic-calculation-v1', inputsSha256: 'b'.repeat(64),
      structuredResult: { total: 12.5, unit: 'synthetic-points' }, scoreTotalMicrounits: 12_500_000,
      calculatedAt: '2026-11-08T12:01:00.000Z',
    };
    const first = repository.saveCalculatedResult(calculation);
    const retry = repository.saveCalculatedResult({ ...calculation, scoreResultId: 'score-retry' });
    assert.equal(first.reused, false);
    assert.equal(retry.reused, true);
    assert.equal(retry.scoreResultId, 'score1');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM score_results').get().count, 1);
    assert.equal(opened.db.prepare('SELECT rule_set_id, score_total_microunits FROM score_results').get().score_total_microunits, 12_500_000);
  });
});

test('score result repository rejects inactive or mismatched scoring authority before insertion', async () => {
  await withDataDir(async (opened) => {
    const repository = opened.repositories.scoreResults;
    const calculation = {
      scoreResultId: 'score2', eventId: 'e1', submissionId: 's1', recordId: 'record1',
      ruleSetId: 'rules1', calculationVersion: 'synthetic-calculation-v1', inputsSha256: 'b'.repeat(64),
      structuredResult: { total: 12.5 }, scoreTotalMicrounits: 12_500_000,
      calculatedAt: '2026-11-08T12:01:00.000Z',
    };
    opened.db.prepare("UPDATE scoring_rule_sets SET status = 'draft' WHERE rule_set_id = 'rules1'").run();
    assert.throws(() => repository.saveCalculatedResult(calculation), /active scoring rule set/i);
    opened.db.prepare("UPDATE scoring_rule_sets SET status = 'active' WHERE rule_set_id = 'rules1'").run();
    assert.throws(() => repository.saveCalculatedResult({ ...calculation, inputsSha256: 'bad' }), /SHA-256/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM score_results').get().count, 0);
  });
});

test('rejects cross-event score submission references without inserting a result', async () => {
 await withDataDir(async opened => {
  const time = '2026-11-08T12:00:00.000Z';
  opened.db.prepare("INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e2', 'SYN2', 'Other Event', 'pilot', 'UTC', 'active', 'synthetic-v1', 'rules1', ?, ?)").run(time, time);
  assert.throws(() => opened.repositories.scoreResults.saveCalculatedResult({ scoreResultId: 'cross', eventId: 'e2', submissionId: 's1', recordId: 'record1', ruleSetId: 'rules1', calculationVersion: 'synthetic-v1', inputsSha256: 'c'.repeat(64), structuredResult: { total: 1 }, scoreTotalMicrounits: 1000000, calculatedAt: time }), /submission must belong/);
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM score_results').get().n, 0);
 });
});
test('round score persistence retains selected field source lineage in structured result evidence',async()=>{
 await withDataDir(async opened=>{
  const {SCORING_SOURCE_SHA256}=await import('../src/scoring/workbook-scorer.js');
  const now='2026-11-08T12:00:00.000Z';
  opened.db.prepare('UPDATE scoring_rule_sets SET source_sha256=? WHERE rule_set_id=?').run(SCORING_SOURCE_SHA256,'rules1');
  const artifacts={participantViewManifest:{enabled:true,pageIds:['standings'],publicFieldIds:['player_display_name','overall_standing']},rulePackage:{evidenceCollectionPolicy:{scope:'tournament_wide',items:['personal_score','team_score','detailed_report','credits_xp','replay','python_log'].map(id=>({id,status:'optional'}))}}};
  const artifactHash=await import('node:crypto').then(({createHash})=>createHash('sha256').update(JSON.stringify(artifacts)).digest('hex'));
  opened.db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('draft','v1','{}','complete_for_host_review',1,'owner','owner',?,?,?)").run(now,now,now);
  opened.db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('review','draft',1,'v1','v1',?,'approved_for_prerequisites','owner',?)").run(artifactHash,now);
  opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('confirmation','draft',1,'v1','v1',?,'review',?,'owner',?)").run(artifactHash,'c'.repeat(64),now);
  const configuration=opened.repositories.eventConfigurations.activate({eventId:'e1',confirmationId:'confirmation',artifacts,actor:{identity:'owner',role:'administrator'},reason:'Synthetic round score lineage test',activatedAt:now});
  const activeRuleSetId=opened.repositories.events.getEventDetails({eventId:'e1'}).event.scoringRuleSetId;
  assert.ok(activeRuleSetId);
  const db=opened.db, repository=opened.repositories.scoreResults;
  db.exec('BEGIN IMMEDIATE');
  try {
   db.prepare("INSERT INTO event_games(game_id,event_id,event_configuration_id,round_number,game_number,score_kind,primary_metric,starts_at,ends_at,map_name,battle_mode,status,created_at) VALUES('g1','e1',?,1,1,'damage','damage','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z','Synthetic Map','Random','planned','2026-11-08T09:00:00.000Z')").run(configuration.event_configuration_id);
   captureGameOpeningSnapshot({db,eventId:'e1',gameId:'g1',openedAt:'2026-11-08T10:00:00.000Z'});
   db.exec("UPDATE event_games SET status='open' WHERE game_id='g1'; UPDATE event_games SET status='closed',closed_at='2026-11-08T11:00:00.000Z' WHERE game_id='g1'; UPDATE submissions SET status='completed' WHERE submission_id='s1'; UPDATE reconciled_records SET status='complete' WHERE record_id='record1';");
   db.prepare("INSERT INTO submission_game_assignments(submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES('s1','g1','administrator_assignment','owner',?,'synthetic score lineage')").run(now);
   db.exec('COMMIT');
  } catch(error) {db.exec('ROLLBACK');throw error;}
  const evidence=opened.repositories.eventGames.getRoundEvidenceForReceipt({eventId:'e1',roundNumber:1});
  assert.deepEqual(evidence.openingAuthorityBlockers,[]);
  assert.equal(evidence.assignments.length,1);
  assert.deepEqual(evidence.assignments[0].evidenceBlockers,[]);
  const candidateId='private-log-candidate-123';
  const calculation={version:'synthetic-round-v1',inputsHash:'d'.repeat(64),sourceSha256:SCORING_SOURCE_SHA256,results:[{participantId:'p1',score:12.5}]};
  const inputEvidence={openingSnapshots:evidence.openingSnapshots,scoringPolicySha256:evidence.scoringPolicySha256,players:[{id:'p1',games:[{gameId:'g1',openingSnapshotSha256:evidence.openingSnapshots[0].snapshotSha256,submissionId:'s1',recordId:'record1',selectedAt:now,physicalEvidence:evidence.assignments[0].physicalEvidence,scoringAuthoritySha256:evidence.assignments[0].scoringAuthoritySha256,metric:54_000,scoreFieldEvidence:{damage:{fieldName:'damage',sourceKind:'python_log_candidate',sourceId:candidateId}}}]}]};
  const saved=opened.repositories.scoreResults.saveRoundCalculation({eventId:'e1',roundNumber:1,configurationId:configuration.event_configuration_id,ruleSetId:activeRuleSetId,calculation,inputEvidence,calculatedAt:'2026-11-08T12:01:00.000Z',actor:{identity:'owner',role:'administrator'}});
  assert.equal(saved.results.length,1);
  const persisted=JSON.parse(opened.db.prepare('SELECT structured_result_json FROM score_results WHERE score_result_id=?').get(saved.results[0].scoreResultId).structured_result_json);
  assert.equal(persisted.inputEvidence.players[0].games[0].scoreFieldEvidence.damage.sourceId,candidateId);
  const retry={eventId:'e1',roundNumber:1,configurationId:configuration.event_configuration_id,ruleSetId:activeRuleSetId,
   calculation:{...calculation,inputsHash:'e'.repeat(64)},inputEvidence,calculatedAt:'2026-11-08T12:02:00.000Z',actor:{identity:'owner',role:'administrator'},insideTransaction:true};
  const snapshot=()=>({scores:db.prepare('SELECT * FROM score_results ORDER BY score_result_id').all(),audit:db.prepare('SELECT COUNT(*) n FROM admin_audit_events').get().n});
  const before=snapshot();
  db.exec('BEGIN IMMEDIATE');
  try {
   db.prepare('UPDATE score_results SET score_total_microunits=score_total_microunits+1 WHERE score_result_id=?').run(saved.results[0].scoreResultId);
   const corrupted=snapshot();
   assert.throws(()=>repository.saveRoundCalculation({eventId:'e1',roundNumber:1,configurationId:configuration.event_configuration_id,
    ruleSetId:activeRuleSetId,calculation,inputEvidence,calculatedAt:'2026-11-08T12:02:00.000Z',
    actor:{identity:'owner',role:'administrator'},insideTransaction:true}),/different evidence/);
   assert.deepEqual(snapshot(),corrupted);
  } finally {if(db.isTransaction)db.exec('ROLLBACK');}
  assert.deepEqual(snapshot(),before);
  assert.throws(()=>repository.saveRoundCalculation({...retry,insideTransaction:false,inputEvidence:{...inputEvidence,players:[{id:'p1',games:[{...inputEvidence.players[0].games[0],recordId:'stale_record'}]}]}}),error=>error.code==='round_evidence_receipt_mismatch');
  assert.deepEqual(snapshot(),before);
  assert.throws(()=>repository.saveRoundCalculation(retry),/active transaction/);
  db.exec('BEGIN IMMEDIATE');
  try {
   assert.equal(repository.saveRoundCalculation(retry).results.length,1);
   assert.equal(db.isTransaction,true);
   assert.equal(snapshot().scores.length,before.scores.length+1);
  }finally {if(db.isTransaction)db.exec('ROLLBACK');}
  assert.deepEqual(snapshot(),before);
  assert.equal(db.isTransaction,false);

  // Use the actual scorer and exact persisted evidence for a legacy receipt
  // and the corresponding corrected standard receipt. No silent revision.
  const {scoreDWBOTEvent}=await import('../src/scoring/workbook-scorer.js');
  const settings={pool:100,multiplier:1,tierPower:1};
  const legacyDefault={field:'grand_elapsed_seconds',observedValue:null,effectiveValue:1,reason:'missing_score_input_projected_to_one',evidenceStatePreserved:'missing',policyId:'DWBOT-SCORE-INPUT-ONE-001'};
  const corrected={...inputEvidence,scoringCoefficientProfile:{settings},players:[{id:'p1',games:[{...inputEvidence.players[0].games[0],tier:5,classWeight:1,scoreInputDefaults:[]}]}]};
  const historical={...corrected,players:[{id:'p1',games:[{...corrected.players[0].games[0],scoreInputDefaults:[legacyDefault]}]}]};
  const score=receipt=>scoreDWBOTEvent({kind:'damage',metricCode:'damage',players:receipt.players,settings,gamesPerPlayer:1});
  const request={eventId:'e1',roundNumber:1,configurationId:configuration.event_configuration_id,ruleSetId:activeRuleSetId,calculatedAt:'2026-11-08T12:03:00.000Z',actor:{identity:'owner',role:'administrator'}};
  repository.saveRoundCalculation({...request,calculation:score(historical),inputEvidence:historical});
  const historicalState=snapshot();
  assert.notEqual(score(historical).inputsHash,score(corrected).inputsHash);
  assert.deepEqual(score(historical).results,score(corrected).results);
  assert.throws(()=>repository.saveRoundCalculation({...request,calculation:score(corrected),inputEvidence:corrected}),error=>error.code==='historical_score_receipt_compatibility_required');
  assert.deepEqual(snapshot(),historicalState);
  assert.equal(db.isTransaction,false);
 });
});
