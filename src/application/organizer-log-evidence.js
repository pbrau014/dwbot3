import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { FIELD_NAMES } from '../domain/field-candidate-parser.js';
import { readGameOpeningSnapshot } from '../persistence/game-opening-snapshot.js';
import { readFrozenAdmissionPolicy } from '../persistence/frozen-admission-policy.js';
import { pendingMeasurementPolicy } from '../persistence/measurement-policy.js';
import { evaluateReplayEventGameMatch } from '../replay/replay-event-match.js';
import { inspectRequiredReplay } from '../persistence/physical-evidence-integrity.js';

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function normalizedBattleMode(value) {
  return typeof value === 'string' ? value.replace(/[ _-]/g, '').toLowerCase() : '';
}

export function matchOrganizerReplayOccurrence({ db, eventId, gameId, configurationId, identity }) {
  const openGames = db.prepare("SELECT game_id,status FROM event_games WHERE event_id=? AND status IN ('open','closed')")
    .all(eventId);
  const scheduledGames = openGames.flatMap(game => {
    const opening = readGameOpeningSnapshot({ db,eventId,gameId:game.game_id });
    if (!opening) return [];
    const snapshot = opening.snapshot;
    return [{ ...game, event_configuration_id: snapshot.configurationId, starts_at: snapshot.startsAt,
      ends_at: snapshot.endsAt, map_name: snapshot.mapName, battle_mode: normalizedBattleMode(snapshot.battleMode) }];
  });
  return evaluateReplayEventGameMatch({ scheduledGames, eventConfigurationId: configurationId,
    battleStartUtc: identity.battleStartUtc, mapName: identity.mapName,
    battleMode: normalizedBattleMode(identity.battleMode), selectedGameId: gameId });
}

// Match independently submitted numeric claims to the replay and immutable opening.
function readerValue(db, {eventId, participantId, gameId, metric, arenaUniqueId, openingSha256, configurationSha256}) {
  const rows = db.prepare(`SELECT DISTINCT c.value_json FROM participant_manual_metric_claims c
    JOIN submissions s ON s.submission_id=c.submission_id AND s.event_id=c.event_id AND s.participant_id=c.participant_id
    LEFT JOIN participant_manual_metric_claim_reviews r ON r.claim_id=c.claim_id
    WHERE c.event_id=? AND c.participant_id=? AND c.metric_code=?
      AND s.status IN ('review_required','completed')
      AND (r.review_state IS NULL OR r.review_state IN ('pending_review','accepted_for_score'))
      AND json_extract(s.event_metadata_json,'$.source_types[0]')='participant_log_score'
      AND json_extract(s.event_metadata_json,'$.occurrence_game_id')=?
      AND json_extract(s.event_metadata_json,'$.reader_arena_id')=?
      AND json_extract(s.event_metadata_json,'$.reader_opening.snapshot_sha256')=?
      AND json_extract(s.event_metadata_json,'$.reader_opening.configuration_sha256')=?
    LIMIT 2`).all(eventId,participantId,metric,gameId,arenaUniqueId,openingSha256,configurationSha256);
  const values=new Set(rows.map(row=>JSON.parse(row.value_json)));
  const report=db.prepare(`SELECT measurements_json FROM reader_match_reports WHERE event_id=?
    AND participant_id=? AND game_id=? AND arena_id=? AND opening_sha256=?`)
    .get(eventId,participantId,gameId,arenaUniqueId,openingSha256);
  if (report) {
    const sample=JSON.parse(report.measurements_json).find(item=>item.id===metric);
    if (sample?.source==='local_measurement') values.add(sample.value);
    else if (sample?.source==='participant_correction') values.add(sample.original);
  }
  if (values.size > 1) fail('organizer_log_claim_conflict');
  return values.size ? values.values().next().value : null;
}

