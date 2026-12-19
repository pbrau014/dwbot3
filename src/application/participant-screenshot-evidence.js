import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { validateImageUpload } from '../domain/image-contract.js';

const KINDS = new Set(['personal_score', 'team_score', 'detailed_report', 'credits_xp']);
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const ID = /^[A-Za-z0-9_-]{1,100}$/;

export function createParticipantScreenshotEvidenceService({ opened, maxBytes = 20 * 1024 * 1024, now = () => new Date() } = {}) {
  const events = opened?.repositories?.events;
  const submissions = opened?.repositories?.submissions;
  const evidence = opened?.repositories?.submissionEvidence;
  const artifacts = opened?.repositories?.imageArtifacts;
  if (!opened?.artifactsPath || !opened?.writeQueue || !events || !submissions || !evidence || !artifacts ||
      typeof artifacts.insertParticipantScreenshotEvidence !== 'function' || typeof evidence.findScreenshotUpload !== 'function') {
    throw new Error('Local screenshot evidence persistence is unavailable.');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 20 * 1024 * 1024) throw new Error('Screenshot evidence size limit is invalid.');

  function checkPolicy(eventId, kind, gameId) {
    const active = opened.repositories.eventConfigurations?.getLatest({ eventId });
    const policy = active?.configuration?.rulePackage?.evidenceCollectionPolicy;
    if (!policy || !['tournament_wide','per_occurrence_override'].includes(policy.scope) || !Array.isArray(policy.items) || policy.items.length !== 6) {
      throw Object.assign(new Error('Screenshot evidence is unavailable under this event policy.'), { code: 'screenshot_policy_unsupported' });
    }
    let selectedItems=policy.items;
    if(policy.scope==='per_occurrence_override'){
      if(typeof gameId!=='string')throw Object.assign(new Error('Choose the scheduled game occurrence for this screenshot.'),{code:'occurrence_required'});
      const occurrence=opened.repositories.eventGames?.getOccurrenceEvidencePolicy({gameId});
      if(!occurrence||occurrence.eventId!==eventId||!['open','closed'].includes(occurrence.gameStatus)||!Array.isArray(occurrence.items))throw Object.assign(new Error('The selected game has no active evidence policy.'),{code:'occurrence_policy_missing'});
      selectedItems=occurrence.items;
    }else if(gameId!==null&&gameId!==undefined){throw Object.assign(new Error('This tournament uses one event-wide evidence policy.'),{code:'occurrence_not_allowed'});}
    const statuses = new Map(selectedItems.map((item) => [item?.id, item?.status]));
    if (statuses.size !== 6) throw Object.assign(new Error('The event evidence policy is incomplete.'), { code: 'screenshot_policy_unsupported' });
    for (const id of ['personal_score', 'team_score', 'detailed_report', 'credits_xp', 'replay', 'python_log']) {
      if (!['required', 'optional', 'not_collected'].includes(statuses.get(id))) throw Object.assign(new Error('The event evidence policy is incomplete.'), { code: 'screenshot_policy_unsupported' });
    }
    if (statuses.get(kind) === 'not_collected') throw Object.assign(new Error('This screenshot category is not collected for this event.'), { code: 'screenshot_not_collected' });
    return Object.freeze({scope:policy.scope,gameId:gameId||null,statuses});
  }

  async function submit({ eventCode, participantId, uploadId, screenshotKind, filename, bytes, declaredMediaType, privacyAcknowledged, requiredOnly = false, gameId = null, relatedSubmissionId } = {}) {
    if (!EVENT_CODE.test(eventCode || '') || !ID.test(participantId || '') || typeof uploadId !== 'string' ||
        uploadId.length < 16 || !ID.test(uploadId) || !KINDS.has(screenshotKind)) {
      throw Object.assign(new Error('Screenshot evidence submission metadata is invalid.'), { code: 'screenshot_submission_invalid' });
    }
    if (privacyAcknowledged !== true) throw Object.assign(new Error('The participant must acknowledge private evidence handling.'), { code: 'screenshot_notice_required' });
    const image = validateImageUpload({ bytes, filename, declaredMediaType, maxBytes });
    if (relatedSubmissionId !== undefined && relatedSubmissionId !== null && !ID.test(relatedSubmissionId)) throw Object.assign(new Error('Replay submission reference is invalid.'), { code: 'related_submission_invalid' });
    if (gameId && !relatedSubmissionId) throw Object.assign(new Error('A screenshot selected for a game occurrence must reference its replay submission.'), { code: 'related_submission_required' });
    const requestHash = createHash('sha256').update(image.bytes).digest('hex');
    return opened.writeQueue.run(async () => {
      const replayReceipt = () => {
        const alias = opened.db.prepare('SELECT original_upload_id FROM screenshot_receipt_aliases WHERE upload_id=?').get(uploadId);
        const prior = evidence.findScreenshotUpload({uploadId:alias?.original_upload_id ?? uploadId});
        if (prior) {
          if (prior.eventCode !== eventCode || prior.participantId !== participantId || prior.screenshotKind !== screenshotKind || prior.requestSha256 !== requestHash || (prior.gameId||null)!==(gameId||null) || (prior.relatedSubmissionId||null) !== (relatedSubmissionId||null)) {
            throw Object.assign(new Error('Screenshot upload ID was already used for different data.'), { code: 'screenshot_idempotency_conflict' });
          }
          const { submissionStatus, ...receipt } = prior;
          if (submissionStatus !== 'review_required' && submissionStatus !== 'completed') {
            throw Object.assign(new Error('Screenshot upload has no completed receipt.'), { code: 'screenshot_upload_unconfirmed' });
          }
          return Object.freeze({ ...receipt, uploadId, status: 'review_required', duplicate: true });
        }
      };
      const saved=replayReceipt();
      if(saved)return saved;
      const validateAdmission = () => {
        const event = events.findActiveEventByCode({ eventCode });
        if (!event) throw Object.assign(new Error('The event is not accepting screenshot evidence.'), { code: 'event_not_active' });
        const membership = submissions.getEventMembership({ eventId: event.eventId, participantId });
        if (!membership || membership.status !== 'active' || !['participant', 'captain'].includes(membership.eventRole)) {
          throw Object.assign(new Error('The participant is not eligible to submit screenshot evidence.'), { code: 'participant_not_eligible' });
        }
        const related = relatedSubmissionId ? evidence.findSubmissionOwner({ submissionId: relatedSubmissionId }) : null;
        if (relatedSubmissionId && (!related || related.participantId !== participantId || related.eventId !== event.eventId || !['queued','processing','review_required','completed'].includes(related.status))) {
          throw Object.assign(new Error('The screenshot reference must be a replay submission belonging to this participant and event.'), { code: 'related_submission_not_authorized' });
        }
        const effectivePolicy=checkPolicy(event.eventId, screenshotKind, gameId);
        if (requiredOnly && effectivePolicy.statuses.get(screenshotKind) !== 'required') throw Error('Required screenshot only');
        if (effectivePolicy.gameId) {
          const replayOccurrence = opened.repositories.eventGames?.getEvidenceOccurrenceLink({ submissionId: relatedSubmissionId });
          const report=!replayOccurrence && opened.db.prepare(`SELECT 1 FROM reader_match_reports r
            JOIN submission_game_assignments a ON a.submission_id=r.submission_id AND a.game_id=r.game_id
            WHERE r.submission_id=? AND r.participant_id=? AND r.event_id=? AND r.game_id=?`)
            .get(relatedSubmissionId,participantId,event.eventId,effectivePolicy.gameId);
          if (!report && (!replayOccurrence || replayOccurrence.eventId !== event.eventId || replayOccurrence.participantId !== participantId || replayOccurrence.gameId !== effectivePolicy.gameId || replayOccurrence.evidenceKind !== 'replay_python_log')) {
            throw Object.assign(new Error('The screenshot occurrence must match the referenced replay submission.'), { code: 'related_submission_occurrence_mismatch' });
          }
        }
        return { event, effectivePolicy };
      };
      validateAdmission();

      const submissionId = randomUUID();
      const receivedAt = now().toISOString();


      const artifactId = randomUUID();
      const evidenceId = randomUUID();
      const storageKey = 'originals/' + artifactId.slice(0, 2) + '/' + artifactId + (image.mediaType === 'image/png' ? '.png' : '.jpg');
      const target = path.join(opened.artifactsPath, ...storageKey.split('/'));
      const temporary = target + '.partial';
      let moved = false;
      let committed = false;
      let transaction = false;
      let effectivePolicy;
      try {
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        const handle = await fs.open(temporary, 'wx', 0o600);
        try { await handle.writeFile(image.bytes); await handle.sync(); } finally { await handle.close(); }
        await fs.rename(temporary, target); moved = true;
        opened.db.exec('BEGIN IMMEDIATE'); transaction = true;
        const admission = validateAdmission();
        effectivePolicy = admission.effectivePolicy;
        const event = admission.event;
        // A second connection may have committed while the candidate image was written.
        let duplicate=replayReceipt();
        if(!duplicate && relatedSubmissionId){
          const match=opened.db.prepare(`SELECT p.upload_id FROM participant_screenshot_evidence p
            JOIN submissions s ON s.submission_id=p.submission_id
            LEFT JOIN evidence_occurrence_links l ON l.evidence_submission_id=s.submission_id
            WHERE p.review_state='pending_review' AND s.status='review_required'
              AND s.event_id=? AND s.participant_id=? AND p.related_submission_id=?
              AND p.screenshot_kind=? AND p.request_sha256=? AND l.game_id IS ?
            ORDER BY p.received_at DESC,p.upload_id DESC LIMIT 1`)
            .get(event.eventId,participantId,relatedSubmissionId,screenshotKind,requestHash,gameId??null);
          if(match){
            opened.db.prepare('INSERT INTO screenshot_receipt_aliases VALUES(?,?,?)').run(uploadId,match.upload_id,receivedAt);
            duplicate=replayReceipt();
          }
        }
        if(duplicate){
          opened.db.exec('COMMIT');transaction=false;
          await fs.rm(target,{force:true});
          return duplicate;
        }
        submissions.createReceived({ submissionId, eventId: event.eventId, participantId,
          idempotencyKey: 'participant-screenshot:' + uploadId, receivedAt, insideTransaction: true,
          eventMetadata: { intake_source: 'participant_viewer_screenshot', source_types: ['participant_screenshot_evidence'],
            screenshot_kind: screenshotKind, evidence_only: true, image_recognition_performed: false } });
        artifacts.insertParticipantScreenshotEvidence({
          insideTransaction: true,
          artifact: { artifactId, submissionId, storageKey, sha256: image.sha256, mediaType: image.mediaType,
            byteLength: image.byteLength, width: image.width, height: image.height, createdAt: receivedAt, sourceFilename: image.filename },
          evidence: { evidenceId, submissionId, providerRequestId: null, storageKey, contentSha256: image.sha256,
            sourceRevision: 'participant-viewer-screenshot-evidence-v1', createdAt: receivedAt, byteLength: image.byteLength,
            retentionClass: 'source_evidence', sourceMetadata: { screenshotKind, uploadId, intakeSource: 'participant_viewer',
              privacyAcknowledged: true, imageRecognitionPerformed: false } },
          screenshot: { uploadId, screenshotKind, requestSha256: requestHash, receivedAt, relatedSubmissionId: relatedSubmissionId || null },
        });
        if(gameId)opened.repositories.eventGames.associateEvidenceSubmission({submissionId,gameId,evidenceKind:'screenshot',evidenceCategory:screenshotKind,
          actorIdentity:participantId,associationMethod:'participant_selected',reason:'Participant attached this screenshot to the selected event occurrence.',associatedAt:receivedAt});
        for (const [expectedStatus, nextStatus] of [['received', 'queued'], ['queued', 'processing'], ['processing', 'review_required']]) {
          if (!submissions.updateStatus({ submissionId, expectedStatus, nextStatus })) throw new Error('Screenshot submission status transition failed.');
        }
        opened.db.exec('COMMIT'); transaction = false; committed = true;
      } catch (error) {
        if (transaction) opened.db.exec('ROLLBACK');
        await fs.rm(temporary, { force: true }).catch(() => {});
        if (moved && !committed) await fs.rm(target, { force: true }).catch(() => {});
        throw error;
      }
      return Object.freeze({ uploadId, submissionId, artifactId, evidenceId, screenshotKind, filename: image.filename,
        mediaType: image.mediaType, byteLength: image.byteLength, width: image.width, height: image.height,
        sha256: image.sha256, receivedAt, status: 'review_required', duplicate: false, imageRecognitionPerformed: false,
        gameId:effectivePolicy.gameId, evidenceStatus:effectivePolicy.statuses.get(screenshotKind) });
    });
  }

  async function review({ uploadId, actor, decision, reason } = {}) {
    if (actor?.role !== 'administrator') throw Object.assign(new Error('Only an administrator may review screenshot evidence.'), { code: 'not_authorized' });
    if (!['accepted', 'rejected'].includes(decision)) throw new Error('Screenshot review decision is invalid.');
    return opened.writeQueue.run(() => evidence.reviewScreenshot({ uploadId, reviewState: decision, actor,
      reason, reviewedAt: now().toISOString(), adminAudit: opened.repositories.adminAudit }));
  }

  function listReviewQueue({ actor, reviewState = 'pending_review', limit = 50 } = {}) {
    if (actor?.role !== 'administrator') throw Object.assign(new Error('Only an administrator may list screenshot evidence.'), { code: 'not_authorized' });
    return evidence.listScreenshotEvidence({ reviewState, limit });
  }

  return Object.freeze({ submit, review, listReviewQueue });
}
