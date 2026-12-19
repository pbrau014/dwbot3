import { createHash, randomUUID } from 'node:crypto';
import { publicationRevisionHighWater, nextPublicationRevision } from './publication-revision.js';
import { preparePublicationPayload, assertPreparedPublicationAcknowledgement } from './publication-payload.js';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const DISCORD_ID = /^\d{17,24}$/;
function required(value, label) { if (typeof value !== 'string' || !value.trim() || value.length > 500) throw new Error(label + ' is invalid.'); return value.trim(); }
function eventId(value) { const id = required(value, 'Event ID'); if (!ID.test(id)) throw new Error('Event ID is invalid.'); return id; }
function timestamp(value, label) { if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw new Error(label + ' is invalid.'); return new Date(value).toISOString(); }
function validateFeedEndpoint(value) {
  const url = required(value, 'Feed endpoint');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) throw new Error('Feed endpoint must use HTTPS.');
  if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('Feed endpoint must not contain credentials or query parameters.');
  return url;
}
function recordConfigurationAudit(callback, value) {
  if (callback === undefined) return;
  if (typeof callback !== 'function') throw new Error('Publication configuration audit callback is invalid.');
  const result = callback(Object.freeze(value));
  if (result && typeof result.then === 'function') throw new Error('Publication configuration audit callback must be synchronous.');
}

export function createPublicationRefreshToken({ destinationPreviewToken, projectionSha256 } = {}) {
  if (!SHA256.test(destinationPreviewToken || '') || !SHA256.test(projectionSha256 || '')) throw new Error('Publication preview digest is invalid.');
  return createHash('sha256').update(JSON.stringify({ destinationPreviewToken, projectionSha256 }), 'utf8').digest('hex');
}