async function prepareOrganizerLogImport({
  opened, parser, authorizeLocalAdministrator, actor, eventId, participantId, gameId,
  submissionId, realm, measurement, logFile,
}) {
  if (actor?.role !== 'administrator' || await authorizeLocalAdministrator(actor) !== true) {
    fail('organizer_log_import_not_authorized');
  }
  const { db, artifactsPath, repositories } = opened;
  const opening = readGameOpeningSnapshot({ db, eventId, gameId });
  const game = db.prepare('SELECT status FROM event_games WHERE event_id=? AND game_id=?').get(eventId, gameId);
  if (!opening || !['open', 'closed'].includes(game?.status) ||
      !opening.snapshot.roster.some(member => member.participantId === participantId)) {
    fail('organizer_log_opening_mismatch');
  }
  const policy = readFrozenAdmissionPolicy({ db, eventId, gameId });
  if (!policy || !['required', 'optional'].includes(policy.items.find(item => item.id === 'python_log')?.status)) {
    fail('organizer_log_policy_unavailable');
  }
  const metric = opening.snapshot.primaryMetric;
  if (!['damage', 'kills'].includes(metric)) fail('organizer_log_metric_unsupported');
  const owner = db.prepare('SELECT 1 FROM submissions WHERE submission_id=? AND event_id=? AND participant_id=?')
    .get(submissionId, eventId, participantId);
  if (!owner) fail('organizer_log_replay_scope_mismatch');
  const retained = inspectRequiredReplay({ db, artifactsPath, submissionId });
  if (!retained) fail('organizer_log_replay_unavailable');
  const replayPath = path.join(artifactsPath, 'replays', retained.artifactId.slice(0, 2), retained.artifactId + '.wowsreplay');
  const account = repositories.participantGameAccounts.getActive({ participantId, realm });
  if (!account) fail('organizer_log_account_unverified');
  const identity = await parser.getOrganizerReplayOccurrence({ replayPath });
  if (!matchOrganizerReplayOccurrence({ db, eventId, gameId, configurationId: opening.snapshot.configurationId, identity }).matches) {
    fail('organizer_log_occurrence_mismatch');
  }
  if (identity.realm !== realm || identity.accountDbId !== account.account_db_id) fail('organizer_log_account_mismatch');
  const reader = readerValue(db,{eventId,participantId,gameId,metric,arenaUniqueId:identity.arenaUniqueId,
    openingSha256:opening.snapshotSha256,configurationSha256:opening.snapshot.configurationSha256});
  if (measurement === null) {
    if (reader === null) fail('organizer_log_reader_measurement_missing');
    measurement = {arenaId:identity.arenaUniqueId,metric,value:reader};
  }
  if (logFile !== undefined || !measurement || Object.keys(measurement).sort().join(',') !== 'arenaId,metric,value' ||
      measurement.metric !== metric || typeof measurement.arenaId !== 'string' || !/^[0-9]{1,40}$/.test(measurement.arenaId) ||
      !Number.isSafeInteger(measurement.value) || measurement.value < 0) fail('organizer_log_measurement_invalid');
  if (measurement.arenaId !== identity.arenaUniqueId) fail('organizer_log_arena_unmatched');
  const value = measurement.value;
  if (reader !== null && value !== reader) fail('organizer_log_claim_conflict');
  const currentReplay = inspectRequiredReplay({ db, artifactsPath, submissionId });
  const currentOpening = readGameOpeningSnapshot({ db, eventId, gameId });
  const currentAccount = repositories.participantGameAccounts.getActive({ participantId, realm });
  if (currentReplay?.artifactId !== retained.artifactId || currentReplay.sha256 !== retained.sha256 ||
      currentOpening?.snapshotSha256 !== opening.snapshotSha256 ||
      currentAccount?.game_account_link_id !== account.game_account_link_id) fail('organizer_log_evidence_changed');
  const evidence = Object.freeze({ eventId, participantId, gameId, submissionId, realm, replaySha256: retained.sha256,
    openingSha256: opening.snapshotSha256, configurationSha256: opening.snapshot.configurationSha256,
    accountLinkId: account.game_account_link_id, arenaUniqueId: identity.arenaUniqueId,
    replayMap: identity.mapName, replayMode: identity.battleMode, battleStartUtc: identity.battleStartUtc,
    metric, value, matchedReader:reader !== null, format: 'battle-measurement-v1' });
  return { evidence };
}

export async function prepareOrganizerLogEvidence(input) {
  return (await prepareOrganizerLogImport(input)).evidence;
}

