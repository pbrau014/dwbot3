import { randomUUID } from 'node:crypto';

const leaseMs = 10 * 60 * 1000;

export function recoverReplayStagingClaims(db, now = Date.now()) {
  // Unknown or partially written bytes remain in the artifact store for inspection.
  // Never scan or remove files during restart recovery.
  return db.prepare('UPDATE replay_staging_claims SET abandoned_at=? WHERE abandoned_at IS NULL AND expires_at<=?').run(now, now).changes;
}

export function claimReplayStaging(db, now = Date.now()) {
  recoverReplayStagingClaims(db, now);
  const claim = Object.freeze({ artifactId: randomUUID(), token: randomUUID() });
  db.prepare('INSERT INTO replay_staging_claims(replay_artifact_id,owner_token,expires_at) VALUES(?,?,?)')
    .run(claim.artifactId, claim.token, now + leaseMs);
  return claim;
}

export function finishReplayStaging(db, claim, now = Date.now()) {
  if (!db.isTransaction) throw new Error('Replay staging completion requires its persistence transaction.');
  const result = db.prepare('DELETE FROM replay_staging_claims WHERE replay_artifact_id=? AND owner_token=? AND abandoned_at IS NULL AND expires_at>?')
    .run(claim.artifactId, claim.token, now);
  if (result.changes !== 1) throw new Error('Replay staging ownership expired before persistence.');
}

export function abandonReplayStaging(db, claim, now = Date.now()) {
  if (db.isTransaction) throw new Error('Replay staging abandonment requires a settled transaction.');
  return db.prepare('UPDATE replay_staging_claims SET abandoned_at=? WHERE replay_artifact_id=? AND owner_token=? AND abandoned_at IS NULL AND expires_at>?')
    .run(now, claim.artifactId, claim.token, now).changes === 1;
}
