import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import { FIELD_NAMES } from '../domain/field-candidate-parser.js';
import { extractScoreFromLog } from '../participant-viewer/log-score-extract.js';
import { readGameOpeningSnapshot } from '../persistence/game-opening-snapshot.js';
import { readFrozenAdmissionPolicy } from '../persistence/frozen-admission-policy.js';
import { evaluateReplayEventGameMatch } from '../replay/replay-event-match.js';
import { inspectRequiredReplay, inspectRetainedPythonLog } from '../persistence/physical-evidence-integrity.js';
import { writeOrganizerBattleLog } from '../replay/replay-artifact-storage.js';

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

async function prepareOrganizerLogImport({
  opened, parser, authorizeLocalAdministrator, actor, eventId, participantId, gameId,
  submissionId, realm, logFile,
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
  if (!logFile || !/^python(?:_[0-9]+)?\.log$/i.test(logFile.name ?? '') ||
      !Number.isSafeInteger(logFile.size) || logFile.size < 1 || logFile.size > 16 * 1024 * 1024) {
    fail('organizer_log_file_invalid');
  }
  const bytes = Buffer.from(await logFile.arrayBuffer());
  if (bytes.length !== logFile.size) fail('organizer_log_file_invalid');
  const score = await extractScoreFromLog(new File([bytes], logFile.name), metric, identity.arenaUniqueId);
  if (!score) fail('organizer_log_arena_unmatched');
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
    metric, value: score[metric],
    logSha256: createHash('sha256').update(bytes).digest('hex') });
  return { evidence, original: policy.items.find(item => item.id === 'python_log').status === 'required' ? bytes : null };
}

export async function prepareOrganizerLogEvidence(input) {
  return (await prepareOrganizerLogImport(input)).evidence;
}

/** Keep the original locally only when the frozen policy requires it. */
export async function importOrganizerLogEvidence(input) {
  const { evidence, original } = await prepareOrganizerLogImport(input);
  const { opened, actor } = input;
  const { db, repositories, artifactsPath } = opened;
  const digest = createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
  return opened.writeQueue.run(async () => {
    const evidenceId = original ? randomUUID() : null;
    const staged = original ? await writeOrganizerBattleLog(artifactsPath, evidenceId, original) : null;
    let keepStaged = false;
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
      const action = 'organizer.log_evidence.imported';
      const prior = db.prepare(`SELECT audit_event_id FROM admin_audit_events
        WHERE action=? AND target_id=? AND json_extract(redacted_after_json,'$.evidenceSha256')=?`).get(action, submissionId, digest);
      if (!prior && owner.status !== 'review_required') fail('organizer_log_review_conflict');
      const retainedOriginal = original && inspectRetainedPythonLog({
        db, artifactsPath, submissionId, expectedSha256: evidence.logSha256,
      });
      if (original && prior && !retainedOriginal) fail('organizer_log_original_log_unavailable');
      const mustRetain = Boolean(original && !retainedOriginal);
      if (mustRetain) {
        repositories.imageArtifacts.insertParticipantBattleLogEvidence({ insideTransaction: true, evidence: {
          evidenceId, submissionId, providerRequestId: null, storageKey: staged.storageKey,
          contentSha256: evidence.logSha256, byteLength: original.length, sourceRevision: 'organizer-log-import-v1',
          sourceMetadata: { gameId, openingSha256: evidence.openingSha256 }, createdAt: new Date().toISOString(),
        } });
      }
      const auditEventId = prior?.audit_event_id ?? repositories.adminAudit.insertInTransaction({
        actor, action, targetType: 'submission', targetId: submissionId, occurredAt: new Date().toISOString(),
        after: { evidenceSha256: digest, evidence },
      }).auditEventId;
      db.exec('COMMIT');
      transactionStarted = false;
      keepStaged = mustRetain;
      return Object.freeze({ status: 'imported_for_review', auditEventId, evidenceSha256: digest, duplicate: !!prior,
        gameId, metric: evidence.metric, value: evidence.value, battleStartUtc: evidence.battleStartUtc,
        mapName: evidence.replayMap, battleMode: evidence.replayMode, originalRetained: Boolean(original) });
    } catch (error) {
      if (transactionStarted) db.exec('ROLLBACK');
      throw error;
    } finally {
      if (staged && !keepStaged) await rm(staged.filePath, { force: true });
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
  if (!evidence || evidence.submissionId !== submissionId ||
      createHash('sha256').update(JSON.stringify(evidence)).digest('hex') !== receipt.evidenceSha256 ||
      !['damage', 'kills'].includes(evidence.metric) || !Number.isSafeInteger(evidence.value) || evidence.value < 0) {
    fail('organizer_log_receipt_invalid');
  }
  return receipt;
}

function verifyReceiptScope({ db, artifactsPath, evidence }) {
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
  if (logStatus === 'optional') return null;
  if (logStatus !== 'required') fail('organizer_log_policy_unavailable');
  const original = inspectRetainedPythonLog({ db, artifactsPath, submissionId, expectedSha256: evidence.logSha256 });
  if (!original) fail('organizer_log_original_log_unavailable');
  return original;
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
  if (!review || field?.review_state !== 'human_reviewed' || field.selected_value_json !== JSON.stringify(e.value) ||
      assignment.scoreMetricClaims?.some(claim => claim.metricCode === e.metric && claim.value !== e.value)) {
    fail('organizer_log_evidence_changed');
  }
  const original = verifyReceiptScope({ db, artifactsPath, evidence: e });
  return Object.freeze({ receiptId, metric: e.metric, sha256: receipt.evidenceSha256, ...(original ? { original } : {}) });
}
