import { resolveReplayShip } from '../replay/ship-manifest.js';
import { evaluateReplayEventWindow, evaluateReplayEventGameMatch } from '../replay/replay-event-match.js';
import { evaluateVerifiedReplayEligibility } from '../replay/replay-eligibility.js';
import { randomUUID, createHash } from 'node:crypto';
import { validateImageUpload, storeCanonicalOriginal } from '../domain/image-contract.js';
import { validateReplayUpload } from '../domain/replay-contract.js';
import { validateParticipantBattleLog } from '../domain/replay-submission-package.js';
import { createWriteQueue } from '../persistence/write-queue.js';
import { normalizeReplayResultCandidates } from '../replay/replay-results.js';
import { storeParticipantBattleLogArtifact, storeReplayArtifact, stageReplayArtifact, discardStagedReplayArtifact, storeReplayResultOutput, verifyReplayResultOutput } from '../replay/replay-artifact-storage.js';
import { REPLAY_SCORE_EXTRACTION_ENABLED } from '../config/runtime-feature-state.js';
import { IMAGE_PROCESSING_HOLD, assertImageProcessingAvailable } from '../config/runtime-feature-state.js';

import { FIELD_NAMES } from '../domain/field-candidate-parser.js';
import { createMetricCollectionPolicy } from '../scoring/metric-catalog.js';

const DWBOT_FIELDS = FIELD_NAMES;
const LOG_CANDIDATE_PATHS = new Set([
  'data.battleCreateTime', 'data.damage', 'data.shipsKilled', 'data.winnerTeamId',
  'data.creditsPenalty', 'data.creditsCompensation', 'data.expPenalty', 'data.economicCurrency',
]);
const LOG_WARNING_CODES = new Set([
  'message_parse_failed', 'message_data_missing', 'arena_id_missing_or_invalid',
  'message_line_too_large', 'candidate_value_too_large',
]);
const PYTHON_LOG_MAPPING_VERSION = 'python-log-crosswalk-2026-11-12.v1';
const LOG_FIELD_TO_METRIC = Object.freeze({ damage: 'damage', kills: 'kills', credits: 'credits', ship_xp: 'ship_xp', freeXp: 'free_xp' });
const LOG_FIELD_PATH = Object.freeze({
  damage: 'data.damage', kills: 'data.shipsKilled', credits: 'data.economicCurrency[subtype=credits].amount',
  ship_xp: 'data.economicCurrency[subtype=exp].amount', freeXp: 'data.economicCurrency[subtype=freeXP].amount',
});

function effectivePythonLogFieldCodes({ opened, eventId, gameId }) {
  const active = opened.repositories.eventConfigurations?.getLatest({ eventId });
  const rulePackage = active?.configuration?.rulePackage;
  const metricPolicy = rulePackage?.metricCollectionPolicy;
  const evidencePolicy = rulePackage?.evidenceCollectionPolicy;
  if (!active || !metricPolicy || !evidencePolicy || !['tournament_wide', 'per_occurrence_override'].includes(evidencePolicy.scope) || !Array.isArray(evidencePolicy.items)) return [];
  let evidenceItems = evidencePolicy.items;
  let occurrence = null;
  let selectedMetricPolicy;
  try {
    selectedMetricPolicy = createMetricCollectionPolicy(metricPolicy);
    if (evidencePolicy.scope === 'per_occurrence_override') {
      if (!gameId) return [];
      occurrence = opened.repositories.eventGames?.getOccurrenceEvidencePolicy({ gameId });
      if (!occurrence || occurrence.eventId !== eventId || !['open', 'closed'].includes(occurrence.gameStatus) || !Array.isArray(occurrence.items)) return [];
      evidenceItems = occurrence.items;
    }
    if (selectedMetricPolicy.scope === 'per_occurrence_override') {
      if (!gameId) return [];
      occurrence ||= opened.repositories.eventGames?.getOccurrenceEvidencePolicy({ gameId });
      if (!occurrence || occurrence.eventId !== eventId || !occurrence.scoringNightKey) return [];
      const metricOccurrence = selectedMetricPolicy.occurrences.find((item) => item.occurrenceId === occurrence.scoringNightKey);
      selectedMetricPolicy = { defaults: metricOccurrence?.effective ?? selectedMetricPolicy.defaults };
    }
  } catch { return []; }
  const evidenceStatuses = new Map(evidenceItems.map((item) => [item?.id, item?.status]));
  if (!['required', 'optional'].includes(evidenceStatuses.get('python_log'))) return [];
  let collected = Object.entries(LOG_FIELD_TO_METRIC)
    .filter(([, metricId]) => ['required', 'optional'].includes(selectedMetricPolicy.defaults?.[metricId]))
    .map(([fieldCode]) => fieldCode);
  if (occurrence) {
    const scheduled = opened.repositories.eventGames?.list({ eventId })?.find((game) => game.game_id === gameId);
    if (scheduled && /training/i.test(scheduled.battle_mode || '')) collected = collected.filter((fieldCode) => !['credits', 'ship_xp', 'freeXp'].includes(fieldCode));
  }
  return Object.freeze(collected);
}