export async function importOrganizerLogEvidence(input) {
  const { evidence } = await prepareOrganizerLogImport(input);
  const { opened, actor } = input;
  const { db, repositories, artifactsPath } = opened;
  const digest = createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
  return opened.writeQueue.run(async () => {
    let transactionStarted = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      transactionStarted = true;
      const { eventId, gameId, participantId, realm, submissionId } = evidence;
      const opening = readGameOpeningSnapshot({ db, eventId, gameId });
      const policy = readFrozenAdmissionPolicy({ db, eventId, gameId });
      const replay = inspectRequiredReplay({ db, artifactsPath, submissionId });
      const account = repositories.participantGameAccounts.getActive({ participantId, realm });
      const owner = db.prepare(`SELECT s.status FROM submissions s JOIN events e USING(event_id)
        WHERE s.submission_id=? AND s.event_id=? AND s.participant_id=? AND e.status IN ('active','paused')`)
        .get(submissionId, eventId, participantId);
      if (!owner || opening?.snapshotSha256 !== evidence.openingSha256 || policy?.openingSnapshotSha256 !== evidence.openingSha256 ||
          replay?.sha256 !== evidence.replaySha256 || account?.game_account_link_id !== evidence.accountLinkId ||
          !matchOrganizerReplayOccurrence({ db, eventId, gameId, configurationId: opening.snapshot.configurationId,
            identity: { mapName: evidence.replayMap, battleMode: evidence.replayMode, battleStartUtc: evidence.battleStartUtc } }).matches) {
        fail('organizer_log_evidence_changed');
      }
      verifyReaderValue(db,evidence);
      const action = 'organizer.log_evidence.imported';
      const prior = db.prepare(`SELECT audit_event_id FROM admin_audit_events
        WHERE action=? AND target_id=? AND json_extract(redacted_after_json,'$.evidenceSha256')=?`).get(action, submissionId, digest);
      if (!prior && owner.status !== 'review_required') fail('organizer_log_review_conflict');
      const auditEventId = prior?.audit_event_id ?? repositories.adminAudit.insertInTransaction({
        actor, action, targetType: 'submission', targetId: submissionId, occurredAt: new Date().toISOString(),
        after: { evidenceSha256: digest, evidence },
      }).auditEventId;
      db.exec('COMMIT');
      transactionStarted = false;
      return Object.freeze({ status: 'imported_for_review', auditEventId, evidenceSha256: digest, duplicate: !!prior,
        gameId, metric: evidence.metric, value: evidence.value, battleStartUtc: evidence.battleStartUtc,
        mapName: evidence.replayMap, battleMode: evidence.replayMode, matchedReader:evidence.matchedReader, originalRetained: false });
    } catch (error) {
      if (transactionStarted) db.exec('ROLLBACK');
      throw error;
    }
  });
}

const IMPORT_ACTION = 'organizer.log_evidence.imported';
const REVIEW_ACTION = 'organizer.log_evidence.approved';
const REFERENCE_PREFIX = 'organizer-log:';
const ID = /^[A-Za-z0-9_-]{1,80}$/;

function readImportReceipt(db, receiptId, submissionId) {
  const row = db.prepare('SELECT redacted_after_json FROM admin_audit_events WHERE audit_event_id=? AND action=? AND target_id=?')
    .get(receiptId, IMPORT_ACTION, submissionId);
  const receipt = row && JSON.parse(row.redacted_after_json);
  const evidence = receipt?.evidence;
  if (evidence?.format !== 'battle-measurement-v1' || evidence.submissionId !== submissionId ||
      createHash('sha256').update(JSON.stringify(evidence)).digest('hex') !== receipt.evidenceSha256 ||
      !['damage', 'kills'].includes(evidence.metric) || !Number.isSafeInteger(evidence.value) || evidence.value < 0) {
    fail('organizer_log_receipt_invalid');
  }
  return receipt;
}

function verifyReaderValue(db,evidence) {
  const value = readerValue(db,evidence);
  if ((evidence.matchedReader || value !== null) && value !== evidence.value) fail('organizer_log_claim_conflict');
}

