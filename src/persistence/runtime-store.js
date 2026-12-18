import { verifyDatabaseIntegrity } from './database.js';
import { archiveCompletedRounds } from './round-archives.js';
import { createAdministrativeOperations } from './administrative-operations.js';

export function createRuntimeStore(opened) {
  const administrativeOperations = createAdministrativeOperations(opened.db);
  return Object.freeze({
    administrativeOperations,
    createDirectCommunicationRegistry(factory, options) {
      return factory({ ...options, database: opened.db, recordAuthorizationTransition: ({ actor, deviceId, action, from, to, occurredAt }) =>
        opened.repositories.adminAudit.insertInTransaction({ actor, action: 'participant.direct_comms.authorization',
          targetType: 'direct_communication_device', targetId: deviceId, occurredAt,
          before: { authorizationState: from }, after: { authorizationState: to, operation: action } }) });
    },
    signingPersistence: Object.freeze({ db: opened.db, writeQueue: opened.writeQueue }),
    archiveRounds(timestamp, keep) {
      return opened.writeQueue.run(() => archiveCompletedRounds(opened.db, timestamp, keep));
    },
    hasEnabledDiscordPublication() {
      return Boolean(opened.db.prepare('SELECT 1 FROM discord_publications WHERE enabled=1 LIMIT 1').get());
    },
    reviewedSubmissionId(claimId) {
      const rows=opened.db.prepare(`SELECT c.submission_id FROM participant_manual_metric_claims c
        JOIN participant_manual_metric_claim_reviews r USING(claim_id)
        WHERE c.claim_id=? AND r.review_state='accepted_for_score'
        UNION ALL SELECT c.submission_id FROM participant_manual_reward_claims c
        JOIN participant_manual_reward_claim_reviews r USING(claim_id)
        WHERE c.claim_id=? AND r.review_state='accepted_for_score'`).all(claimId,claimId);
      return rows.length===1 ? rows[0].submission_id : null;
    },
    publicHubChannels(eventId) {
      return opened.db.prepare("SELECT channel_id FROM discord_publications WHERE event_id=? AND purpose='participant_hub' AND visibility='public' AND enabled=1").all(eventId);
    },
    recover(acquireLock) {
      opened.db.exec('BEGIN IMMEDIATE');
      try {
        acquireLock();
        administrativeOperations.recover();
        opened.db.exec('COMMIT');
      } catch (error) {
        opened.db.exec('ROLLBACK');
        throw error;
      }
    },
    saveReleaseChannel(channel, actor) {
      return opened.writeQueue.run(() => {
        opened.db.exec('BEGIN IMMEDIATE');
        try {
          const before = opened.db.prepare('SELECT channel FROM release_preferences WHERE singleton=1').get();
          if (before.channel !== channel) {
            opened.db.prepare('UPDATE release_preferences SET channel=? WHERE singleton=1').run(channel);
            opened.repositories.adminAudit.insertInTransaction({ actor, action: 'updates.channel.change',
              targetType: 'release_preferences', targetId: 'owner', occurredAt: new Date().toISOString(),
              before: { channel: before.channel }, after: { channel } });
          }
          opened.db.exec('COMMIT');
        } catch (error) { opened.db.exec('ROLLBACK'); throw error; }
      });
    },
    releaseChannel() {
      return opened.db.prepare('SELECT channel FROM release_preferences WHERE singleton=1').get().channel;
    },
    readPanels(identity) {
      return opened.db.prepare('SELECT panel, expanded FROM admin_interface_preferences WHERE actor_identity = ?').all(identity);
    },
    savePanel(identity, panel, expanded) {
      return opened.writeQueue.run(() => opened.db.prepare(`INSERT INTO admin_interface_preferences (actor_identity, panel, expanded)
        VALUES (?, ?, ?) ON CONFLICT (actor_identity, panel) DO UPDATE SET expanded = excluded.expanded`)
        .run(identity, panel, Number(expanded)));
    },
    repairLocal(actor) {
      return opened.writeQueue.run(() => {
        verifyDatabaseIntegrity(opened);
        opened.db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get();
        // A new projection supersedes permanently failed deliveries without altering scores or replaying an old message.
        const now = new Date().toISOString();
        opened.db.exec('BEGIN IMMEDIATE');
        try {
          const repaired = opened.db.prepare(`UPDATE events SET updated_at=? WHERE status!='archived' AND event_id IN
            (SELECT event_id FROM discord_publications WHERE enabled=1 AND status='failed')`).run(now);
          opened.repositories.adminAudit.insertInTransaction({ actor, action: 'runtime.repair', targetType: 'runtime',
            targetId: 'local', occurredAt: now, after: { refreshedEvents: Number(repaired.changes) } });
          opened.db.exec('COMMIT');
        } catch (error) { opened.db.exec('ROLLBACK'); throw error; }
      });
    },
    publicationQueueHealth() {
      return opened.db.prepare(`SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM discord_publication_outbox
        WHERE state IN ('queued','retry','processing')`).get();
    },
    enabledPublicationChannels(eventId) {
      return opened.db.prepare('SELECT DISTINCT channel_id FROM discord_publications WHERE event_id=? AND enabled=1').all(eventId);
    },
  });
}