export function createPublicationOutboxRepository({ db } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') throw new Error('An open DWBOT database is required.');

  const feedTargetByEvent = db.prepare('SELECT event_id,endpoint,enabled,status,source_version,published_version,last_published_at FROM participant_feed_targets WHERE event_id=?');
  function getFeedTarget({ eventId: event } = {}) {
    const row = feedTargetByEvent.get(eventId(event));
    return row ? Object.freeze({ eventId: row.event_id, endpoint: row.endpoint, enabled: Boolean(row.enabled), status: row.status,
      sourceVersion: row.source_version, publishedVersion: row.published_version, lastPublishedAt: row.last_published_at }) : null;
  }

  function listEventPublicationTargets({ eventId: event } = {}) {
    const id = eventId(event);
    const feed = db.prepare('SELECT enabled,status,source_version,published_version,last_published_at FROM participant_feed_targets WHERE event_id=?').get(id);
    const discord = db.prepare('SELECT publication_id,purpose,visibility,enabled,status,source_version,published_version,last_published_at FROM discord_publications WHERE event_id=? ORDER BY purpose,publication_id').all(id);
    const targets = [];
    if (feed) targets.push(Object.freeze({ targetKey: 'feed', destination: 'participant_feed', purpose: null, visibility: null,
      enabled: Boolean(feed.enabled), status: feed.status, sourceVersion: feed.source_version, publishedVersion: feed.published_version,
      lastPublishedAt: feed.last_published_at }));
    for (const row of discord) targets.push(Object.freeze({ targetKey: row.publication_id, destination: 'discord', purpose: row.purpose,
      visibility: row.visibility, enabled: Boolean(row.enabled), status: row.status, sourceVersion: row.source_version,
      publishedVersion: row.published_version, lastPublishedAt: row.last_published_at }));
    return Object.freeze({ eventId: id, targets: Object.freeze(targets) });
  }

  // Configuration changes must not race with an active publication request.
  function assertDestinationIdle(destination, key) {
    const active = destination === 'feed'
      ? db.prepare("SELECT 1 AS active FROM participant_feed_outbox WHERE event_id=? AND state='processing' LIMIT 1").get(key)
      : db.prepare("SELECT 1 AS active FROM discord_publication_outbox WHERE publication_id=? AND (state='processing' OR delivery_uncertain=1) LIMIT 1").get(key);
    if (active) throw Object.assign(new Error('Publication destination has an active delivery.'), { code: 'publication_destination_busy' });
  }
  function configureFeedTarget({ eventId: event, endpoint, enabled = true, now = new Date().toISOString(), onConfigured } = {}) {
    const id = eventId(event); const url = validateFeedEndpoint(endpoint);
    const at = timestamp(now, 'Configuration time');
    if (onConfigured !== undefined && typeof onConfigured !== 'function') throw new Error('Publication configuration audit callback is invalid.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = feedTargetByEvent.get(id) || null;
      const identityChanged = Boolean(previous && previous.endpoint !== url);
      const configurationChanged = Boolean(previous && (identityChanged || Boolean(previous.enabled) !== Boolean(enabled)));
      if (configurationChanged) assertDestinationIdle('feed', id);
      const sharedVersion = configurationChanged ? nextPublicationRevision(db, id) : Math.max(1, publicationRevisionHighWater(db, id));
      db.prepare(`INSERT INTO participant_feed_targets (event_id, endpoint, enabled, source_version, published_version, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, ?, ?, ?)
        ON CONFLICT(event_id) DO UPDATE SET endpoint=excluded.endpoint, enabled=excluded.enabled,
          source_version=MAX(participant_feed_targets.source_version,excluded.source_version), status=CASE WHEN excluded.enabled=1 THEN 'pending' ELSE 'disabled' END,
          updated_at=excluded.updated_at,
          destination_revision_floor=CASE WHEN participant_feed_targets.endpoint<>excluded.endpoint OR participant_feed_targets.enabled<>excluded.enabled THEN excluded.source_version ELSE participant_feed_targets.destination_revision_floor END,
          published_version=CASE WHEN participant_feed_targets.endpoint<>excluded.endpoint THEN 0 ELSE participant_feed_targets.published_version END,
          last_published_at=CASE WHEN participant_feed_targets.endpoint<>excluded.endpoint THEN NULL ELSE participant_feed_targets.last_published_at END,
          last_error_code=CASE WHEN participant_feed_targets.endpoint<>excluded.endpoint OR participant_feed_targets.enabled<>excluded.enabled THEN NULL ELSE participant_feed_targets.last_error_code END
        `).run(id, url, enabled ? 1 : 0, sharedVersion, enabled ? 'pending' : 'disabled', at, at);
      const target = db.prepare('SELECT source_version FROM participant_feed_targets WHERE event_id=?').get(id);
      if (enabled) enqueueFeedInTransaction({ eventId: id, sourceVersion: target.source_version, now: at });
      else db.prepare("UPDATE participant_feed_outbox SET state='superseded',completed_at=? WHERE event_id=? AND state IN ('queued','retry')").run(at,id);
      const configured = Object.freeze({ eventId: id, endpoint: url, enabled: Boolean(enabled), sourceVersion: target.source_version });
      recordConfigurationAudit(onConfigured, { before: previous, after: configured });
      db.exec('COMMIT');
      return configured;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function enqueueFeedInTransaction({ eventId: event, sourceVersion, now }) {
    db.prepare("UPDATE participant_feed_outbox SET state='superseded', completed_at=? WHERE event_id=? AND source_version<>? AND state IN ('queued','retry')").run(now, event,sourceVersion);
    db.prepare("UPDATE participant_feed_outbox SET state='queued',attempt_count=0,next_attempt_at=?,created_at=?,completed_at=NULL,redacted_error_code=NULL,projection_sha256=NULL WHERE event_id=? AND source_version=? AND state<>'processing' AND payload_sha256 IS NULL")
      .run(now, now, event, sourceVersion);
    db.prepare(`INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id,event_id,source_version,idempotency_key,state,attempt_count,next_attempt_at,created_at)
      SELECT ?,?,?,?, 'queued',0,?,? WHERE NOT EXISTS (SELECT 1 FROM participant_feed_outbox WHERE event_id=? AND source_version=?)`).run('feed_' + cryptoId(), event, sourceVersion, event + ':' + sourceVersion, now, now,event,sourceVersion);
  }
  function enqueueFeed({ eventId: event, now = new Date().toISOString() } = {}) {
    const id = eventId(event); const at = timestamp(now, 'Queue time');
    const target = db.prepare('SELECT source_version, enabled FROM participant_feed_targets WHERE event_id=?').get(id);
    if (!target?.enabled) return false;
    db.exec('BEGIN IMMEDIATE');
    try { enqueueFeedInTransaction({ eventId: id, sourceVersion: target.source_version, now: at }); db.exec('COMMIT'); return true; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function claimNextFeedJob({ now = new Date().toISOString() } = {}) {
    const at = timestamp(now, 'Claim time');
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT o.feed_job_id,o.event_id,o.source_version,o.idempotency_key,o.attempt_count,o.created_at,t.endpoint,
        (SELECT trace_id FROM publication_traces WHERE destination='feed' AND job_id=o.feed_job_id) AS trace_id
        FROM participant_feed_outbox o JOIN participant_feed_targets t ON t.event_id=o.event_id
        WHERE o.state IN ('queued','retry') AND o.next_attempt_at<=? AND t.enabled=1 AND o.source_version>=t.destination_revision_floor
          AND NOT EXISTS (SELECT 1 FROM participant_feed_outbox active WHERE active.event_id=o.event_id AND active.state='processing')
        ORDER BY o.next_attempt_at,o.created_at,o.feed_job_id LIMIT 1`).get(at);
      if (!row) { db.exec('COMMIT'); return null; }
      const claimToken = cryptoId();
      const claimed = db.prepare("UPDATE participant_feed_outbox SET state='processing',attempt_count=attempt_count+1,claim_token=? WHERE feed_job_id=? AND state IN ('queued','retry')").run(claimToken,row.feed_job_id);
      if (claimed.changes !== 1) throw new Error('Publication claim could not be acquired.');
      db.exec('COMMIT');
      return Object.freeze({ jobId: row.feed_job_id, claimToken, traceId: row.trace_id || row.feed_job_id, eventId: row.event_id, sourceVersion: row.source_version, idempotencyKey: row.idempotency_key, attemptCount: row.attempt_count + 1, createdAt: row.created_at, endpoint: row.endpoint });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function finishFeedJob({ jobId, claimToken, status, sha256 = null, errorCode = null, now = new Date().toISOString() } = {}) {
    if (!ID.test(jobId || '') || !['sent','stale','retry','failed'].includes(status)) throw new Error('Feed job outcome is invalid.');
    if (sha256 !== null && !SHA256.test(sha256)) throw new Error('Feed snapshot hash is invalid.');
    const at = timestamp(now, 'Feed completion time');
    if (typeof claimToken !== 'string' || !/^[a-f0-9]{32}$/.test(claimToken)) throw new Error('Publication claim token is invalid.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT event_id,source_version,attempt_count,state,claim_token,payload_bytes,payload_sha256,payload_identity,payload_expires_at,payload_retired_at FROM participant_feed_outbox WHERE feed_job_id=?').get(jobId);
      if (!row) throw new Error('Feed job was not found.');
      if (row.state !== 'processing' || row.claim_token !== claimToken) {
        db.exec('COMMIT');
        return false;
      }
      if(status==='sent') assertPreparedPublicationAcknowledgement('feed',row,sha256);
      if (status === 'retry' && row.attempt_count < 8) {
        const delay = Math.min(300000, 1000 * (2 ** Math.min(row.attempt_count - 1, 8)));
        db.prepare("UPDATE participant_feed_outbox SET state='retry',claim_token=NULL,next_attempt_at=?,redacted_error_code=? WHERE feed_job_id=?").run(new Date(Date.parse(at) + delay).toISOString(), errorCode || 'feed_unavailable', jobId);
        db.prepare("UPDATE participant_feed_targets SET status='failed',last_error_code=?,updated_at=? WHERE event_id=? AND enabled=1 AND source_version=?").run(errorCode || 'feed_unavailable', at, row.event_id, row.source_version);
      } else if (status === 'retry') {
        db.prepare("UPDATE participant_feed_outbox SET state='failed',claim_token=NULL,completed_at=?,redacted_error_code=? WHERE feed_job_id=?").run(at, errorCode || 'retry_limit_reached', jobId);
        db.prepare("UPDATE participant_feed_targets SET status='failed',last_error_code=?,updated_at=? WHERE event_id=? AND enabled=1 AND source_version=?").run(errorCode || 'retry_limit_reached', at, row.event_id, row.source_version);
      } else {
        const state = status === 'sent' ? 'sent' : status === 'stale' ? 'superseded' : 'failed';
        db.prepare('UPDATE participant_feed_outbox SET state=?,claim_token=NULL,completed_at=?,projection_sha256=?,redacted_error_code=? WHERE feed_job_id=?')
          .run(state, at, sha256, errorCode, jobId);
        if (status === 'sent') db.prepare("UPDATE participant_feed_targets SET published_version=?,status=CASE WHEN enabled=1 AND source_version=? THEN 'published' ELSE status END,last_published_at=?,last_error_code=CASE WHEN enabled=1 AND source_version=? THEN NULL ELSE last_error_code END,updated_at=CASE WHEN enabled=1 AND source_version=? THEN ? ELSE updated_at END WHERE event_id=? AND published_version<=? AND source_version>=? AND destination_revision_floor<=?")
          .run(row.source_version, row.source_version, at, row.source_version, row.source_version, at, row.event_id, row.source_version, row.source_version,row.source_version);
        else if (status === 'failed') db.prepare("UPDATE participant_feed_targets SET status='failed',last_error_code=?,updated_at=? WHERE event_id=? AND enabled=1 AND source_version=?").run(errorCode || 'feed_rejected', at, row.event_id, row.source_version);
      }
      db.exec('COMMIT');
      return true;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function configureDiscordPublication({ publicationId, eventId: event, channelId, purpose = 'participant_hub', visibility = 'public', enabled = true, enqueueInitial = true, now = new Date().toISOString(), onConfigured } = {}) {
    const pubId = required(publicationId, 'Publication ID'); if (!ID.test(pubId)) throw new Error('Publication ID is invalid.');
    const eventKey = eventId(event); const channel = required(channelId, 'Discord channel ID');
    if (!DISCORD_ID.test(channel)) throw new Error('Discord channel ID is invalid.');
    if (!['participant_hub','status','standings','schedule','announcement','admin_operations'].includes(purpose)) throw new Error('Discord publication purpose is invalid.');
    if (!['public','administrator'].includes(visibility)) throw new Error('Discord publication visibility is invalid.');
    if (purpose === 'admin_operations' && visibility !== 'administrator') throw new Error('Administrator operations publication must be private.');
    const at = timestamp(now, 'Configuration time');
    if (onConfigured !== undefined && typeof onConfigured !== 'function') throw new Error('Publication configuration audit callback is invalid.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = db.prepare('SELECT publication_id,event_id,channel_id,purpose,visibility,enabled,source_version,published_version,status,last_published_at,updated_at FROM discord_publications WHERE event_id=? AND channel_id=? AND purpose=?').get(eventKey,channel,purpose) || null;
      const identityChanged = Boolean(previous && previous.visibility !== visibility);
      const configurationChanged = Boolean(previous && (identityChanged || Boolean(previous.enabled) !== Boolean(enabled)));
      if (configurationChanged) assertDestinationIdle('discord', previous.publication_id);
      const sharedVersion = configurationChanged ? nextPublicationRevision(db, eventKey) : Math.max(1, publicationRevisionHighWater(db, eventKey));
      db.prepare(`INSERT INTO discord_publications (publication_id,event_id,channel_id,purpose,visibility,enabled,source_version,published_version,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,0,?,?,?) ON CONFLICT(event_id,channel_id,purpose) DO UPDATE SET visibility=excluded.visibility,enabled=excluded.enabled,
        source_version=MAX(discord_publications.source_version,excluded.source_version),status=CASE WHEN excluded.enabled=1 THEN 'pending' ELSE 'disabled' END,updated_at=excluded.updated_at,
        destination_revision_floor=CASE WHEN discord_publications.visibility<>excluded.visibility OR discord_publications.enabled<>excluded.enabled THEN excluded.source_version ELSE discord_publications.destination_revision_floor END,
        message_id=CASE WHEN discord_publications.visibility<>excluded.visibility THEN NULL ELSE discord_publications.message_id END,
        content_sha256=CASE WHEN discord_publications.visibility<>excluded.visibility THEN NULL ELSE discord_publications.content_sha256 END,
        published_version=CASE WHEN discord_publications.visibility<>excluded.visibility THEN 0 ELSE discord_publications.published_version END,
        last_published_at=CASE WHEN discord_publications.visibility<>excluded.visibility THEN NULL ELSE discord_publications.last_published_at END,
        last_error_code=CASE WHEN discord_publications.visibility<>excluded.visibility OR discord_publications.enabled<>excluded.enabled THEN NULL ELSE discord_publications.last_error_code END`)
        .run(pubId,eventKey,channel,purpose,visibility,enabled?1:0,sharedVersion,enabled?'pending':'disabled',at,at);
      const row = db.prepare('SELECT publication_id,source_version FROM discord_publications WHERE event_id=? AND channel_id=? AND purpose=?').get(eventKey,channel,purpose);
      if (enabled && enqueueInitial) enqueueDiscordInTransaction({ publicationId: row.publication_id, eventId: eventKey, sourceVersion: row.source_version, now: at });
      else if (configurationChanged || !enabled) db.prepare("UPDATE discord_publication_outbox SET state='superseded',completed_at=? WHERE publication_id=? AND state IN ('queued','retry')").run(at,row.publication_id);
      const configured = Object.freeze({ publicationId: row.publication_id, eventId: eventKey, channelId: channel,
        purpose, visibility, enabled: Boolean(enabled), sourceVersion: row.source_version });
      recordConfigurationAudit(onConfigured, { before: previous, after: configured });
      db.exec('COMMIT');
      return configured;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function updatePublicationTarget({ eventId: event, targetKey, enabled, reason, feedEndpoint, discordChannelId, purpose, visibility,
    now = new Date().toISOString(), onConfigured } = {}) {
    const eventKey = eventId(event);
    const key = required(targetKey, 'Publication target key');
    if (key !== 'feed' && !ID.test(key)) throw new Error('Publication target key is invalid.');
    if (typeof enabled !== 'boolean') throw new Error('Publication target enabled state is invalid.');
    const why = required(reason, 'Publication configuration reason');
    if (why.length > 500 || /[\u0000-\u001f\u007f]/.test(why)) throw new Error('Publication configuration reason is invalid.');
    const at = timestamp(now, 'Configuration time');
    if (onConfigured !== undefined && typeof onConfigured !== 'function') throw new Error('Publication configuration audit callback is invalid.');
    db.exec('BEGIN IMMEDIATE');
    try {
      let before; let after;
      if (key === 'feed') {
        if (discordChannelId !== undefined || purpose !== undefined || visibility !== undefined) throw new Error('Discord publication options cannot update the feed target.');
        before = feedTargetByEvent.get(eventKey) || null;
        if (!before) throw new Error('Publication target was not found.');
        const endpoint = feedEndpoint === undefined ? before.endpoint : validateFeedEndpoint(feedEndpoint);
        const identityChanged = endpoint !== before.endpoint;
        const configurationChanged = identityChanged || Boolean(before.enabled) !== enabled;
        if (configurationChanged) assertDestinationIdle('feed', eventKey);
        const sourceVersion = configurationChanged ? nextPublicationRevision(db,eventKey) : before.source_version;
        db.prepare(`UPDATE participant_feed_targets SET endpoint=?,enabled=?,status=?,last_error_code=NULL,updated_at=?,source_version=?,
          destination_revision_floor=CASE WHEN ? THEN ? ELSE destination_revision_floor END,
          published_version=CASE WHEN ? THEN 0 ELSE published_version END,
          last_published_at=CASE WHEN ? THEN NULL ELSE last_published_at END WHERE event_id=?`)
          .run(endpoint, enabled ? 1 : 0, enabled ? 'pending' : 'disabled', at, sourceVersion,+configurationChanged,sourceVersion,+identityChanged,+identityChanged,eventKey);
        if (enabled) enqueueFeedInTransaction({ eventId: eventKey, sourceVersion, now: at });
        else db.prepare("UPDATE participant_feed_outbox SET state='superseded',completed_at=? WHERE event_id=? AND state IN ('queued','retry')").run(at, eventKey);
        after = Object.freeze({ targetKey: 'feed', destination: 'participant_feed', endpoint, enabled,
          status: enabled ? 'pending' : 'disabled', sourceVersion });
      } else {
        if (feedEndpoint !== undefined) throw new Error('Feed endpoint cannot update a Discord publication target.');
        before = db.prepare('SELECT publication_id,event_id,channel_id,purpose,visibility,enabled,source_version,published_version,status,last_published_at,updated_at FROM discord_publications WHERE event_id=? AND publication_id=?').get(eventKey, key) || null;
        if (!before) throw new Error('Publication target was not found.');
        const channel = discordChannelId === undefined ? before.channel_id : required(discordChannelId, 'Discord channel ID');
        if (!DISCORD_ID.test(channel)) throw new Error('Discord channel ID is invalid.');
        const nextPurpose = purpose === undefined ? before.purpose : purpose;
        const nextVisibility = visibility === undefined ? before.visibility : visibility;
        if (!['participant_hub','status','standings','schedule','announcement','admin_operations'].includes(nextPurpose)) throw new Error('Discord publication purpose is invalid.');
        if (!['public','administrator'].includes(nextVisibility)) throw new Error('Discord publication visibility is invalid.');
        if (nextPurpose === 'admin_operations' && nextVisibility !== 'administrator') throw new Error('Administrator operations publication must be private.');
        const collision = db.prepare('SELECT publication_id FROM discord_publications WHERE event_id=? AND channel_id=? AND purpose=? AND publication_id<>?').get(eventKey, channel, nextPurpose, key);
        if (collision) throw new Error('Publication target configuration conflicts with another destination.');
        const identityChanged = channel !== before.channel_id || nextPurpose !== before.purpose || nextVisibility !== before.visibility;
        const configurationChanged = identityChanged || Boolean(before.enabled) !== enabled;
        if (configurationChanged) assertDestinationIdle('discord', key);
        const sourceVersion = configurationChanged ? nextPublicationRevision(db,eventKey) : before.source_version;
        db.prepare(`UPDATE discord_publications SET channel_id=?,purpose=?,visibility=?,enabled=?,status=?,last_error_code=NULL,updated_at=?,source_version=?,
          destination_revision_floor=CASE WHEN ? THEN ? ELSE destination_revision_floor END,
          message_id=CASE WHEN ? THEN NULL ELSE message_id END,
          content_sha256=CASE WHEN ? THEN NULL ELSE content_sha256 END,
          published_version=CASE WHEN ? THEN 0 ELSE published_version END,
          last_published_at=CASE WHEN ? THEN NULL ELSE last_published_at END WHERE event_id=? AND publication_id=?`)
          .run(channel, nextPurpose, nextVisibility, enabled ? 1 : 0, enabled ? 'pending' : 'disabled', at, sourceVersion,+configurationChanged,sourceVersion,
            +identityChanged,+identityChanged,+identityChanged,+identityChanged,eventKey,key);
        if (enabled) enqueueDiscordInTransaction({ publicationId: key, eventId: eventKey, sourceVersion, now: at });
        else db.prepare("UPDATE discord_publication_outbox SET state='superseded',completed_at=? WHERE publication_id=? AND state IN ('queued','retry')").run(at, key);
        after = Object.freeze({ targetKey: key, publicationId: key, destination: 'discord', channelId: channel,
          purpose: nextPurpose, visibility: nextVisibility, enabled, status: enabled ? 'pending' : 'disabled', sourceVersion });
      }
      recordConfigurationAudit(onConfigured, { before, after });
      db.exec('COMMIT');
      return Object.freeze({ targetKey: after.targetKey, destination: after.destination, purpose: after.purpose ?? null,
        visibility: after.visibility ?? null, enabled: after.enabled, status: after.status, sourceVersion: after.sourceVersion });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function enqueueDiscordInTransaction({ publicationId, eventId: event, sourceVersion, now }) {
    db.prepare("UPDATE discord_publication_outbox SET state='superseded',completed_at=? WHERE publication_id=? AND source_version<>? AND state IN ('queued','retry')").run(now, publicationId,sourceVersion);
    db.prepare("UPDATE discord_publication_outbox SET state='queued',attempt_count=0,next_attempt_at=?,created_at=?,completed_at=NULL,redacted_error_code=NULL,projection_sha256=NULL WHERE publication_id=? AND source_version=? AND state<>'processing' AND delivery_uncertain=0 AND payload_sha256 IS NULL")
      .run(now,now,publicationId,sourceVersion);
    db.prepare(`INSERT OR IGNORE INTO discord_publication_outbox (outbox_id,publication_id,event_id,source_version,idempotency_key,state,attempt_count,next_attempt_at,created_at)
      SELECT ?,?,?,?,?,'queued',0,?,? WHERE NOT EXISTS (SELECT 1 FROM discord_publication_outbox WHERE publication_id=? AND source_version=?)`).run('discord_' + cryptoId(),publicationId,event,sourceVersion,publicationId+':'+sourceVersion,now,now,publicationId,sourceVersion);
  }
  function recoverInterrupted({ now = new Date().toISOString() } = {}) {
    const at = timestamp(now, 'Recovery time');
    db.exec('BEGIN IMMEDIATE');
    try {
      const feed = db.prepare("UPDATE participant_feed_outbox SET state='retry',claim_token=NULL,next_attempt_at=?,redacted_error_code='process_interrupted' WHERE state='processing'").run(at).changes;
      const discord = db.prepare("UPDATE discord_publication_outbox SET state='retry',claim_token=NULL,next_attempt_at=?,redacted_error_code='process_interrupted',reconcile_requested=CASE WHEN delivery_uncertain=1 AND attempt_count>=8 THEN 1 ELSE reconcile_requested END WHERE state='processing'").run(at).changes;
      db.exec('COMMIT');
      return Object.freeze({ feed, discord });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function claimNextDiscordPublication({ now = new Date().toISOString() } = {}) {
    const at = timestamp(now, 'Claim time');
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT o.outbox_id,o.publication_id,o.event_id,o.source_version,o.attempt_count,o.created_at,o.redacted_error_code,
        (SELECT trace_id FROM publication_traces WHERE destination='discord' AND job_id=o.outbox_id) AS trace_id,
        p.channel_id,p.message_id,p.purpose,p.visibility,o.delivery_uncertain,o.delivery_message_id FROM discord_publication_outbox o
        JOIN discord_publications p ON p.publication_id=o.publication_id
        WHERE o.next_attempt_at<=? AND p.enabled=1 AND o.source_version>=p.destination_revision_floor
          AND NOT EXISTS (SELECT 1 FROM discord_publication_outbox active WHERE active.publication_id=o.publication_id AND active.state='processing')
          AND (
            (o.delivery_uncertain=0 AND o.state IN ('queued','retry') AND o.source_version=p.source_version
              AND NOT EXISTS (SELECT 1 FROM discord_publication_outbox blocked WHERE blocked.publication_id=o.publication_id AND blocked.delivery_uncertain=1))
            OR (o.delivery_uncertain=1 AND o.payload_bytes IS NOT NULL AND ((o.state IN ('retry','superseded') AND o.attempt_count<8) OR (o.reconcile_requested=1 AND o.state IN ('failed','retry','superseded'))))
          )
        ORDER BY o.delivery_uncertain DESC,o.next_attempt_at,o.created_at,o.outbox_id LIMIT 1`).get(at);
      if (!row) { db.exec('COMMIT'); return null; }
      const claimToken = cryptoId();
      const claimed = db.prepare("UPDATE discord_publication_outbox SET state='processing',attempt_count=attempt_count+1,claim_token=?,reconcile_requested=0 WHERE outbox_id=? AND state IN ('queued','retry','superseded','failed')").run(claimToken,row.outbox_id);
      if (claimed.changes !== 1) throw new Error('Publication claim could not be acquired.');
      db.exec('COMMIT');
      return Object.freeze({ outboxId: row.outbox_id, claimToken, traceId: row.trace_id || row.outbox_id, publicationId: row.publication_id, eventId: row.event_id, sourceVersion: row.source_version,
        attemptCount: row.attempt_count+1, createdAt: row.created_at, channelId: row.channel_id, messageId: row.delivery_uncertain ? row.delivery_message_id : row.message_id,
        purpose: row.purpose, visibility: row.visibility, interrupted: row.delivery_uncertain===1 });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  // Persist the possibility of a remote mutation BEFORE calling transport.
  // This flag survives ordinary legacy supersession triggers and process recovery.
  function markDiscordDeliveryStarted({outboxId,claimToken,sha256,messageId=null}={}) {
    if (!ID.test(outboxId||'') || !/^[a-f0-9]{32}$/.test(claimToken||'') || !SHA256.test(sha256||'') ||
        (messageId!==null && !DISCORD_ID.test(messageId))) throw new Error('Discord delivery intent is invalid.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const changed=db.prepare(`UPDATE discord_publication_outbox SET delivery_uncertain=1,delivery_message_id=?
        WHERE outbox_id=? AND state='processing' AND claim_token=? AND delivery_uncertain=0
          AND payload_bytes IS NOT NULL AND payload_sha256=?
          AND EXISTS (SELECT 1 FROM discord_publications p WHERE p.publication_id=discord_publication_outbox.publication_id
            AND p.event_id=discord_publication_outbox.event_id AND p.enabled=1
            AND p.source_version=discord_publication_outbox.source_version AND p.message_id IS ?)`)
        .run(messageId,outboxId,claimToken,sha256,messageId).changes;
      if (changed!==1) throw Object.assign(new Error('Discord delivery intent lost its claim or destination.'),{code:'stale_projection_version'});
      db.exec('COMMIT');
    } catch(error) {db.exec('ROLLBACK');throw error;}
  }

  // Reconciliation observes the original prepared content, never rebuilds or sends it.
  function readDiscordReconciliationPayload({outboxId,claimToken,identity}={}) {
    const row=db.prepare(`SELECT payload_bytes,payload_sha256,payload_identity FROM discord_publication_outbox
      WHERE outbox_id=? AND state='processing' AND claim_token=? AND delivery_uncertain=1`).get(outboxId,claimToken);
    if (!row || typeof row.payload_bytes!=='string' || !row.payload_bytes.length ||
        Buffer.byteLength(row.payload_bytes,'utf8')>8000 || row.payload_identity!==identity ||
        createHash('sha256').update(row.payload_bytes,'utf8').digest('hex')!==row.payload_sha256) {
      throw Object.assign(new Error('Discord reconciliation payload is unavailable or invalid.'),{code:'discord_publication_receipt_unconfirmed',retryable:false});
    }
    return Object.freeze({bytes:row.payload_bytes,sha256:row.payload_sha256});
  }
  function finishDiscordPublication({ outboxId, claimToken, status, messageId = null, sha256 = null, errorCode = null,
    rejected = false, retryAfterMs = 0, now = new Date().toISOString() } = {}) {
    if (!ID.test(outboxId || '') || !['sent','retry','failed','stale'].includes(status)) throw new Error('Discord publication outcome is invalid.');
    if (messageId !== null && !DISCORD_ID.test(messageId)) throw new Error('Discord message ID is invalid.');
    if (sha256 !== null && !SHA256.test(sha256)) throw new Error('Discord content hash is invalid.');
    const at = timestamp(now, 'Discord publication time');
    if (typeof claimToken !== 'string' || !/^[a-f0-9]{32}$/.test(claimToken)) throw new Error('Publication claim token is invalid.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT publication_id,event_id,source_version,attempt_count,state,claim_token,payload_bytes,payload_sha256,payload_identity,payload_expires_at,payload_retired_at,delivery_uncertain,delivery_message_id FROM discord_publication_outbox WHERE outbox_id=?').get(outboxId);
      if (!row) throw new Error('Discord publication job was not found.');
      if (row.state !== 'processing' || row.claim_token !== claimToken) {
        db.exec('COMMIT');
        return false;
      }
      if(status==='sent') assertPreparedPublicationAcknowledgement('discord',row,sha256,messageId);
      if (rejected) {
        if (rejected!==true || !row.delivery_uncertain || !['failed','retry'].includes(status) ||
            !['discord_credential_rejected','discord_permission_denied','discord_destination_missing',
              'discord_rate_limited','discord_unavailable'].includes(errorCode)) throw new Error('Invalid Discord rejection.');
        db.prepare(`UPDATE discord_publication_outbox SET delivery_uncertain=0,delivery_message_id=NULL
          WHERE outbox_id=? AND claim_token=?`).run(outboxId,claimToken);
      }
      if (status === 'retry' && row.attempt_count < 8) {
        const delay = Math.max(Number.isFinite(retryAfterMs)?Math.min(86400000,retryAfterMs):0,
          Math.min(300000,1000*(2**Math.min(row.attempt_count-1,8))));
        db.prepare("UPDATE discord_publication_outbox SET state='retry',claim_token=NULL,next_attempt_at=?,redacted_error_code=? WHERE outbox_id=?").run(new Date(Date.parse(at)+delay).toISOString(),errorCode||'discord_unavailable',outboxId);
        db.prepare("UPDATE discord_publications SET status='failed',last_error_code=?,updated_at=? WHERE publication_id=? AND enabled=1 AND source_version=?").run(errorCode||'discord_unavailable',at,row.publication_id,row.source_version);
      } else if (status === 'retry') {
        db.prepare("UPDATE discord_publication_outbox SET state='failed',claim_token=NULL,completed_at=?,redacted_error_code=? WHERE outbox_id=?").run(at,errorCode||'retry_limit_reached',outboxId);
        db.prepare("UPDATE discord_publications SET status='failed',last_error_code=?,updated_at=? WHERE publication_id=? AND enabled=1 AND source_version=?").run(errorCode||'retry_limit_reached',at,row.publication_id,row.source_version);
      } else {
        const state = status==='sent'?'sent':status==='stale'?'superseded':'failed';
        db.prepare('UPDATE discord_publication_outbox SET state=?,claim_token=NULL,completed_at=?,projection_sha256=?,redacted_error_code=?,delivery_uncertain=CASE WHEN ? THEN 0 ELSE delivery_uncertain END WHERE outbox_id=?').run(state,at,sha256,errorCode,+(status==='sent'),outboxId);
        if (status==='sent') db.prepare("UPDATE discord_publications SET message_id=COALESCE(?,message_id),published_version=?,content_sha256=?,status=CASE WHEN enabled=1 AND source_version=? THEN 'published' ELSE status END,last_published_at=?,last_error_code=CASE WHEN enabled=1 AND source_version=? THEN NULL ELSE last_error_code END,updated_at=CASE WHEN enabled=1 AND source_version=? THEN ? ELSE updated_at END WHERE publication_id=? AND published_version<=? AND source_version>=? AND destination_revision_floor<=?")
          .run(messageId,row.source_version,sha256,row.source_version,at,row.source_version,row.source_version,at,row.publication_id,row.source_version,row.source_version,row.source_version);
        else if (status==='failed') db.prepare("UPDATE discord_publications SET status='failed',last_error_code=?,updated_at=? WHERE publication_id=? AND enabled=1 AND source_version=?").run(errorCode||'discord_rejected',at,row.publication_id,row.source_version);
      }
      db.exec('COMMIT');
      return true;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function listDiscordReconciliationHolds({eventId:event}={}) {
    return Object.freeze(db.prepare(`SELECT o.outbox_id AS outboxId,o.publication_id AS publicationId,o.source_version AS sourceVersion,
      o.state,o.attempt_count AS attemptCount,o.payload_sha256 AS sha256,o.reconcile_requested AS requested,
      p.purpose,o.redacted_error_code AS delivery_error,
      CASE WHEN o.payload_bytes IS NOT NULL AND o.claim_token IS NULL AND p.enabled=1 AND o.source_version>=p.destination_revision_floor
       AND o.state IN ('failed','retry','superseded') AND o.reconcile_requested=0 THEN 1 ELSE 0 END AS canRequest
      FROM discord_publication_outbox o JOIN discord_publications p ON p.publication_id=o.publication_id AND p.event_id=o.event_id
      WHERE o.event_id=? AND o.delivery_uncertain=1 ORDER BY o.created_at,o.outbox_id LIMIT 100`).all(eventId(event)).map(
      ({delivery_error,...row})=>Object.freeze({...row,...deliveryIssue(delivery_error),
        requested:Boolean(row.requested),canRequest:Boolean(row.canRequest)})));
  }

  function requestDiscordReconciliation({eventId:event,outboxId,expectedSha256,reason,now=new Date().toISOString(),onRequested}={}) {
    const id=eventId(event),at=timestamp(now,'Reconciliation request time');
    if(!ID.test(outboxId||'')||!SHA256.test(expectedSha256||'')||typeof onRequested!=='function')throw new Error('Invalid reconciliation request.');
    const explanation=required(reason,'Reconciliation reason');
    if(/[\u0000-\u001f\u007f]/.test(explanation))throw new Error('Invalid reconciliation reason.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const row=db.prepare(`SELECT o.publication_id,o.source_version FROM discord_publication_outbox o
       JOIN discord_publications p ON p.publication_id=o.publication_id AND p.event_id=o.event_id
       WHERE o.outbox_id=? AND o.event_id=? AND o.delivery_uncertain=1 AND o.payload_bytes IS NOT NULL AND o.payload_sha256=?
       AND o.claim_token IS NULL AND o.state IN ('failed','retry','superseded') AND o.reconcile_requested=0
       AND p.enabled=1 AND o.source_version>=p.destination_revision_floor
       AND NOT EXISTS (SELECT 1 FROM discord_publication_outbox active WHERE active.publication_id=o.publication_id AND active.state='processing')`).get(outboxId,id,expectedSha256);
      if(!row)throw Object.assign(new Error('Reconciliation request is no longer applicable.'),{code:'publication_reconciliation_conflict'});
      const changed=db.prepare('UPDATE discord_publication_outbox SET reconcile_requested=1,next_attempt_at=? WHERE outbox_id=? AND delivery_uncertain=1 AND reconcile_requested=0 AND claim_token IS NULL').run(at,outboxId).changes;
      if(changed!==1)throw Object.assign(new Error('Reconciliation request lost ownership.'),{code:'publication_reconciliation_conflict'});
      const receipt=Object.freeze({eventId:id,outboxId,publicationId:row.publication_id,sourceVersion:row.source_version,sha256:expectedSha256,reason:explanation,requestedAt:at,observationOnly:true});
      const audit=onRequested(receipt);
      if(audit&&typeof audit.then==='function')throw new Error('Reconciliation audit must be synchronous.');
      db.exec('COMMIT');return receipt;
    }catch(error){db.exec('ROLLBACK');throw error;}
  }

  function retirePublicationPayloads({now=new Date().toISOString(),discordCompletedBefore,onRetired}={}) {
    const at=timestamp(now,'Payload retirement time'),ms=Date.parse(at);
    const cutoff=discordCompletedBefore===undefined ? null : timestamp(discordCompletedBefore,'Discord retirement cutoff');
    if (cutoff!==null && (cutoff>at || typeof onRetired!=='function')) throw new Error('Discord retirement requires an explicit past cutoff and synchronous audit.');
    if (onRetired!==undefined && typeof onRetired!=='function') throw new Error('Payload retirement audit is invalid.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const feed=db.prepare("UPDATE participant_feed_outbox SET payload_bytes=NULL,payload_retired_at=? WHERE state IN ('sent','failed','superseded') AND claim_token IS NULL AND payload_bytes IS NOT NULL AND payload_expires_at<=?").run(ms,ms).changes;
      const discord=cutoff===null ? 0 : db.prepare("UPDATE discord_publication_outbox SET payload_bytes=NULL,payload_retired_at=? WHERE state IN ('sent','failed','superseded') AND claim_token IS NULL AND delivery_uncertain=0 AND payload_bytes IS NOT NULL AND completed_at<=?").run(ms,cutoff).changes;
      const result=Object.freeze({feed,discord,retiredAt:at,discordCompletedBefore:cutoff});
      if (onRetired) {
        const receipt=onRetired(result);
        if(receipt && typeof receipt.then==='function') throw new Error('Payload retirement audit must be synchronous.');
      }
      db.exec('COMMIT');return result;
    } catch(error) {db.exec('ROLLBACK');throw error;}
  }

  function publicationPreviewToken(id) {
    const feed = db.prepare('SELECT endpoint,source_version FROM participant_feed_targets WHERE event_id=? AND enabled=1').get(id);
    const discord = db.prepare('SELECT publication_id,channel_id,purpose,visibility,source_version FROM discord_publications WHERE event_id=? AND enabled=1 ORDER BY purpose,publication_id').all(id);
    const destinations = {
      eventId: id,
      feed: feed ? { endpoint: feed.endpoint, sourceVersion: feed.source_version } : null,
      discord: discord.map((row) => ({ publicationId: row.publication_id, channelId: row.channel_id,
        purpose: row.purpose, visibility: row.visibility, sourceVersion: row.source_version })),
    };
    return createHash('sha256').update(JSON.stringify(destinations)).digest('hex');
  }

  const feedQueueStatus = db.prepare(`SELECT
    SUM(CASE WHEN state='queued' THEN 1 ELSE 0 END) AS queued,
    SUM(CASE WHEN state='retry' THEN 1 ELSE 0 END) AS retry,
    SUM(CASE WHEN state='processing' THEN 1 ELSE 0 END) AS processing,
    SUM(CASE WHEN state='failed' THEN 1 ELSE 0 END) AS failed,
    SUM(CASE WHEN state='superseded' THEN 1 ELSE 0 END) AS superseded,
    MIN(CASE WHEN state IN ('queued','retry','processing') THEN created_at END) AS oldest_pending_at,
    MIN(CASE WHEN state IN ('queued','retry') THEN next_attempt_at END) AS next_retry_at
    FROM participant_feed_outbox WHERE event_id=?`);
  const discordQueueStatus = db.prepare(`SELECT
    SUM(delivery_uncertain) AS uncertain_deliveries,
    SUM(CASE WHEN state='queued' THEN 1 ELSE 0 END) AS queued,
    SUM(CASE WHEN state='retry' THEN 1 ELSE 0 END) AS retry,
    SUM(CASE WHEN state='processing' THEN 1 ELSE 0 END) AS processing,
    SUM(CASE WHEN state='failed' THEN 1 ELSE 0 END) AS failed,
    SUM(CASE WHEN state='superseded' THEN 1 ELSE 0 END) AS superseded,
    MIN(CASE WHEN state IN ('queued','retry','processing') THEN created_at END) AS oldest_pending_at,
    MIN(CASE WHEN state IN ('queued','retry') THEN next_attempt_at END) AS next_retry_at
    FROM discord_publication_outbox WHERE publication_id=?`);

  function mapQueueStatus(row, { enabled, sourceVersion, publishedVersion, updatedAt, at }) {
    const queued = Number(row.queued || 0); const retry = Number(row.retry || 0); const processing = Number(row.processing || 0);
    const versionLag = Math.max(0, Number(sourceVersion || 0) - Number(publishedVersion || 0));
    const staleSince = enabled && versionLag > 0 ? (row.oldest_pending_at || updatedAt || null) : null;
    const staleAgeSeconds = staleSince ? Math.max(0, Math.floor((Date.parse(at) - Date.parse(staleSince)) / 1000)) : null;
    return Object.freeze({ queueDepth: queued + retry + processing, queued, retry, processing, failed: Number(row.failed || 0),
      superseded: Number(row.superseded || 0), ...(row.uncertain_deliveries ? {uncertainDeliveries:Number(row.uncertain_deliveries)} : {}), versionLag, oldestPendingAt: row.oldest_pending_at || null,
      nextRetryAt: row.next_retry_at || null, staleSince, staleAgeSeconds });
  }

  function deliveryIssue(code) {
    return ['discord_credential_rejected','discord_permission_denied','discord_destination_missing',
      'discord_rate_limited','discord_publication_reconciliation_unavailable','discord_unavailable'].includes(code)
      ? {issue:code} : {};
  }
  function getEventPublicationStatus({ eventId: event, now = new Date().toISOString() } = {}) {
    const id = eventId(event); const at = timestamp(now, 'Publication status time');
    const feed = db.prepare('SELECT enabled,status,source_version,published_version,last_published_at,updated_at FROM participant_feed_targets WHERE event_id=?').get(id);
    const discord = db.prepare('SELECT publication_id,purpose,visibility,enabled,status,source_version,published_version,last_published_at,updated_at,last_error_code FROM discord_publications WHERE event_id=? ORDER BY purpose,publication_id').all(id);
    const feedQueue = feed ? mapQueueStatus(feedQueueStatus.get(id), { enabled: Boolean(feed.enabled), sourceVersion: feed.source_version,
      publishedVersion: feed.published_version, updatedAt: feed.updated_at, at }) : null;
    return Object.freeze({
      eventId: id,
      previewToken: publicationPreviewToken(id),
      reconciliationHolds: listDiscordReconciliationHolds({eventId:id}),
      feed: feed ? Object.freeze({ enabled: Boolean(feed.enabled), status: feed.status, sourceVersion: feed.source_version,
        publishedVersion: feed.published_version, lastPublishedAt: feed.last_published_at, queue: feedQueue }) : null,
      discord: Object.freeze(discord.map((row) => Object.freeze({ purpose: row.purpose, visibility: row.visibility,
        ...deliveryIssue(row.last_error_code),
        enabled: Boolean(row.enabled), status: row.status, sourceVersion: row.source_version,
        publishedVersion: row.published_version, lastPublishedAt: row.last_published_at,
        queue: mapQueueStatus(discordQueueStatus.get(row.publication_id), { enabled: Boolean(row.enabled), sourceVersion: row.source_version,
          publishedVersion: row.published_version, updatedAt: row.updated_at, at }) }))),
    });
  }

  function queueEventRefresh({ eventId: event, now = new Date().toISOString(), expectedPreviewToken, getCurrentProjectionSha256, onQueued,
      insideTransaction=false, includeFeed=true, includeDiscord=true, publicOnly=false } = {}) {
    const id = eventId(event);
    const at = timestamp(now, 'Publication refresh time');
    if (onQueued !== undefined && typeof onQueued !== 'function') throw new Error('Publication refresh callback is invalid.');
    if (expectedPreviewToken !== undefined && (!SHA256.test(expectedPreviewToken) || typeof getCurrentProjectionSha256 !== 'function')) throw new Error('Publication preview token is invalid.');
    if (getCurrentProjectionSha256 !== undefined && typeof getCurrentProjectionSha256 !== 'function') throw new Error('Publication projection callback is invalid.');
    if(insideTransaction && !db.isTransaction)throw new Error('Publication refresh requires a transaction.');
    if(!insideTransaction)db.exec('BEGIN IMMEDIATE');
    try {
      if (expectedPreviewToken !== undefined) {
        const projectionSha256 = getCurrentProjectionSha256();
        if (projectionSha256 && typeof projectionSha256.then === 'function') throw new Error('Publication projection callback must be synchronous.');
        const currentDestinationPreviewToken = publicationPreviewToken(id);
        const currentRefreshToken = createPublicationRefreshToken({ destinationPreviewToken: currentDestinationPreviewToken, projectionSha256 });
        if (!SHA256.test(projectionSha256 || '') || currentRefreshToken !== expectedPreviewToken) throw new Error('publication_preview_stale');
      }
      const feed = includeFeed && db.prepare('SELECT source_version FROM participant_feed_targets WHERE event_id=? AND enabled=1').get(id);
      const discord = includeDiscord ? db.prepare(`SELECT publication_id,source_version FROM discord_publications
        WHERE event_id=? AND enabled=1 AND (?=0 OR visibility='public')`).all(id,publicOnly?1:0) : [];
      if (!feed && discord.length === 0) {
        if(!insideTransaction)db.exec('COMMIT');
        return Object.freeze({ eventId: id, queued: false, sourceVersion: null, feedJobs: 0, discordJobs: 0 });
      }
      const sourceVersion = nextPublicationRevision(db, id);
      let feedJobs = 0;
      if (feed) {
        db.prepare("UPDATE participant_feed_outbox SET state='superseded',completed_at=? WHERE event_id=? AND state IN ('queued','retry')").run(at, id);
        db.prepare("UPDATE participant_feed_targets SET source_version=?,status='pending',last_error_code=NULL,updated_at=? WHERE event_id=? AND enabled=1").run(sourceVersion, at, id);
        db.prepare(`INSERT INTO participant_feed_outbox (feed_job_id,event_id,source_version,idempotency_key,state,attempt_count,next_attempt_at,created_at)
          VALUES (?,?,?,?, 'queued',0,?,?)`).run('feed_' + cryptoId(), id, sourceVersion, id + ':' + sourceVersion, at, at);
        feedJobs = 1;
      }
      for (const row of discord) {
        db.prepare("UPDATE discord_publication_outbox SET state='superseded',completed_at=? WHERE publication_id=? AND state IN ('queued','retry')").run(at, row.publication_id);
        db.prepare("UPDATE discord_publications SET source_version=?,status='pending',last_error_code=NULL,updated_at=? WHERE publication_id=? AND enabled=1").run(sourceVersion, at, row.publication_id);
        db.prepare(`INSERT INTO discord_publication_outbox (outbox_id,publication_id,event_id,source_version,idempotency_key,state,attempt_count,next_attempt_at,created_at)
          VALUES (?,?,?,?,?,'queued',0,?,?)`).run('discord_' + cryptoId(), row.publication_id, id, sourceVersion,
            row.publication_id + ':' + sourceVersion, at, at);
      }
      const result = Object.freeze({ eventId: id, queued: true, sourceVersion, feedJobs, discordJobs: discord.length });
      if (onQueued) {
        const callbackResult = onQueued(result);
        if (callbackResult && typeof callbackResult.then === 'function') throw new Error('Publication refresh callback must be synchronous.');
      }
      if(!insideTransaction)db.exec('COMMIT');
      return result;
    } catch (error) { if(!insideTransaction)db.exec('ROLLBACK'); throw error; }
  }

  return Object.freeze({ getFeedTarget, listEventPublicationTargets, updatePublicationTarget, getEventPublicationStatus, queueEventRefresh, configureFeedTarget, enqueueFeed, claimNextFeedJob,
    finishFeedJob, configureDiscordPublication, claimNextDiscordPublication, finishDiscordPublication, recoverInterrupted,
    markDiscordDeliveryStarted, readDiscordReconciliationPayload, retirePublicationPayloads, listDiscordReconciliationHolds, requestDiscordReconciliation,
    preparePublicationPayload(input) { return preparePublicationPayload(db,input); } });
}
function cryptoId() { return randomUUID().replaceAll('-', ''); }