function safePythonLogCorrelation(summary, battleLog, expectedArenaId, allowedFieldCodes) {
  if (!summary || typeof summary !== 'object' || summary.parser?.name !== 'dwbot-python-log-structural' ||
      typeof summary.parser.version !== 'string' || summary.parser.version.length > 80 ||
      summary.source?.filename !== 'python.log' || summary.source.sourcePath !== battleLog.sourcePath ||
      summary.source.byteLength !== battleLog.byteLength || summary.source.sha256 !== battleLog.sha256 ||
      summary.expectedArenaUniqueId !== expectedArenaId ||
      !['matched', 'unmatched', 'ambiguous'].includes(summary.status) ||
      !Number.isSafeInteger(summary.matchCount) || summary.matchCount < 0 || summary.matchCount > 100 ||
      summary.mappingVersion !== PYTHON_LOG_MAPPING_VERSION || !Array.isArray(summary.fieldCandidates) ||
      summary.fieldCandidates.length !== (summary.status === 'matched' ? Object.keys(LOG_FIELD_PATH).length : 0) ||
      !Array.isArray(summary.candidatePaths) || summary.candidatePaths.length > LOG_CANDIDATE_PATHS.size ||
      !summary.warningCounts || typeof summary.warningCounts !== 'object' || Array.isArray(summary.warningCounts)) {
    throw new Error('python.log correlation summary failed validation.');
  }
  if ((summary.status === 'unmatched' && summary.matchCount !== 0) ||
      (summary.status === 'matched' && summary.matchCount !== 1) ||
      (summary.status === 'ambiguous' && summary.matchCount < 2)) {
    throw new Error('python.log correlation status is inconsistent.');
  }
  const candidatePaths = [...new Set(summary.candidatePaths)];
  if (candidatePaths.length !== summary.candidatePaths.length ||
      candidatePaths.some((value) => !LOG_CANDIDATE_PATHS.has(value)) ||
      (summary.status !== 'matched' && candidatePaths.length !== 0)) {
    throw new Error('python.log correlation candidate paths are invalid.');
  }
  const warningCounts = {};
  for (const [code, count] of Object.entries(summary.warningCounts)) {
    if (!LOG_WARNING_CODES.has(code) || !Number.isSafeInteger(count) || count < 1 || count > 10_000) {
      throw new Error('python.log correlation warning summary is invalid.');
    }
    warningCounts[code] = count;
  }
  const seen = new Set();
  const candidates = summary.fieldCandidates.filter((candidate) => allowedFieldCodes.includes(candidate?.fieldCode));
  for (const candidate of summary.fieldCandidates) {
    if (!candidate || !Object.hasOwn(LOG_FIELD_PATH, candidate.fieldCode) || seen.has(candidate.fieldCode) ||
        candidate.unit !== ({ damage: 'damage', kills: 'ships', credits: 'credits', ship_xp: 'ship_xp', freeXp: 'free_xp' })[candidate.fieldCode] ||
        !['mapped', 'missing', 'invalid', 'conflicting'].includes(candidate.status) ||
        (candidate.sourcePath ?? null) !== (candidate.status === 'missing' ? null : LOG_FIELD_PATH[candidate.fieldCode]) ||
        (candidate.status === 'mapped' ? (!Number.isSafeInteger(candidate.normalizedValue) || candidate.normalizedValue < 0) : candidate.normalizedValue !== null) ||
        (candidate.status === 'missing' ? candidate.lineNumber !== null : !Number.isSafeInteger(candidate.lineNumber) || candidate.lineNumber < 1)) {
      throw new Error('python.log field candidate output is invalid.');
    }
    seen.add(candidate.fieldCode);
  }
  if (seen.size !== (summary.status === 'matched' ? Object.keys(LOG_FIELD_PATH).length : 0)) throw new Error('python.log field candidate output is incomplete.');
  const safeCandidatePaths = candidatePaths.filter((candidatePath) => allowedFieldCodes.some((fieldCode) =>
    candidatePath === LOG_FIELD_PATH[fieldCode] ||
    (['credits', 'ship_xp', 'freeXp'].includes(fieldCode) && candidatePath === 'data.economicCurrency')));
  const safeSummary = Object.freeze({
    parser: Object.freeze({ name: summary.parser.name, version: summary.parser.version }),
    source: Object.freeze({
      filename: 'python.log',
      sourcePath: battleLog.sourcePath,
      byteLength: battleLog.byteLength,
      sha256: battleLog.sha256,
    }),
    expectedArenaUniqueId: expectedArenaId,
    status: summary.status,
    matchCount: summary.matchCount,
    mappingVersion: summary.mappingVersion,
    candidatePaths: Object.freeze([...safeCandidatePaths].sort()),
    warningCounts: Object.freeze(warningCounts),
  });
  return Object.freeze({ summary: safeSummary, fieldCandidates: Object.freeze(candidates) });
}

function unavailableFields() {
  return DWBOT_FIELDS.map((fieldName) => ({
    candidateId: randomUUID(), fieldName, rawValue: null, normalizedValue: null,
    sourcePath: 'replay-parser.unavailable', status: 'missing', reviewState: 'review_required',
  }));
}

function contentSignature(image, replay) {
  return createHash('sha256').update(`image:${image?.sha256 || ''}\nreplay:${replay?.sha256 || ''}`, 'utf8').digest('hex');
}

