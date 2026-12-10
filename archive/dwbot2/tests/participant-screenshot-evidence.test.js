import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { createParticipantScreenshotEvidenceService } from '../src/application/participant-screenshot-evidence.js';
import { syntheticPng } from './helpers/synthetic-images.js';

const now = '2026-11-12T12:00:00.000Z';
const eventEvidenceItems = [
  ['personal_score', 'optional'], ['team_score', 'required'], ['detailed_report', 'optional'],
  ['credits_xp', 'required'], ['replay', 'required'], ['python_log', 'required'],
].map(([id, status]) => ({ id, status }));

async function withScreenshotFixture(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-screenshot-review-'));
  const opened = openDatabase({ dataDir: path.join(root, 'data') });
  try {
    const db = opened.db;
    db.prepare("INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at) VALUES ('p1','12345678901234567','Synthetic Pilot',?,?)").run(now, now);
    db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('e1','SYN1','Synthetic Event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    db.prepare("INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES ('e1','p1','participant',?)").run(now);
    db.prepare("INSERT INTO submissions (submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES ('replay1','e1','p1','synthetic-replay-key','completed',?,'{}')").run(now);
    const configured = {
      configuration: { rulePackage: { evidenceCollectionPolicy: { scope: 'tournament_wide', items: eventEvidenceItems } } },
    };
    const evidenceOpened = {
      ...opened,
      repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => configured } },
    };
    const service = createParticipantScreenshotEvidenceService({ opened: evidenceOpened, now: () => new Date(now) });
    await run({ opened, service, root });
  } finally {
    opened.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('participant screenshot evidence is stored privately and requires administrator review with a reason', async () => {
  await withScreenshotFixture(async ({ opened, service }) => {
    const uploaded = await service.submit({
      eventCode: 'SYN1', participantId: 'p1', uploadId: 'upload-synthetic-0001',
      screenshotKind: 'credits_xp', filename: 'credits.png', bytes: syntheticPng(640, 480),
      declaredMediaType: 'image/png', privacyAcknowledged: true, relatedSubmissionId: 'replay1',
    });
    assert.equal(uploaded.imageRecognitionPerformed, false);
    assert.equal(uploaded.evidenceStatus, 'required');
    const record = opened.repositories.submissionEvidence.findScreenshotUpload({ uploadId: uploaded.uploadId });
    assert.equal(record.relatedSubmissionId, 'replay1');
    assert.equal(record.reviewState, 'pending_review');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM ocr_runs').get().n, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM provider_requests').get().n, 0);
    assert.equal(service.listReviewQueue({ actor: { role: 'administrator', identity: 'admin' } }).length, 1);
    assert.throws(() => service.listReviewQueue({ actor: { role: 'participant', identity: '12345678901234567' } }), /administrator/i);
    await assert.rejects(service.review({ uploadId: uploaded.uploadId, actor: { role: 'participant' }, decision: 'accepted', reason: 'not allowed' }), /administrator/i);
    await assert.rejects(service.review({ uploadId: uploaded.uploadId, actor: { role: 'administrator', identity: 'admin' }, decision: 'accepted', reason: ' ' }), /invalid/i);
    const reviewed = await service.review({ uploadId: uploaded.uploadId, actor: { role: 'administrator', identity: 'admin' }, decision: 'accepted', reason: 'Matches the participant result screen.' });
    assert.equal(reviewed.review_state, 'accepted');
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='review-screenshot-evidence'").get().n, 1);
  });
});

test('participant screenshot service refuses not-collected categories and missing private-intake acknowledgment', async () => {
  await withScreenshotFixture(async ({ service, opened }) => {
    await assert.rejects(service.submit({
      eventCode: 'SYN1', participantId: 'p1', uploadId: 'upload-synthetic-0002',
      screenshotKind: 'credits_xp', filename: 'credits.png', bytes: syntheticPng(64, 32),
      declaredMediaType: 'image/png', privacyAcknowledged: false, relatedSubmissionId: 'replay1',
    }), (error) => error.code === 'screenshot_notice_required');
    const originalPolicy = opened.repositories.eventConfigurations;
    const notCollected = eventEvidenceItems.map((item) => item.id === 'credits_xp' ? { ...item, status: 'not_collected' } : item);
    const serviceWithNotCollected = createParticipantScreenshotEvidenceService({ opened: {
      ...opened,
      repositories: { ...opened.repositories, eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: { evidenceCollectionPolicy: { scope: 'tournament_wide', items: notCollected } } } }) } },
    }, now: () => new Date(now) });
    await assert.rejects(serviceWithNotCollected.submit({
      eventCode: 'SYN1', participantId: 'p1', uploadId: 'upload-synthetic-0003',
      screenshotKind: 'credits_xp', filename: 'credits.png', bytes: syntheticPng(640, 480),
      declaredMediaType: 'image/png', privacyAcknowledged: true, relatedSubmissionId: 'replay1',
    }), (error) => error.code === 'screenshot_not_collected');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_screenshot_evidence').get().n, 0);
    assert.ok(originalPolicy);
  });
});

test('per-occurrence screenshot upload requires an active occurrence and a matching participant replay submission', async () => {
  await withScreenshotFixture(async ({ opened }) => {
    const occurrenceItems=eventEvidenceItems.map(item=>item.id==='credits_xp'?{...item,status:'required'}:item);
    const makeService=(linkedGameId='game1')=>createParticipantScreenshotEvidenceService({opened:{...opened,repositories:{...opened.repositories,
      eventConfigurations:{getLatest:()=>({configuration:{rulePackage:{evidenceCollectionPolicy:{scope:'per_occurrence_override',items:eventEvidenceItems}}}})},
      eventGames:{getOccurrenceEvidencePolicy:({gameId})=>gameId==='game1'?{gameId,eventId:'e1',gameStatus:'open',items:occurrenceItems}:null,
        getEvidenceOccurrenceLink:()=>({eventId:'e1',participantId:'p1',gameId:linkedGameId,evidenceKind:'replay_python_log'}),
        associateEvidenceSubmission:()=>({})},
    }},now:()=>new Date(now)});
    await assert.rejects(makeService().submit({eventCode:'SYN1',participantId:'p1',uploadId:'upload-occurrence-missing',screenshotKind:'credits_xp',
      filename:'credits.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',privacyAcknowledged:true,relatedSubmissionId:'replay1'}),error=>error.code==='occurrence_required');
    await assert.rejects(makeService('game2').submit({eventCode:'SYN1',participantId:'p1',uploadId:'upload-occurrence-mismatch',screenshotKind:'credits_xp',
      filename:'credits.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',privacyAcknowledged:true,gameId:'game1',relatedSubmissionId:'replay1'}),error=>error.code==='related_submission_occurrence_mismatch');
    const accepted=await makeService().submit({eventCode:'SYN1',participantId:'p1',uploadId:'upload-occurrence-valid',screenshotKind:'credits_xp',
      filename:'credits.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',privacyAcknowledged:true,gameId:'game1',relatedSubmissionId:'replay1'});
    assert.equal(accepted.gameId,'game1');
    assert.equal(accepted.evidenceStatus,'required');
  });
});
