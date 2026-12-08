export function createGameAccountVerificationService({ opened, now = () => new Date() } = {}) {
  if (!opened?.repositories?.participantGameAccounts || !opened.repositories.adminAudit || !opened.writeQueue) throw new Error('Account verification requires local persistence.');
  async function verify({ actor, participantId, realm, accountDbId, evidenceReference } = {}) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim()) throw new Error('Game account verification requires an administrator.');
    return opened.writeQueue.run(() => {
      const verifiedAt = now().toISOString();
      opened.db.exec('BEGIN IMMEDIATE');
      try {
        const record = opened.repositories.participantGameAccounts.recordVerified({ participantId, realm, accountDbId, verifiedBy: actor.identity, evidenceReference, verifiedAt });
        opened.repositories.adminAudit.insertInTransaction({ actor, action: 'participant.game_account.verify', targetType: 'participant', targetId: participantId, occurredAt: verifiedAt, after: { realm, accountDbId, linkId: record.game_account_link_id } });
        opened.db.exec('COMMIT');
        return record;
      } catch (error) {
        opened.db.exec('ROLLBACK');
        throw error;
      }
    });
  }
  async function revoke({ actor, participantId, realm, reason } = {}) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim()) throw new Error('Game account revocation requires an administrator.');
    return opened.writeQueue.run(() => {
      const revokedAt = now().toISOString();
      opened.db.exec('BEGIN IMMEDIATE');
      try {
        const prior = opened.repositories.participantGameAccounts.revoke({ participantId, realm, reason, revokedAt });
        opened.repositories.adminAudit.insertInTransaction({ actor, action: 'participant.game_account.revoke', targetType: 'participant', targetId: participantId, occurredAt: revokedAt, before: { realm, accountDbId: prior.account_db_id, linkId: prior.game_account_link_id }, after: { reason, revokedAt } });
        opened.db.exec('COMMIT');
        return Object.freeze({ revoked: true, linkId: prior.game_account_link_id });
      } catch (error) {
        opened.db.exec('ROLLBACK');
        throw error;
      }
    });
  }
  return Object.freeze({ verify, revoke });
}

