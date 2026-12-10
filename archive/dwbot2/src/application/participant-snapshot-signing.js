import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { createSignedPublicSnapshot, createSignedSnapshotTransfer } from '../feed/signed-public-snapshot.js';
import { publicSnapshotSha256 } from '../feed/public-feed-contract.js';

const CREDENTIAL_NAME = 'participant-snapshot-signing-private-key';
const keyMaterialQueues = new WeakMap();
const sequenceQueues = new WeakMap();

function enqueueByStore(queues, store, task) {
  const operation = (queues.get(store) || Promise.resolve()).then(task);
  queues.set(store, operation.catch(() => {}));
  return operation;
}

export function createParticipantSnapshotSigningService({ store, db, writeQueue, generateKeyPair = () => generateKeyPairSync('ed25519') } = {}) {
  if (typeof store?.get !== 'function' || typeof store?.set !== 'function') throw new Error('Protected credential storage is required for participant snapshot signing.');

  async function readKeyMaterial({ createIfMissing = true } = {}) {
    let privatePem;
    try { privatePem = await store.get(CREDENTIAL_NAME); }
    catch { throw new Error('Participant snapshot signing credential storage is unavailable.'); }
    if (privatePem === null || privatePem === undefined) {
      if (!createIfMissing) return null;
      const pair = generateKeyPair();
      if (pair.privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Participant snapshot signing key generation failed.');
      privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
      try { await store.set(CREDENTIAL_NAME, privatePem); }
      catch { throw new Error('Participant snapshot signing key could not be stored in the protected credential store.'); }
    }
    let privateKey;
    try { privateKey = createPrivateKey(privatePem); }
    catch { throw new Error('Stored participant snapshot signing key is invalid.'); }
    if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Stored participant snapshot signing key must use Ed25519.');
    const publicKey = createPublicKey(privateKey);
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const keyId = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
    return { privateKey, publicPem, keyId };
  }

  function keyMaterial(options = {}) {
    return enqueueByStore(keyMaterialQueues, store, () => readKeyMaterial(options));
  }

  return Object.freeze({
    supportsDelta: Boolean(db && writeQueue),
    async getStatus() {
      try {
        const material = await keyMaterial({ createIfMissing: false });
        return material ? 'ready' : 'not_configured';
      } catch {
        return 'unavailable';
      }
    },
    async getPublicKey() {
      const { publicPem, keyId } = await keyMaterial();
      return Object.freeze({ publicKeyPem: publicPem, keyId });
    },
    async sign(snapshot, { baseSequence = null } = {}) {
      if (!snapshot?.event?.eventCode || !/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(snapshot.event.eventCode)) throw new Error('A valid event code is required for signed updates.');
      const { privateKey, keyId } = await keyMaterial();
      return enqueueByStore(sequenceQueues, store, async () => {
        const name = sequenceCredentialName(snapshot.event.eventCode);
        let current;
        try { current = await store.get(name); } catch { throw new Error('Signed update sequence storage is unavailable.'); }
        const parsed = current === null || current === undefined ? 0 : Number(current);
        if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error('Stored signed update sequence is invalid.');
        if (db) return writeQueue.run(() => {
          const eventCode = snapshot.event.eventCode;
          const digest = publicSnapshotSha256(snapshot);
          db.exec('BEGIN IMMEDIATE');
          try {
            const previous = db.prepare('SELECT * FROM participant_signed_snapshots WHERE event_code=? ORDER BY update_sequence DESC LIMIT 1').get(eventCode);
            let target;
            if (previous?.snapshot_sha256 === digest && previous.key_id === keyId && previous.update_sequence >= parsed) {
              target = JSON.parse(previous.envelope_json);
            } else {
              if (previous && JSON.parse(previous.envelope_json).snapshot.sourceVersion > snapshot.sourceVersion) throw new Error('Signed snapshot source version cannot move backward.');
              const updateSequence = Math.max(previous?.update_sequence || 0, parsed) + 1;
              target = createSignedPublicSnapshot(snapshot, { privateKey, keyId, updateSequence });
              db.prepare('INSERT INTO participant_signed_snapshots VALUES (?,?,?,?,?)').run(eventCode, updateSequence, keyId, digest, JSON.stringify(target));
              db.prepare('DELETE FROM participant_signed_snapshots WHERE event_code=? AND update_sequence <= ?').run(eventCode, updateSequence - 16);
            }
            const base = Number.isSafeInteger(baseSequence) && baseSequence > 0 ? db.prepare('SELECT envelope_json FROM participant_signed_snapshots WHERE event_code=? AND update_sequence=?').get(eventCode, baseSequence) : null;
            const transfer = base ? createSignedSnapshotTransfer(JSON.parse(base.envelope_json), target) : target;
            db.exec('COMMIT');
            return transfer;
          } catch (error) { db.exec('ROLLBACK'); throw error; }
        });
        const updateSequence = parsed + 1;
        if (!Number.isSafeInteger(updateSequence)) throw new Error('Signed update sequence is exhausted.');
        try { await store.set(name, String(updateSequence)); } catch { throw new Error('Signed update sequence could not be stored.'); }
        return createSignedPublicSnapshot(snapshot, { privateKey, keyId, updateSequence });
      });
    },
  });
}

function sequenceCredentialName(eventCode) { return 'participant-snapshot-sequence-' + eventCode; }

