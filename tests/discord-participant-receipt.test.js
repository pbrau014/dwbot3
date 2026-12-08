import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { runWithTraceId } from '../src/context/trace-context.js';
import { createDiscordParticipantStatusService } from '../src/application/discord-participant-status.js';

test('participant receipt lookup is latest-first, roster-scoped, and exposes only file hashes', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-participant-receipt-'));
  const opened = openDatabase({ dataDir });
  const db = opened.db;
  const at = '2026-11-10T12:00:00.000Z';
  try {
    db.prepare("INSERT INTO scoring_rule_sets (rule_set_id,version,source_authority_ref,source_sha256,status) VALUES ('rules','v1','test',?,'draft')").run('a'.repeat(64));
    for (const [id,discordId] of [['p1','12345678901234567'],['p2','22345678901234567']]) {
      db.prepare('INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at) VALUES (?,?,?, ?, ?)').run(id,discordId,id,at,at);
    }
    db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES ('event','SYN','Synthetic','pilot','UTC','active','v1','rules',?,?)").run(at,at);
    for (const participantId of ['p1','p2']) db.prepare("INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES ('event',?,'participant',?)").run(participantId,at);
    const insert = db.prepare('INSERT INTO submissions (submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES (?,?,?,?,?,?,?)');
    insert.run('p1-old','event','p1','old-key','completed','2026-11-10T11:00:00.000Z','{}');
    const latestMetadata = {
      image_sha256:'f'.repeat(64), replay_sha256:'e'.repeat(64), battle_log_sha256:'d'.repeat(64), battle_log_source_path:'C:\\private\\python.log',
    };
    runWithTraceId('trace_latest_submission', () => opened.repositories.submissions.createReceived({
      submissionId:'p1-latest', eventId:'event', participantId:'p1', idempotencyKey:'latest-key',
      receivedAt:'2026-11-10T13:00:00.000Z', eventMetadata:latestMetadata,
    }));
    insert.run('p2-later','event','p2','other-key','received','2026-11-10T14:00:00.000Z','{}');
    const trace = db.prepare('INSERT INTO submission_trace_context (submission_id,trace_id,created_at) VALUES (?,?,?)');
    trace.run('p1-old','trace_old_submission','2026-11-10T11:00:00.000Z');
    trace.run('p2-later','trace_other_submission','2026-11-10T14:00:00.000Z');
    db.prepare("INSERT INTO replay_artifacts (replay_artifact_id,submission_id,storage_key,sha256,media_type,byte_length,original_filename,created_at,deletion_state) VALUES ('replay','p1-latest','replays/test.wowsreplay',?,'application/x-world-of-warships-replay',10,'test.wowsreplay',?,'present')").run('e'.repeat(64),at);
    db.prepare("INSERT INTO image_artifacts (artifact_id,submission_id,artifact_kind,storage_key,sha256,media_type,byte_length,width,height,retention_class,created_at,source_filename) VALUES ('image','p1-latest','original_image','images/test.png',?,'image/png',10,1,1,'submission_original',?,'test.png')").run('f'.repeat(64),at);
    const result = opened.repositories.submissions.getLatestParticipantReceipt({ discordUserId:'12345678901234567' });
    assert.deepEqual(result, {
      submissionId:'p1-latest', traceId:'trace_latest_submission', eventCode:'SYN', receivedAt:'2026-11-10T13:00:00.000Z',
      imageSha256:'f'.repeat(64), replaySha256:'e'.repeat(64),
      eventMetadata:{ image_sha256:'f'.repeat(64), original_sha256:null, replay_sha256:'e'.repeat(64), battle_log_sha256:'d'.repeat(64) },
    });
    const participantStatus = createDiscordParticipantStatusService({
      eventsRepository: opened.repositories.events, submissionsRepository: opened.repositories.submissions,
    });
    assert.equal(participantStatus.getMyLatestSubmissionReceipt({ discordUserId:'12345678901234567' }).traceId, 'trace_latest_submission');
    assert.equal(JSON.stringify(result).includes('private'),false);
    assert.equal(opened.repositories.submissions.getLatestParticipantReceipt({ discordUserId:'32345678901234567' }),null);
    assert.throws(() => opened.repositories.submissions.getLatestParticipantReceipt({ discordUserId:'not-a-user' }),/Discord user ID/);
  } finally {
    opened.close();
    await fs.rm(dataDir,{recursive:true,force:true});
  }
});