export function createReplaySubmissionService({
  opened,
  parser = null,
  metadataParser = parser,
  battleLogParser = null,
  consentNoticeVersion = null,
  replayEligibilityPolicy = null,
  shipCatalogs = new Map(),
  replayCompatibility = { supportedVersions: [], trainingRoomVerified: false },
  maxImageBytes = 1_000_000,
  maxReplayBytes = 64 * 1024 * 1024,
  replayScoreExtractionEnabled = REPLAY_SCORE_EXTRACTION_ENABLED,
  storeReplayResultOutputImpl = storeReplayResultOutput,
  verifyReplayResultOutputImpl = verifyReplayResultOutput,
  writeQueue = opened?.writeQueue ?? createWriteQueue(),
  now = () => new Date(),
} = {}) {
  const submissionRepository = opened?.repositories?.submissions;
  const replayRepository = opened?.repositories?.replayArtifacts;
  if (!submissionRepository || typeof replayRepository?.flagCrossParticipantDuplicate !== 'function' || typeof opened?.artifactsPath !== 'string' || typeof storeReplayResultOutputImpl !== 'function' || typeof verifyReplayResultOutputImpl !== 'function') {
    throw new Error('An open DWBOT persistence context with replay repositories is required.');
  }
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Persistence services must share the database write queue.');
  if (consentNoticeVersion !== null && (typeof consentNoticeVersion !== 'string' || !consentNoticeVersion.trim())) {
    throw new Error('The configured image notice version is invalid.');
  }

  if (replayEligibilityPolicy !== null) {
    if (!Array.isArray(replayEligibilityPolicy.requiredFields) || replayEligibilityPolicy.requiredFields.length === 0 || replayEligibilityPolicy.requiredFields.some(name => !DWBOT_FIELDS.includes(name)) || new Set(replayEligibilityPolicy.requiredFields).size !== replayEligibilityPolicy.requiredFields.length || !Array.isArray(replayEligibilityPolicy.supportedVersions) || replayEligibilityPolicy.supportedVersions.some(version => typeof version !== 'string' || !version.trim() || version.length > 100) || (replayEligibilityPolicy.trainingRoomVerified !== undefined && typeof replayEligibilityPolicy.trainingRoomVerified !== 'boolean')) throw new Error('Replay eligibility policy is invalid.');
    replayEligibilityPolicy = Object.freeze({ requiredFields: Object.freeze([...replayEligibilityPolicy.requiredFields]), supportedVersions: Object.freeze([...replayEligibilityPolicy.supportedVersions]), trainingRoomVerified: replayEligibilityPolicy.trainingRoomVerified === true });
  }

  async function submitScoreCollection(input = {}) {
    if (input.battleLog != null) {
      throw new Error('Full battle logs are no longer accepted from participants. Submit the score values required for your game.');
    }
    const hasImage = input.image !== null && input.image !== undefined;
    const hasReplay = input.replay !== null && input.replay !== undefined;
    // Screenshots in this service are stored as evidence only; no image reader is invoked.
    if (!hasImage && !hasReplay && input.battleLog == null) throw new Error('Choose at least one allowed evidence file.');
    // Generic score-collection image intake is not the dedicated evidence-only screenshot path.
    // Keep it unavailable while image recognition is held, even if the caller has valid consent.
    if (hasImage) assertImageProcessingAvailable('score-collection image intake', { held: IMAGE_PROCESSING_HOLD });
    const image = hasImage ? validateImageUpload({
      bytes: input.image.bytes, filename: input.image.filename,
      declaredMediaType: input.image.declaredMediaType, maxBytes: maxImageBytes,
    }) : null;
    const replay = hasReplay ? validateReplayUpload({
      bytes: input.replay.bytes, filename: input.replay.filename, maxBytes: maxReplayBytes,
    }) : null;
    const eventId = String(input.eventId ?? '').trim();
    const participantId = String(input.participantId ?? '').trim();
    const idempotencyKey = String(input.idempotencyKey ?? '').trim();
    if (!eventId || !participantId) throw new Error('An event and participant are required.');
    if (!idempotencyKey || idempotencyKey.length > 200) throw new Error('A valid idempotency key is required.');
    const intakeSource = input.intakeSource ?? 'local_browser';
    if (!['local_browser', 'discord', 'participant_viewer'].includes(intakeSource)) throw new Error('Submission intake source is not supported.');
    const battleLog = input.battleLog == null ? null : validateParticipantBattleLog(input.battleLog);
    const gameId = input.gameId == null ? null : String(input.gameId);
    if (gameId !== null && !/^[A-Za-z0-9_-]{1,80}$/.test(gameId)) throw new Error('Event occurrence identity is invalid.');
    if (['participant_viewer', 'discord'].includes(intakeSource)) {
      const active = opened.repositories.eventConfigurations?.getLatest({ eventId });
      const evidencePolicy = active?.configuration?.rulePackage?.evidenceCollectionPolicy;
      if (!evidencePolicy || !['tournament_wide', 'per_occurrence_override'].includes(evidencePolicy.scope) || !Array.isArray(evidencePolicy.items)) {
        throw new Error('The participant upload requires a complete supported event evidence policy.');
      }
      let policyItems = evidencePolicy.items;
      if (evidencePolicy.scope === 'per_occurrence_override') {
        if (!gameId) throw new Error('Select the scheduled game occurrence for this evidence upload.');
        const occurrence = opened.repositories.eventGames?.getOccurrenceEvidencePolicy({ gameId });
        if (!occurrence || occurrence.eventId !== eventId || !['open', 'closed'].includes(occurrence.gameStatus) || !Array.isArray(occurrence.items)) {
          throw new Error('The selected event occurrence has no active evidence policy.');
        }
        policyItems = occurrence.items;
      } else if (gameId !== null) {
        const game = opened.repositories.eventGames?.list({ eventId })?.find(item => item.game_id === gameId);
        if (!game || !['open', 'closed'].includes(game.status)) throw new Error('The selected game is not available in this event.');
      }
      const expectedEvidence = new Set(['personal_score', 'team_score', 'detailed_report', 'credits_xp', 'replay', 'python_log']);
      const statuses = new Map(policyItems.map((item) => [item?.id, item?.status]));
      if (statuses.size !== expectedEvidence.size || [...expectedEvidence].some((id) => !['required', 'optional', 'not_collected'].includes(statuses.get(id)))) {
        throw new Error('The participant upload requires a complete supported event evidence policy.');
      }
      const provided = { replay: Boolean(replay), python_log: Boolean(battleLog) };
      for (const id of ['replay', 'python_log']) {
        const status = statuses.get(id);
        if (id === 'replay' && status === 'required' && !provided[id]) throw new Error('The selected event checklist requires a replay.');
        if (status === 'not_collected' && provided[id]) throw new Error(`The selected event checklist does not collect ${id === 'replay' ? 'replay files' : 'python.log'}.`);
      }
      if (!replay && !battleLog) throw new Error('Choose at least one allowed evidence file.');
    }

    if (image) {
      if (!consentNoticeVersion || input.consentNoticeVersion !== consentNoticeVersion) {
        throw new Error('Current image transmission notice consent is required.');
      }
    }

    const assertCurrentAdmission = () => {
      const participant = submissionRepository.getParticipantConsent({ participantId });
      if (!participant || participant.deletionState !== 'active') throw new Error('Participant is not available for submission.');
      if (image && (participant.consentNoticeVersion !== consentNoticeVersion || !participant.consentedAt)) {
        throw new Error('Current participant consent for online image processing is required.');
      }
      const membership = submissionRepository.getEventMembership({ eventId, participantId });
      if (!membership || membership.status !== 'active' || !['participant', 'captain'].includes(membership.eventRole)) {
        throw new Error('Participant is not eligible to submit to this active event.');
      }

      if (['participant_viewer', 'discord'].includes(intakeSource)) {
        const active = opened.repositories.eventConfigurations?.getLatest({ eventId });
        const evidencePolicy = active?.configuration?.rulePackage?.evidenceCollectionPolicy;
        if (!evidencePolicy || !['tournament_wide', 'per_occurrence_override'].includes(evidencePolicy.scope) || !Array.isArray(evidencePolicy.items)) {
          throw new Error('The participant upload requires a complete supported event evidence policy.');
        }
        const expectedEvidence = new Set(['personal_score', 'team_score', 'detailed_report', 'credits_xp', 'replay', 'python_log']);
        let effectiveItems = evidencePolicy.items;
        if (evidencePolicy.scope === 'per_occurrence_override') {
          if (!gameId) throw new Error('Select the scheduled game occurrence for this replay and python.log.');
          const occurrence = opened.repositories.eventGames?.getOccurrenceEvidencePolicy({ gameId });
          if (!occurrence || occurrence.eventId !== eventId || !['open', 'closed'].includes(occurrence.gameStatus) || !Array.isArray(occurrence.items)) {
            throw new Error('The selected event occurrence has no active evidence policy.');
          }
          effectiveItems = occurrence.items;
        } else if (gameId !== null) {
          const game = opened.repositories.eventGames?.list({ eventId })?.find(item => item.game_id === gameId);
          if (!game || !['open', 'closed'].includes(game.status)) throw new Error('The selected game is not available in this event.');
        }
        const statuses = new Map(effectiveItems.map((item) => [item?.id, item?.status]));
        if (statuses.size !== expectedEvidence.size || [...expectedEvidence].some((id) => !['required', 'optional', 'not_collected'].includes(statuses.get(id)))) {
          throw new Error('The participant upload requires a complete supported event evidence policy.');
        }
        const supplied = { replay: Boolean(replay), python_log: Boolean(battleLog) };
        for (const id of ['replay', 'python_log']) {
          if (id === 'replay' && statuses.get(id) === 'required' && !supplied[id]) throw new Error('The selected event checklist requires a replay.');
          if (statuses.get(id) === 'not_collected' && supplied[id]) throw new Error(`The selected event checklist does not collect ${id === 'replay' ? 'replay files' : 'python.log'}.`);
        }
        if (!replay && !battleLog) throw new Error('Choose at least one allowed evidence file.');
      }

    };

    const stored = await writeQueue.run(async () => {
      assertCurrentAdmission();
      const existing = submissionRepository.findByIdempotencyKey({ idempotencyKey });
      if (existing) {
        if (existing.eventId !== eventId || existing.participantId !== participantId || existing.imageSha256 !== (image?.sha256 ?? null) || existing.replaySha256 !== (replay?.sha256 ?? null) ||
            (existing.eventMetadata?.battle_log_sha256 ?? null) !== (battleLog?.sha256 ?? null) ||
            (existing.eventMetadata?.battle_log_source_path ?? null) !== (battleLog?.sourcePath ?? null) ||
            (existing.eventMetadata?.occurrence_game_id ?? null) !== gameId) {
          throw new Error('Idempotency key was already used for different submission data.');
        }
        return { duplicate: true, submissionId: existing.submissionId, status: existing.status, image: null, replay: null, eventMetadata: existing.eventMetadata };
      }

      const submissionId = randomUUID();
      const receivedAt = now().toISOString();
      const metadata = {
        intake_source: intakeSource,
        source_types: [ ...(replay ? ['local_replay'] : []), ...(image ? ['battle_screenshot'] : []), ...(battleLog ? ['participant_python_log'] : []) ],
        image_sha256: image?.sha256 ?? null,
        replay_sha256: replay?.sha256 ?? null,
        battle_log_sha256: battleLog?.sha256 ?? null,
        battle_log_source_path: battleLog?.sourcePath ?? null,
        battle_log_source_last_modified: battleLog?.sourceLastModified ?? null,
        occurrence_game_id: gameId,
        image_consent_notice_version: image ? consentNoticeVersion : null,
      };
      // Stage bytes before the synchronous caller-owned SQLite transaction.
      // Legacy image/log branches remain separately gated and unchanged.
      if (replay && !image && !battleLog) {
        const staged = await stageReplayArtifact({ opened, submissionId, replay });
        let ownsTransaction = false;
        let safeToDiscard = false;
        try {
          if (opened.db.isTransaction) throw new Error('Unexpected active replay intake transaction.');
          opened.db.exec('BEGIN IMMEDIATE');
          ownsTransaction = true;
          assertCurrentAdmission();
          submissionRepository.createReceived({ submissionId, eventId, participantId, idempotencyKey, receivedAt, eventMetadata: metadata, insideTransaction: true });
          const record = replayRepository.createArtifact({ artifact: staged.artifact });
          replayRepository.flagCrossParticipantDuplicate({ replayArtifactId: record.replayArtifactId, detectedAt: receivedAt, insideTransaction: true });
          opened.db.exec('COMMIT');
          ownsTransaction = false;
          return { duplicate: false, submissionId, status: 'received', receivedAt, image: null, replay: Object.freeze({ ...record, filePath: staged.filePath }), battleLog: null };
        } catch (error) {
          if (ownsTransaction && opened.db.isTransaction) {
            try { opened.db.exec('ROLLBACK'); safeToDiscard = true; }
            catch (rollbackError) { throw new AggregateError([error, rollbackError], 'Replay intake rollback failed; staged evidence retained.', { cause: error }); }
          } else if (!ownsTransaction) {
            safeToDiscard = true;
          }
          // A commit error with no active transaction has an uncertain outcome.
          // Keep the bytes for reconciliation instead of deleting a committed artifact.
          if (safeToDiscard) {
            try { await discardStagedReplayArtifact(staged); }
            catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Replay intake failed and staged evidence cleanup failed.', { cause: error }); }
          }
          if (safeToDiscard && String(error?.message ?? '').includes('UNIQUE constraint failed: submissions.idempotency_key')) {
            const winner = submissionRepository.findByIdempotencyKey({ idempotencyKey });
            if (winner && winner.eventId === eventId && winner.participantId === participantId && winner.imageSha256 === null && winner.replaySha256 === replay.sha256 &&
                (winner.eventMetadata?.battle_log_sha256 ?? null) === null &&
                (winner.eventMetadata?.battle_log_source_path ?? null) === null &&
                (winner.eventMetadata?.occurrence_game_id ?? null) === gameId) {
              return { duplicate: true, submissionId: winner.submissionId, status: winner.status, image: null, replay: null, eventMetadata: winner.eventMetadata };
            }
          }
          throw error;
        }
      }

      try {
        submissionRepository.createReceived({ submissionId, eventId, participantId, idempotencyKey, receivedAt, eventMetadata: metadata });
      } catch (error) {
        if (String(error?.message ?? '').includes('UNIQUE constraint failed: submissions.idempotency_key')) {
          const winner = submissionRepository.findByIdempotencyKey({ idempotencyKey });
          if (winner && winner.eventId === eventId && winner.participantId === participantId && winner.imageSha256 === (image?.sha256 ?? null) && winner.replaySha256 === (replay?.sha256 ?? null) &&
              (winner.eventMetadata?.battle_log_sha256 ?? null) === (battleLog?.sha256 ?? null) &&
              (winner.eventMetadata?.battle_log_source_path ?? null) === (battleLog?.sourcePath ?? null) &&
              (winner.eventMetadata?.occurrence_game_id ?? null) === gameId) {
            return { duplicate: true, submissionId: winner.submissionId, status: winner.status, image: null, replay: null, eventMetadata: winner.eventMetadata };
          }
        }
        throw error;
      }

      try {
        const storedImage = image ? await storeCanonicalOriginal({ opened, submissionId, original: image, insideWriteQueue: true }) : null;
        const storedReplay = replay ? await storeReplayArtifact({ opened, submissionId, replay }) : null;
        if (storedReplay) replayRepository.flagCrossParticipantDuplicate({ replayArtifactId: storedReplay.replayArtifactId, detectedAt: receivedAt });
        const storedBattleLog = battleLog ? await storeParticipantBattleLogArtifact({ opened, submissionId, battleLog }) : null;
        return { duplicate: false, submissionId, status: 'received', receivedAt, image: storedImage, replay: storedReplay, battleLog: storedBattleLog };
      } catch (error) {
        submissionRepository.updateStatus({ submissionId, expectedStatus: 'received', nextStatus: 'failed' });
        throw error;
      }
    });

    // A legacy log-only upload may have stopped at queued before this review
    // path existed. An exact idempotent retry can resume that same evidence.
    if (stored.duplicate && stored.status === 'queued' && !replay && battleLog) {
      const evidence = opened.db.prepare("SELECT evidence_id FROM evidence_records WHERE submission_id=? AND evidence_type='participant_python_log' AND content_sha256=? AND deletion_state='present'").get(stored.submissionId, battleLog.sha256);
      if (!evidence) throw new Error('The queued log evidence is unavailable.');
      stored.battleLog = { evidenceId: evidence.evidence_id };
    } else if (stored.duplicate) return Object.freeze({
      submissionId: stored.submissionId, status: stored.status, duplicate: true,
      imageArtifactId: null, replayArtifactId: null, replayParsed: false,
      battleLogStored: stored.eventMetadata?.battle_log_sha256 != null,
    });

    if (!replay) {
      await writeQueue.run(() => submissionRepository.updateStatus({ submissionId: stored.submissionId, expectedStatus: stored.duplicate ? 'queued' : 'received', nextStatus: 'processing' }));
      const active = opened.repositories.eventConfigurations?.getLatest({ eventId });
      let logCorrelationStatus = 'parser_unavailable';
      let pythonLogCandidatesStored = false;
      if (battleLog && battleLogParser?.parse && active) {
        // Discovery only identifies a candidate arena. Structural parsing validates the
        // message; participant/game identity still requires explicit human review.
        const ids = [...new Set([...battleLog.bytes.toString('utf8').matchAll(/['"]arenaUniqueID['"]\s*:\s*['"]?(\d{1,40})/g)].map(match => match[1]))];
        logCorrelationStatus = ids.length === 1 ? 'pending' : ids.length ? 'ambiguous' : 'unmatched';
        if (ids.length === 1) {
          try {
            const allowed = effectivePythonLogFieldCodes({ opened, eventId, gameId });
            const parsed = await battleLogParser.parse({ logBytes: battleLog.bytes, expectedArenaId: ids[0], sourcePath: battleLog.sourcePath });
            const safe = safePythonLogCorrelation(parsed, battleLog, ids[0], allowed);
            logCorrelationStatus = safe.summary.status;
            if (safe.summary.status === 'matched' && allowed.length) {
              await writeQueue.run(() => opened.repositories.pythonLogCandidates.recordMatchedCandidates({
                evidenceId: stored.battleLog.evidenceId, submissionId: stored.submissionId, evidenceSha256: battleLog.sha256,
                arenaUniqueId: ids[0], parserVersion: safe.summary.parser.version, mappingVersion: PYTHON_LOG_MAPPING_VERSION,
                matchedAt: now().toISOString(), eventConfigurationId: active.event_configuration_id,
                eventConfigurationVersion: active.configuration_version, eventConfigurationSha256: active.configuration_sha256,
                allowedFieldCodes: [...allowed], candidates: safe.fieldCandidates, clientBuildStatus: 'unavailable', clientBuild: null,
              }));
              pythonLogCandidatesStored = true;
            }
          } catch { logCorrelationStatus = 'failed'; }
        }
      }
      await writeQueue.run(() => {
        opened.repositories.reconciliations.createRecord({ record: {
          recordId: randomUUID(), submissionId: stored.submissionId, recordSchemaVersion: 'dwbot-ten-fields-v1',
          status: 'review_required', selectedAt: now().toISOString(), reconciliationMethod: 'log-only-human-review', reconciliationVersion: '1',
        }, requiredFields: active?.configuration?.rulePackage?.scoreFieldPolicy?.requiredCoreFields ?? ['damage'],
        fields: DWBOT_FIELDS.map(fieldName => ({ fieldName, selectedValue: null, selectedCandidateId: null, reviewState: 'absent' })) });
        submissionRepository.updateStatus({ submissionId: stored.submissionId, expectedStatus: 'processing', nextStatus: 'review_required' });
      });
      return Object.freeze({ submissionId: stored.submissionId, status: 'review_required', duplicate: false,
        imageArtifactId: stored.image?.artifactId ?? null, replayArtifactId: null, replayParsed: false,
        battleLogStored: Boolean(stored.battleLog?.evidenceId), pythonLogCandidatesStored, logCorrelationStatus });
    }

    const started = now();
    let normalized;
    let rawResultBytes = null;
    let parserName = 'replay-score-extraction-held';
    let parserVersion = 'not-run';
    let errorCode = null;
    try {
      if (replayScoreExtractionEnabled !== true) throw Object.assign(new Error('Replay files are evidence-only under the current source policy.'), { code: 'replay_score_extraction_on_hold' });
      if (!parser || typeof parser.parse !== 'function') throw Object.assign(new Error('Replay parser is not configured.'), { code: 'parser_unavailable' });
      const parsed = await parser.parse({ replayPath: stored.replay.filePath });
      parserName = parsed.parser.name;
      parserVersion = parsed.parser.version;
      normalized = normalizeReplayResultCandidates(parsed);
      rawResultBytes = parsed.rawResultBytes;
    } catch (error) {
      errorCode = ['parser_unavailable', 'replay_score_extraction_on_hold'].includes(error?.code) ? error.code : 'parse_failed';
      normalized = {
        parser: { name: parserName, version: parserVersion }, status: 'unavailable',
        identity: { accountDbId: null, playerName: null },
        metadata: { gameVersion: null, battleStart: null, mapName: null, mapDisplayName: null, gameType: null, gameMode: null, battleResultsPacketCount: 0 },
        fields: unavailableFields(),
      };
    }

    let participantPythonLogCorrelation = null;
    let pythonLogFieldCandidates = Object.freeze([]);
    let allowedPythonLogFields = Object.freeze([]);
    if (battleLog) {
      allowedPythonLogFields = effectivePythonLogFieldCodes({ opened, eventId, gameId });
      const base = {
        parser: { name: 'dwbot-python-log-structural', version: 'unavailable' },
        source: { filename: 'python.log', sourcePath: battleLog.sourcePath, byteLength: battleLog.byteLength, sha256: battleLog.sha256 },
        expectedArenaUniqueId: null,
        status: 'unavailable',
        matchCount: 0,
        candidatePaths: [],
        warningCounts: {},
      };
      if (allowedPythonLogFields.length === 0) {
        participantPythonLogCorrelation = Object.freeze({ ...base, status: 'collection_policy_unavailable_or_not_collected' });
      } else if (!metadataParser || typeof metadataParser.getArenaUniqueId !== 'function') {
        participantPythonLogCorrelation = Object.freeze({ ...base, status: 'replay_arena_id_unavailable' });
      } else {
        try {
          const anchor = await metadataParser.getArenaUniqueId({ replayPath: stored.replay.filePath });
          const expectedArenaId = anchor?.arenaUniqueId;
          if (anchor?.parser?.name !== 'wows-replay-parser' || typeof anchor.parser.version !== 'string' ||
              !/^\d+\.\d+\.\d+$/.test(anchor.parser.version) || typeof expectedArenaId !== 'string' || !/^\d{1,40}$/.test(expectedArenaId) || /^0+$/.test(expectedArenaId)) {
            throw new Error('Replay metadata anchor failed validation.');
          }
          if (!battleLogParser || typeof battleLogParser.parse !== 'function') {
            participantPythonLogCorrelation = Object.freeze({ ...base, expectedArenaUniqueId: expectedArenaId, status: 'parser_unavailable' });
          } else {
          const summary = await battleLogParser.parse({
            logBytes: battleLog.bytes,
            expectedArenaId,
            sourcePath: battleLog.sourcePath,
          });
            const safeResult = safePythonLogCorrelation(summary, battleLog, expectedArenaId, allowedPythonLogFields);
            participantPythonLogCorrelation = Object.freeze({ ...safeResult.summary,
              replayMetadataAnchor: Object.freeze({ parser: anchor.parser, method: 'arena-id-only' }) });
            pythonLogFieldCandidates = safeResult.fieldCandidates;
          }
        } catch {
          participantPythonLogCorrelation = Object.freeze({ ...base, status: 'failed' });
        }
      }
    }

    const buildMatch = /^(\d+)[,.](\d+)[,.](\d+)[,.](\d+)$/.exec(normalized.metadata.gameVersion || '');
    const shipCatalog = buildMatch ? shipCatalogs.get(buildMatch[4]) : null;
    normalized = { ...normalized, metadata: { ...normalized.metadata, ship: resolveReplayShip({ replayMetadata: normalized.metadata, catalog: shipCatalog }) } };
    let eligibilityAssessment = { eligible: false, reasons: ['replay_eligibility_policy_not_configured'] };
    const details = opened.repositories.events?.getEventDetails({ eventId });
    const membershipActive = Boolean(details?.participants?.some(member => member.participantId === participantId && ['participant', 'captain'].includes(member.eventRole)));
    const eventWindowAssessment = evaluateReplayEventWindow({ event: details?.event, membershipActive, battleStartUtc: normalized.metadata.battleStartUtc });
    let activeConfiguration = null;
    let effectivePolicy = replayEligibilityPolicy;
    try {
      activeConfiguration = opened.repositories.eventConfigurations?.getLatest({ eventId });
      if (activeConfiguration) {
        const policy = activeConfiguration.configuration?.rulePackage?.scoreFieldPolicy;
        if (policy?.schemaVersion !== 2 || !Array.isArray(policy.requiredCoreFields) || policy.requiredCoreFields.length === 0 || policy.requiredCoreFields.some(name => !DWBOT_FIELDS.includes(name))) throw new Error('Invalid confirmed reporting policy.');
        effectivePolicy = { requiredFields: policy.requiredCoreFields, supportedVersions: replayCompatibility.supportedVersions, trainingRoomVerified: replayCompatibility.trainingRoomVerified === true };
      }
    } catch {
      effectivePolicy = null;
      eligibilityAssessment = { eligible: false, reasons: ['event_configuration_invalid'] };
    }
    let scheduledGameAssessment = Object.freeze({ matches: false, matchingGameCount: 0, reasons: Object.freeze(['active_event_configuration_not_verified']) });
    if (activeConfiguration && effectivePolicy) {
      try {
        const eventGames = opened.repositories.eventGames?.list({ eventId });
        scheduledGameAssessment = evaluateReplayEventGameMatch({
          scheduledGames: eventGames,
          selectedGameId: gameId,
          eventConfigurationId: activeConfiguration.event_configuration_id,
          battleStartUtc: normalized.metadata.battleStartUtc,
          mapName: normalized.metadata.mapName,
          battleMode: normalized.metadata.gameType,
        });
      } catch {
        scheduledGameAssessment = Object.freeze({ matches: false, matchingGameCount: 0, reasons: Object.freeze(['scheduled_games_unavailable']) });
      }
    }
    const eventAssessment = eventWindowAssessment;
    if (effectivePolicy && Array.isArray(effectivePolicy.requiredFields) && Array.isArray(effectivePolicy.supportedVersions)) {
      eligibilityAssessment = evaluateVerifiedReplayEligibility({
        accountRepository: opened.repositories.participantGameAccounts, participantId, result: normalized,
        eventMatch: eventAssessment.matches, eventGameMatch: scheduledGameAssessment.matches,
        requiredFields: effectivePolicy.requiredFields, supportedVersions: effectivePolicy.supportedVersions,
        trainingRoomVerified: effectivePolicy.trainingRoomVerified === true,
      });
    }
    normalized = { ...normalized, metadata: { ...normalized.metadata, eligibilityAssessment, eventAssessment, scheduledGameAssessment, replayIdentity: normalized.identity, requiredFields: effectivePolicy?.requiredFields ?? null, compatibility: effectivePolicy ? { supportedVersions: [...effectivePolicy.supportedVersions], trainingRoomVerified: effectivePolicy.trainingRoomVerified === true } : null, eventConfigurationId: activeConfiguration?.event_configuration_id ?? null, eventConfigurationVersion: activeConfiguration?.configuration_version ?? null, eventConfigurationSha256: activeConfiguration?.configuration_sha256 ?? null, participantPythonLogCorrelation } };

    let pythonLogCandidatesStored = false;
    if (participantPythonLogCorrelation?.status === 'matched' && pythonLogFieldCandidates.length > 0 && stored.battleLog?.evidenceId) {
      try {
        const repository = opened.repositories.pythonLogCandidates;
        if (typeof repository?.recordMatchedCandidates === 'function') {
          const result = await writeQueue.run(() => repository.recordMatchedCandidates({
            evidenceId: stored.battleLog.evidenceId, submissionId: stored.submissionId,
            evidenceSha256: battleLog.sha256, arenaUniqueId: participantPythonLogCorrelation.expectedArenaUniqueId,
            parserVersion: participantPythonLogCorrelation.parser.version,
            mappingVersion: PYTHON_LOG_MAPPING_VERSION, matchedAt: now().toISOString(),
            eventConfigurationId: activeConfiguration?.event_configuration_id ?? null,
            eventConfigurationVersion: activeConfiguration?.configuration_version ?? null,
            eventConfigurationSha256: activeConfiguration?.configuration_sha256 ?? null,
            clientBuild: null, clientBuildStatus: 'unavailable',
            allowedFieldCodes: [...allowedPythonLogFields], candidates: pythonLogFieldCandidates,
          }));
          pythonLogCandidatesStored = result.recorded || result.duplicate;
        }
      } catch { pythonLogCandidatesStored = false; }
    }

    let outputArtifact = null;
    if (rawResultBytes && rawResultBytes.length > 0) {
      try {
        outputArtifact = await storeReplayResultOutputImpl({ opened, rawResultBytes });
        const expectedOutputHash = createHash('sha256').update(rawResultBytes).digest('hex');
        if (!outputArtifact || typeof outputArtifact.storageKey !== 'string' ||
            !/^replay-results\/[a-z0-9_-]+\/[a-f0-9-]+\.json$/i.test(outputArtifact.storageKey) ||
            outputArtifact.sha256 !== expectedOutputHash || outputArtifact.byteLength !== rawResultBytes.length) {
          throw new Error('Replay result artifact metadata is incomplete.');
        }
        if (await verifyReplayResultOutputImpl({ opened, storageKey: outputArtifact.storageKey, sha256: expectedOutputHash, byteLength: rawResultBytes.length }) !== true) {
          throw new Error('Replay result artifact could not be verified on disk.');
        }
      }
      catch {
        outputArtifact = null;
        errorCode = 'raw_result_unavailable';
      }
    }
    if (eligibilityAssessment.eligible && !outputArtifact) {
      errorCode = 'raw_result_unavailable';
      eligibilityAssessment = Object.freeze({
        eligible: false,
        reasons: Object.freeze([...new Set([...(eligibilityAssessment.reasons || []), 'raw_parser_output_not_preserved'])]),
      });
      normalized = { ...normalized, metadata: { ...normalized.metadata, eligibilityAssessment } };
    }
    const finished = now();
    const status = errorCode === 'raw_result_unavailable' ? 'failed' :
      normalized.status === 'incomplete' ? 'incomplete' :
      normalized.status === 'training_room_review_required' ? 'training_room_review_required' :
        normalized.status === 'review_required' ? 'review_required' :
          errorCode ? (['parser_unavailable', 'replay_score_extraction_on_hold'].includes(errorCode) ? 'unavailable' : 'failed') : 'unsupported';
    const replayRunId = randomUUID();
    const fields = normalized.fields.map((field) => ({ ...field, candidateId: randomUUID() }));
    const metrics = (normalized.battleResultsMetrics || []).map((metric) => ({ ...metric, metricCandidateId: randomUUID() }));
    await writeQueue.run(() => {
      replayRepository.createParseEvidence({
        run: {
          replayRunId, replayArtifactId: stored.replay.replayArtifactId,
          parserName: normalized.parser.name, parserVersion: normalized.parser.version,
          parserSchemaBuild: normalized.parser.schemaBuild, status, startedAt: started.toISOString(), finishedAt: finished.toISOString(),
          durationMs: Math.max(0, finished.getTime() - started.getTime()),
          resultPacketCount: normalized.metadata.battleResultsPacketCount,
          outputStorageKey: outputArtifact?.storageKey ?? null, outputSha256: outputArtifact?.sha256 ?? null,
          outputByteLength: outputArtifact?.byteLength ?? null, metadata: normalized.metadata, errorCode,
        },
        fields,
        metrics,
        identity: {
          identityReviewId: randomUUID(), participantId,
          accountDbId: normalized.identity.accountDbId, playerName: normalized.identity.playerName,
          createdAt: finished.toISOString(),
        },
        artifactMetadata: {
          gameVersion: normalized.metadata.gameVersion,
          battleTime: normalized.metadata.battleStart,
          mapName: normalized.metadata.mapName,
          gameMode: normalized.metadata.gameType ?? normalized.metadata.gameMode,
        },
      });
    });
    let acceptance = null;
    if (activeConfiguration && eligibilityAssessment.eligible) {
      acceptance = await writeQueue.run(() => replayRepository.acceptEligibleRun({ replayRunId, recordId: randomUUID(), acceptedAt: now().toISOString() }));
    }
    const gameAssignment = acceptance?.status === 'completed' ? acceptance.gameAssignment : null;
    return Object.freeze({
      gameAssignment,
      submissionId: stored.submissionId, status: acceptance?.status ?? 'review_required', duplicate: acceptance?.duplicate === true, originalSubmissionId: acceptance?.originalSubmissionId ?? null,
      ...(acceptance?.acceptanceReasonCode ? { acceptanceReasonCode: acceptance.acceptanceReasonCode } : {}),
      imageArtifactId: stored.image?.artifactId ?? null, replayArtifactId: stored.replay.replayArtifactId,
      battleLogStored: Boolean(stored.battleLog),
      pythonLogCandidatesStored,
      replayParsed: ['review_required', 'training_room_review_required'].includes(normalized.status),
      parseStatus: status, identityStatus: acceptance?.identityStatus ?? 'pending',
    });
  }

  return Object.freeze({ submitScoreCollection, get pendingWrites() { return writeQueue.pending; } });
}