function verifyReceiptScope({ db, artifactsPath, evidence }) {
  verifyReaderValue(db,evidence);
  const { eventId, gameId, participantId, submissionId, realm } = evidence;
  const opening = readGameOpeningSnapshot({ db, eventId, gameId });
  const policy = readFrozenAdmissionPolicy({ db, eventId, gameId });
  const replay = inspectRequiredReplay({ db, artifactsPath, submissionId });
  const account = db.prepare(`SELECT a.game_account_link_id FROM participant_game_accounts a
    JOIN participants p ON p.participant_id=a.participant_id AND p.deletion_state='active'
    WHERE a.participant_id=? AND a.realm=? AND a.revoked_at IS NULL`).get(participantId, realm);
  if (opening?.snapshotSha256 !== evidence.openingSha256 || policy?.openingSnapshotSha256 !== evidence.openingSha256 ||
      policy.configurationSha256 !== evidence.configurationSha256 || opening.snapshot.primaryMetric !== evidence.metric ||
      !opening.snapshot.roster.some(member => member.participantId === participantId) ||
      replay?.sha256 !== evidence.replaySha256 || account?.game_account_link_id !== evidence.accountLinkId ||
      !matchOrganizerReplayOccurrence({ db, eventId, gameId, configurationId: opening.snapshot.configurationId,
        identity: { mapName: evidence.replayMap, battleMode: evidence.replayMode, battleStartUtc: evidence.battleStartUtc } }).matches) {
    fail('organizer_log_evidence_changed');
  }
  const logStatus = policy.items.find(item => item.id === 'python_log')?.status;
  if (!['optional','required'].includes(logStatus)) fail('organizer_log_policy_unavailable');
  if (logStatus==='required' && pendingMeasurementPolicy(db,eventId,gameId)) fail('measurement_policy_approval_required');
}

