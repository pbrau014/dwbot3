import { createHash } from 'node:crypto';

const destinations = Object.freeze({
  feed: Object.freeze({ table:'participant_feed_outbox', key:'feed_job_id', maxBytes:256*1024 }),
  discord: Object.freeze({ table:'discord_publication_outbox', key:'outbox_id', maxBytes:8000 }),
});
const digest = bytes => createHash('sha256').update(bytes,'utf8').digest('hex');
const stale = message => Object.assign(new Error(message), {code:'stale_projection_version'});
const invalid = message => Object.assign(new Error(message), {code:'publication_payload_integrity_invalid',retryable:false});

// Completion is not an alternate route around preparation or durable intent.
export function assertPreparedPublicationAcknowledgement(destination,row,sha256,messageId=null) {
  const selected=Object.hasOwn(destinations,destination)?destinations[destination]:null;
  if(!selected||!row||typeof row.payload_bytes!=='string'||!row.payload_bytes.length||row.payload_retired_at!==null||
      Buffer.byteLength(row.payload_bytes,'utf8')>selected.maxBytes||typeof row.payload_identity!=='string'||!row.payload_identity||
      typeof row.payload_sha256!=='string'||! /^[a-f0-9]{64}$/.test(row.payload_sha256)||digest(row.payload_bytes)!==row.payload_sha256||
      (destination==='feed'?!Number.isSafeInteger(row.payload_expires_at):row.payload_expires_at!==null)) {
    throw Object.assign(new Error('Publication acknowledgement requires a verified prepared payload.'),{code:'publication_acknowledgement_unprepared'});
  }
  if(sha256!==row.payload_sha256)throw Object.assign(new Error('Publication acknowledgement does not match the prepared payload hash.'),{code:'publication_acknowledgement_hash_mismatch'});
  if(destination==='discord'&&(row.delivery_uncertain!==1||typeof messageId!=='string'||! /^\d{17,24}$/.test(messageId)||
      (row.delivery_message_id!==null&&row.delivery_message_id!==messageId))) {
    throw Object.assign(new Error('Discord delivery requires the durable intent and matching message receipt.'),{code:'discord_publication_receipt_unconfirmed'});
  }
}

// A single synchronous transaction binds validated, sanitized bytes to the active claim.
// Recheck current projection authority on retry; never regenerate a stored revision.
export function preparePublicationPayload(db, { destination, jobId, claimToken, identity, build, now } = {}) {
  const selected = Object.hasOwn(destinations,destination) ? destinations[destination] : null;
  if (!selected || typeof jobId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(jobId) ||
      typeof claimToken !== 'string' || !/^[a-f0-9]{32}$/.test(claimToken) || typeof build !== 'function' ||
      !Number.isSafeInteger(now) || now < 0 || typeof identity !== 'string' || !identity || identity.length > 1500) {
    throw invalid('Publication payload preparation arguments are invalid.');
  }
  const {table,key,maxBytes}=selected;
  db.exec('BEGIN IMMEDIATE');
  try {
    const row=db.prepare(`SELECT state,claim_token,payload_bytes,payload_sha256,payload_identity,payload_expires_at,payload_retired_at FROM ${table} WHERE ${key}=?`).get(jobId);
    if (!row || row.state!=='processing' || row.claim_token!==claimToken) throw stale('Publication claim is no longer owned.');
    if (row.payload_retired_at!==null) throw stale('Publication payload has been retired.');
    if (row.payload_bytes!==null) {
      if (typeof row.payload_bytes!=='string' || Buffer.byteLength(row.payload_bytes,'utf8')>maxBytes ||
          digest(row.payload_bytes)!==row.payload_sha256 || typeof row.payload_identity!=='string' ||
          (destination==='feed' ? !Number.isSafeInteger(row.payload_expires_at) : row.payload_expires_at!==null)) {
        throw invalid('Stored publication payload failed integrity verification.');
      }
      if (row.payload_identity!==identity) throw stale('Publication destination identity changed.');
      if (destination==='feed' && row.payload_expires_at<=now) throw stale('Publication payload has expired.');
    }
    const proposed=build();
    if (!proposed || typeof proposed.bytes!=='string' || !proposed.bytes.length || Buffer.byteLength(proposed.bytes,'utf8')>maxBytes ||
        (destination==='feed' ? !Number.isSafeInteger(proposed.expiresAt) || proposed.expiresAt<=now : proposed.expiresAt!==null)) {
      throw invalid('Publication payload is invalid.');
    }
    const sha256=digest(proposed.bytes);
    let result;
    if (row.payload_bytes!==null) {
      if (row.payload_bytes!==proposed.bytes || row.payload_sha256!==sha256) throw stale('Publication revision no longer matches its prepared payload.');
      result={bytes:row.payload_bytes,sha256:row.payload_sha256,expiresAt:row.payload_expires_at};
    } else {
      if (row.payload_sha256!==null || row.payload_identity!==null || row.payload_expires_at!==null) throw invalid('Stored publication payload metadata is incomplete.');
      const stored=db.prepare(`UPDATE ${table} SET payload_bytes=?,payload_sha256=?,payload_identity=?,payload_expires_at=? WHERE ${key}=? AND state='processing' AND claim_token=? AND payload_bytes IS NULL`)
        .run(proposed.bytes,sha256,identity,proposed.expiresAt,jobId,claimToken);
      if (stored.changes!==1) throw stale('Publication payload ownership was lost.');
      result={bytes:proposed.bytes,sha256,expiresAt:proposed.expiresAt};
    }
    db.exec('COMMIT');
    return Object.freeze(result);
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
