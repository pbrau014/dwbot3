import { randomUUID } from 'node:crypto';

const leaseMs = 10 * 60 * 1000;

export function claimReplayParser(db, artifactId, now = Date.now()) {
  if (!db.isTransaction) throw new Error('Parser claim requires the receipt transaction.');
  const claim = Object.freeze({ artifactId, token: randomUUID(), outputId: randomUUID() });
  db.prepare('INSERT INTO replay_parser_claims(replay_artifact_id,owner_token,output_id,expires_at) VALUES(?,?,?,?)')
    .run(artifactId, claim.token, claim.outputId, now + leaseMs);
  return claim;
}

export function finishReplayParser(db, claim, now = Date.now()) {
  if (!db.isTransaction) throw new Error('Parser completion requires the evidence transaction.');
  const result = db.prepare('DELETE FROM replay_parser_claims WHERE replay_artifact_id=? AND owner_token=? AND output_id=? AND abandoned_at IS NULL AND expires_at>?')
    .run(claim.artifactId, claim.token, claim.outputId, now);
  if (result.changes !== 1) throw new Error('Replay parser ownership expired before persistence.');
}

// Preserve all files and committed evidence. Interrupted work requires review.
export function recoverReplayParserClaims(db, now = Date.now()) {
  if (db.isTransaction) throw new Error('Parser recovery requires its own transaction.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const failed = db.prepare(`UPDATE submissions SET status='failed'
      WHERE status='received' AND submission_id IN (
        SELECT a.submission_id FROM replay_artifacts a JOIN replay_parser_claims c USING(replay_artifact_id)
        WHERE c.abandoned_at IS NULL AND c.expires_at<=?
      )`).run(now).changes;
    const abandoned = db.prepare('UPDATE replay_parser_claims SET abandoned_at=? WHERE abandoned_at IS NULL AND expires_at<=?')
      .run(now, now).changes;
    db.exec('COMMIT');
    return Object.freeze({ failed, abandoned });
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