/** Explicit owner approval creates the scoped, reviewed score input in one transaction. */
export async function approveOrganizerLogEvidence({ opened, authorizeLocalAdministrator, actor, submissionId, receiptId, reason }) {
  if (actor?.role !== 'administrator' || await authorizeLocalAdministrator(actor) !== true) fail('organizer_log_import_not_authorized');
  if (![submissionId, receiptId].every(id => typeof id === 'string' && ID.test(id)) ||
      typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500) fail('organizer_log_review_invalid');
  const { db, artifactsPath, repositories } = opened;
  return opened.writeQueue.run(() => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const receipt = readImportReceipt(db, receiptId, submissionId);
      const evidence = receipt.evidence;
      const { eventId, participantId, gameId, metric, value } = evidence;
      verifyReceiptScope({ db, artifactsPath, evidence });
      const submission = db.prepare(`SELECT s.status FROM submissions s JOIN events e USING(event_id)
        WHERE s.submission_id=? AND s.event_id=? AND s.participant_id=? AND e.status IN ('active','paused')`)
        .get(submissionId, eventId, participantId);
      const prior = db.prepare(`SELECT a.game_id, a.evidence_reference FROM submission_game_assignments a
        JOIN submissions s USING(submission_id) WHERE (a.game_id=? AND s.participant_id=?) OR a.submission_id=?`)
        .all(gameId, participantId, submissionId);
      const reference = REFERENCE_PREFIX + receiptId;
      const reviewed = db.prepare(`SELECT redacted_after_json FROM admin_audit_events WHERE action=? AND target_id=? AND json_extract(redacted_after_json,'$.receiptId')=?`)
        .get(REVIEW_ACTION, submissionId, receiptId);
      if (submission?.status === 'completed' && prior.length === 1 && prior[0].game_id === gameId &&
          prior[0].evidence_reference === reference && reviewed) {
        db.exec('COMMIT');
        return Object.freeze({ status: 'approved_for_round_scoring', ...JSON.parse(reviewed.redacted_after_json), duplicate: true });
      }
      if (submission?.status !== 'review_required' || prior.length || reviewed ||
          db.prepare('SELECT 1 FROM reconciled_records WHERE submission_id=? LIMIT 1').get(submissionId)) {
        fail('organizer_log_review_conflict');
      }
      const conflictingClaim = db.prepare(`SELECT 1 FROM participant_manual_metric_claims c
        LEFT JOIN participant_manual_metric_claim_reviews r ON r.claim_id=c.claim_id
        WHERE c.submission_id=? AND c.event_id=? AND c.participant_id=? AND c.metric_code=?
        AND (r.review_state IS NULL OR r.review_state IN ('accepted_for_score','pending_review'))
        AND c.value_json<>? LIMIT 1`).get(submissionId, eventId, participantId, metric, JSON.stringify(value));
      if (conflictingClaim) fail('organizer_log_claim_conflict');
      const selectedAt = new Date().toISOString();
      const recordId = randomUUID();
      repositories.reconciliations.createRecord({
        insideTransaction: true, requiredFields: [metric],
        record: { recordId, submissionId, recordSchemaVersion: 'v1', status: 'complete', selectedAt,
          reconciliationMethod: 'organizer-log-receipt', reconciliationVersion: '1' },
        fields: FIELD_NAMES.map(fieldName => ({ fieldName, selectedCandidateId: null,
          selectedValue: fieldName === metric ? value : null, reviewState: fieldName === metric ? 'human_reviewed' : 'absent' })),
      });
      repositories.submissions.updateStatus({ submissionId, expectedStatus: 'review_required', nextStatus: 'completed' });
      db.prepare(`INSERT INTO submission_game_assignments
        (submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference)
        VALUES (?,?,'administrator_assignment',?,?,?)`).run(submissionId, gameId, actor.identity, selectedAt, reference);
      const result = { receiptId, evidenceSha256: receipt.evidenceSha256, submissionId, gameId, recordId, metric, value };
      repositories.adminAudit.insertInTransaction({ actor, action: REVIEW_ACTION, targetType: 'submission', targetId: submissionId,
        occurredAt: selectedAt, after: { ...result, reason: reason.trim() } });
      db.exec('COMMIT');
      return Object.freeze({ status: 'approved_for_round_scoring', ...result, duplicate: false });
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
}

function matchesApprovedMeasurement(db, recordId, field, approvedValue) {
  if (field?.review_state !== 'human_reviewed') return false;
  let valueJson = JSON.stringify(approvedValue);
  if (field.selected_correction_id == null) return field.selected_value_json === valueJson;

  const corrections = db.prepare(`SELECT correction_id, prior_value_json, corrected_value_json
    FROM human_corrections WHERE record_id=? AND field_name=? ORDER BY rowid`)
    .all(recordId, field.field_name);
  for (const correction of corrections) {
    if (correction.prior_value_json !== valueJson) return false;
    valueJson = correction.corrected_value_json;
  }
  return corrections.at(-1)?.correction_id === field.selected_correction_id &&
    field.selected_value_json === valueJson;
}

export function inspectOrganizerLogAssignment({ db, artifactsPath, eventId, assignment }) {
  if (!assignment.evidence_reference?.startsWith(REFERENCE_PREFIX)) return null;
  const receiptId = assignment.evidence_reference.slice(REFERENCE_PREFIX.length);
  const receipt = readImportReceipt(db, receiptId, assignment.submission_id);
  const e = receipt.evidence;
  if (e.eventId !== eventId || e.gameId !== assignment.game_id || e.participantId !== assignment.participant_id) {
    fail('organizer_log_evidence_changed');
  }
  const review = db.prepare(`SELECT 1 AS found FROM admin_audit_events WHERE action=? AND target_id=?
    AND json_extract(redacted_after_json,'$.receiptId')=? AND json_extract(redacted_after_json,'$.recordId')=?
    AND json_extract(redacted_after_json,'$.evidenceSha256')=?`)
    .get(REVIEW_ACTION, e.submissionId, receiptId, assignment.record_id, receipt.evidenceSha256);
  const field = assignment.fields.find(item => item.field_name === e.metric);
  if (!review || !matchesApprovedMeasurement(db, assignment.record_id, field, e.value) ||
      assignment.scoreMetricClaims?.some(claim => claim.metricCode === e.metric && claim.value !== e.value)) {
    fail('organizer_log_evidence_changed');
  }
  verifyReceiptScope({ db, artifactsPath, evidence: e });
  return Object.freeze({ receiptId, arenaId:e.arenaUniqueId, metric: e.metric, sha256: receipt.evidenceSha256, verifiedMeasurement: true });
}
