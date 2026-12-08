import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { includeSelectedSavedTournament, openSavedTournament } from '../src/ui/saved-tournament-navigation.js';

const actor = { identity: 'synthetic-admin', role: 'administrator' };

function approveArtifacts(db, version, artifacts, timestamp) {
  const suffix = String(version);
  const hash = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
  const draftId = `older-draft-${suffix}`;
  const reviewId = `older-review-${suffix}`;
  db.prepare(`INSERT INTO organizer_setup_drafts
    (setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at)
    VALUES (?,'synthetic-v1','{}','in_progress',1,?,?,?,?)`).run(draftId, actor.identity, actor.identity, timestamp, timestamp);
  db.prepare(`INSERT INTO organizer_setup_reviews
    (review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at)
    VALUES (?,?,1,'synthetic-v1','synthetic-v1',?,'approved_for_prerequisites',?,?)`)
    .run(reviewId, draftId, hash, actor.identity, timestamp);
  db.prepare(`INSERT INTO organizer_setup_readiness_confirmations
    (confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at)
    VALUES (?, ?,1,'synthetic-v1','synthetic-v1',?,?,?, ?,?)`)
    .run(`older-confirm-${suffix}`, draftId, hash, reviewId, 'a'.repeat(64), actor.identity, timestamp);
  return `older-confirm-${suffix}`;
}

test('older saved tournament opens, accepts a versioned edit, and survives close/reopen on a disposable database', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-older-tournament-copy-'));
  let opened;
  try {
    opened = openDatabase({ dataDir });
    const olderId = 'synthetic-older-tournament';
    const olderCreated = '2020-01-01T00:00:00.000Z';
    for (let index = 0; index < 101; index += 1) {
      const id = index === 0 ? olderId : `synthetic-newer-${String(index).padStart(3, '0')}`;
      const createdAt = index === 0 ? olderCreated : `2025-01-${String(Math.min(index, 28)).padStart(2, '0')}T00:00:00.000Z`;
      opened.db.prepare(`INSERT INTO events
        (event_id,event_code,name,format,timezone,starts_at,ends_at,status,rules_version,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,'draft','v1',?,?)`)
        .run(id, `SYN${String(index).padStart(3, '0')}`, index === 0 ? 'Synthetic Older Event' : `Synthetic Newer ${index}`,
          'pilot', 'UTC', '2026-12-10T00:00:00.000Z', '2026-12-11T00:00:00.000Z', createdAt, createdAt);
    }

    const configuration = (requiredCoreFields) => ({ rulePackage: { scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields } } });
    const firstArtifacts = configuration(['damage']);
    const firstConfirmation = approveArtifacts(opened.db, 1, firstArtifacts, '2025-01-01T00:00:00.000Z');
    opened.repositories.eventConfigurations.activate({ eventId: olderId, confirmationId: firstConfirmation, artifacts: firstArtifacts,
      actor, reason: 'Synthetic original event setup', activatedAt: '2025-01-01T00:00:00.000Z' });

    const selectedList = opened.repositories.events.listEvents({ limit: 100 }).events;
    assert.equal(selectedList.some((event) => event.eventId === olderId), false);
    const withOlder = await includeSelectedSavedTournament(selectedList, olderId, async (eventId) =>
      opened.repositories.events.getEventDetails({ eventId })?.event);
    assert.equal(withOlder.at(-1).eventId, olderId);
    let activeEventId;
    await openSavedTournament({ eventId: olderId, loadEvents: async () => withOlder, commit: () => { activeEventId = olderId; } });
    assert.equal(activeEventId, olderId);

    const editedArtifacts = configuration(['damage', 'kills']);
    const editConfirmation = approveArtifacts(opened.db, 2, editedArtifacts, '2025-01-02T00:00:00.000Z');
    const edited = opened.repositories.eventConfigurations.activate({ eventId: olderId, confirmationId: editConfirmation,
      artifacts: editedArtifacts, actor, reason: 'Synthetic older event scoring edit', activatedAt: '2025-01-02T00:00:00.000Z' });
    assert.equal(edited.configuration_version, 2);
    assert.deepEqual(edited.configuration.rulePackage.scoreFieldPolicy.requiredCoreFields, ['damage', 'kills']);
    opened.repositories.eventGames.create({ eventId: olderId, configurationId: edited.event_configuration_id, roundNumber: 1, gameNumber: 1,
      scoreKind: 'damage', startsAt: '2026-12-10T00:00:00.000Z', endsAt: '2026-12-10T01:00:00.000Z', mapName: 'synthetic-map',
      battleMode: 'synthetic-mode', actor, reason: 'Synthetic older event schedule' });
    opened.repositories.events.transitionStatus({ eventId: olderId, nextStatus: 'scheduled', actor,
      reason: 'Synthetic older event save', occurredAt: '2025-01-02T00:01:00.000Z' });
    opened.close();
    opened = openDatabase({ dataDir });

    const restored = opened.repositories.events.getEventDetails({ eventId: olderId });
    const restoredConfiguration = opened.repositories.eventConfigurations.getLatest({ eventId: olderId });
    assert.equal(restored.event.status, 'scheduled');
    assert.equal(restoredConfiguration.configuration_version, 2);
    assert.deepEqual(restoredConfiguration.configuration.rulePackage.scoreFieldPolicy.requiredCoreFields, ['damage', 'kills']);
    const reloaded = await includeSelectedSavedTournament(opened.repositories.events.listEvents({ limit: 100 }).events, olderId,
      async (eventId) => opened.repositories.events.getEventDetails({ eventId })?.event);
    let reopenedEventId;
    await openSavedTournament({ eventId: olderId, loadEvents: async () => reloaded, commit: () => { reopenedEventId = olderId; } });
    assert.equal(reopenedEventId, olderId);
  } finally {
    opened?.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
