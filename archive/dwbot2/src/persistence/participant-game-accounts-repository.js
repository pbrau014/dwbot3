import { randomUUID } from 'node:crypto';
const identifier = /^[A-Za-z0-9_-]{1,80}$/;
function validate(participantId, realm) {
  if (!identifier.test(participantId || '') || !['NA', 'EU', 'ASIA'].includes(realm)) throw new Error('Invalid participant or account realm.');
}
export function createParticipantGameAccountsRepository({ db }) {
  function getActive({ participantId, realm }) {
    validate(participantId, realm);
    return db.prepare('SELECT * FROM participant_game_accounts WHERE participant_id = ? AND realm = ? AND revoked_at IS NULL').get(participantId, realm) || null;
  }
  function recordVerified({ participantId, realm, accountDbId, verifiedBy, evidenceReference, verifiedAt = new Date().toISOString() }) {
    validate(participantId, realm);
    if (typeof accountDbId !== 'string' || !/^[1-9]\d{0,23}$/.test(accountDbId) || typeof verifiedBy !== 'string' || !verifiedBy.trim() || verifiedBy.length > 100 || typeof evidenceReference !== 'string' || !evidenceReference.trim() || evidenceReference.length > 500 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(verifiedAt) || !Number.isFinite(Date.parse(verifiedAt))) throw new Error('Invalid account verification evidence.');
    const participant = db.prepare('SELECT deletion_state FROM participants WHERE participant_id = ?').get(participantId);
    if (participant?.deletion_state !== 'active') throw new Error('Participant is not active.');
    const linkId = randomUUID();
    db.prepare("INSERT INTO participant_game_accounts (game_account_link_id, participant_id, realm, account_db_id, verification_method, verified_by, evidence_reference, verified_at) VALUES (?, ?, ?, ?, 'administrator_verified', ?, ?, ?)").run(linkId, participantId, realm, accountDbId, verifiedBy.trim(), evidenceReference.trim(), verifiedAt);
    return getActive({ participantId, realm });
  }
  function revoke({ participantId, realm, reason, revokedAt = new Date().toISOString() }) {
    validate(participantId, realm);
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 500 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(revokedAt) || !Number.isFinite(Date.parse(revokedAt))) throw new Error('Invalid account revocation evidence.');
    const prior = getActive({ participantId, realm });
    if (!prior) throw new Error('Active account link not found.');
    if (revokedAt < prior.verified_at) throw new Error('Revocation cannot precede verification.');
    db.prepare('UPDATE participant_game_accounts SET revoked_at = ?, revocation_reason = ? WHERE game_account_link_id = ? AND revoked_at IS NULL').run(revokedAt, reason.trim(), prior.game_account_link_id);
    return prior;
  }
  return Object.freeze({ getActive, recordVerified, revoke });
}

