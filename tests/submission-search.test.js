import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createSubmissionSearchService } from '../src/application/submission-search.js';
import { createSubmissionSearchRepository } from '../src/persistence/submission-search-repository.js';

async function withSubmissions(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-search-'));
  const opened = openDatabase({ dataDir });
  const now = '2026-11-08T12:00:00.000Z';
  try {
    opened.db.prepare("INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, consent_notice_version, consented_at, deletion_state) VALUES ('p1', 'discord-private-id', 'Synthetic Pilot', ?, ?, 'notice-v1', ?, 'active')")
      .run(now, now, now);
    opened.db.prepare("INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('r1', 'pending', 'pending', ?, 'draft')")
      .run('a'.repeat(64));
    opened.db.prepare("INSERT INTO events (event_id, event_code, name, format, timezone, starts_at, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', ?, 'active', 'pending', 'r1', ?, ?)")
      .run(now, now, now);
    opened.db.prepare("INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)")
      .run(now);
    const first = { submissionId: 'submission_1' };
    const second = { submissionId: 'submission_2' };
    const insert = opened.db.prepare('INSERT INTO submissions (submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES (?,?,?,?,?,?,?)');
    insert.run(first.submissionId, 'e1', 'p1', 'search-first', 'completed', now, '{}');
    insert.run(second.submissionId, 'e1', 'p1', 'search-second', 'completed', now, '{}');
    await fn({ opened, first, second });
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

test('searches only authorized event submissions by ID or participant display name', async () => {
  await withSubmissions(async ({ opened, first, second }) => {
    opened.db.prepare('UPDATE submissions SET event_metadata_json=? WHERE submission_id=?')
      .run(JSON.stringify({ cross_participant_duplicate_review: { status: 'needs_review' } }), second.submissionId);
    const requests = [];
    const service = createSubmissionSearchService({
      searchRepository: createSubmissionSearchRepository(opened),
      authorizeSearch: async (actor, scope) => { requests.push({ actor, scope }); return actor.role === 'administrator'; },
    });
    const result = await service.searchSubmissions({ eventId: 'e1', query: 'Synthetic Pilot', limit: 10 }, { identity: 'local-admin', role: 'administrator' });
    assert.equal(result.items.length, 2);
    assert.deepEqual(new Set(result.items.map((item) => item.submissionId)), new Set([first.submissionId, second.submissionId]));
    assert.equal(result.items[0].participantDisplayName, 'Synthetic Pilot');
    assert.equal(result.items.find((item) => item.submissionId === second.submissionId).crossParticipantDuplicateReview, true);
    assert.equal(result.items.find((item) => item.submissionId === first.submissionId).crossParticipantDuplicateReview, false);
    assert.equal(Object.hasOwn(result.items[0], 'discordUserId'), false);
    assert.equal(Object.hasOwn(result.items[0], 'storageKey'), false);
    assert.equal(requests[0].scope.eventId, 'e1');

    const byId = await service.searchSubmissions({ eventId: 'e1', query: first.submissionId, limit: 10 }, { role: 'administrator' });
    assert.deepEqual(byId.items.map((item) => item.submissionId), [first.submissionId]);
  });
});

test('search refuses unauthorized, malformed, or unbounded requests before querying', async () => {
  await withSubmissions(async ({ opened }) => {
    let authorizationCalls = 0;
    const denied = createSubmissionSearchService({ searchRepository: createSubmissionSearchRepository(opened), authorizeSearch: () => { authorizationCalls += 1; return false; } });
    await assert.rejects(denied.searchSubmissions({ eventId: 'e1', query: 'Pilot' }, { role: 'participant' }), /not authorized/i);
    assert.equal(authorizationCalls, 1);
    await assert.rejects(denied.searchSubmissions({ eventId: '', query: '' }, { role: 'administrator' }), /event id/i);
    await assert.rejects(denied.searchSubmissions({ eventId: 'e1', query: 'x'.repeat(101) }, { role: 'administrator' }), /search text/i);
    await assert.rejects(denied.searchSubmissions({ eventId: 'e1', query: '', limit: 101 }, { role: 'administrator' }), /limit/i);
  });
});

test('search result limit reports additional matches without returning excess rows', async () => {
  await withSubmissions(async ({ opened }) => {
    const service = createSubmissionSearchService({ searchRepository: createSubmissionSearchRepository(opened), authorizeSearch: () => true });
    const result = await service.searchSubmissions({ eventId: 'e1', query: 'Synthetic', limit: 1 }, { role: 'administrator' });
    assert.equal(result.items.length, 1);
    assert.equal(result.hasMore, true);
    assert.ok(result.items[0].receivedAt);
  });
});

test('persistence repository returns a bounded typed projection and treats search text literally', async () => {
  await withSubmissions(async ({ opened, first, second }) => {
    const repository = createSubmissionSearchRepository(opened);
    const result = repository.findSubmissions({ eventId: 'e1', query: 'Synthetic Pilot', limit: 1 });
    assert.equal(result.items.length, 1);
    assert.equal(result.hasMore, true);
    assert.ok([first.submissionId, second.submissionId].includes(result.items[0].submissionId));
    assert.equal(result.items[0].participantDisplayName, 'Synthetic Pilot');
    assert.equal(Object.hasOwn(result.items[0], 'discordUserId'), false);
    assert.equal(Object.hasOwn(result.items[0], 'storageKey'), false);

    const hostileText = repository.findSubmissions({ eventId: 'e1', query: "' OR 1=1 --", limit: 10 });
    assert.equal(hostileText.items.length, 0);
  });
});

test('persistence repository rejects invalid scope and bounds', async () => {
  await withSubmissions(async ({ opened }) => {
    const repository = createSubmissionSearchRepository(opened);
    assert.throws(() => repository.findSubmissions({ eventId: 'e1 OR 1=1', query: '', limit: 10 }), /event id/i);
    assert.throws(() => repository.findSubmissions({ eventId: 'e1', query: 'x'.repeat(101), limit: 10 }), /search text/i);
    assert.throws(() => repository.findSubmissions({ eventId: 'e1', query: '', limit: 101 }), /limit/i);
  });
});
