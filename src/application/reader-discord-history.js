import { decodeCompactPublicSnapshot, expandSignedSnapshotTransfer, signedSnapshotLimits, verifySignedPublicSnapshot } from '../feed/signed-public-snapshot.js';
import { discordRecoveryDocument, recoveryLimit } from '../participant-viewer/reader-recovery.js';

export async function collectReaderDiscordHistory({ profile, channelId, listMessages, download }) {
  const records = new Map();
  const sequences = new Map();
  const deltas = [];
  let deltaBytes = 0;
  let before = null;
  let skipped = 0;
  let complete = false;
  let bytes = 0;
  function accept(envelope) {
    if (envelope.schemaVersion === 3) {
      if (envelope.eventCode !== profile.eventCode) return;
      deltaBytes += Buffer.byteLength(JSON.stringify(envelope));
      if (deltaBytes > recoveryLimit / 2) throw new RangeError('reader_history_limit');
      deltas.push(envelope);
      return;
    }
    if (envelope.snapshot?.event?.eventCode !== profile.eventCode) return;
    verifySignedPublicSnapshot(envelope, { publicKey: profile.snapshotPublicKeyPem, expectedEventCode: profile.eventCode, expectedKeyId: profile.snapshotKeyId });
    if (!records.has(envelope.signature)) {
      const size = Buffer.byteLength(JSON.stringify(envelope, null, 2));
      if (bytes + size > recoveryLimit / 2) throw new RangeError('reader_history_limit');
      records.set(envelope.signature, envelope);
      if (envelope.updateSequence) sequences.set(envelope.updateSequence, envelope);
      bytes += size;
    }
  }
  // The bounded search reports if older pages or unreadable attachments remain.
  for (let page = 0; page < 100; page++) {
    const messages = await listMessages({ channelId, before, limit: 100 });
    if (!Array.isArray(messages) || messages.some(message => message.channel_id !== channelId ||
        !/^\d{17,24}$/.test(message.id) || (before && BigInt(message.id) >= BigInt(before)))) throw new Error('reader_history_page_invalid');
    for (const message of messages) {
      for (const match of String(message.content || '').matchAll(/\bDWBOT[12]\.[A-Za-z0-9_-]+/g)) {
        try { accept(decodeCompactPublicSnapshot(match[0])); }
        catch (error) { if (error instanceof RangeError) throw error; skipped++; }
      }
      for (const file of message.attachments || []) {
        if (!/^dwbot-update-.*\.json$/i.test(file.filename || '')) continue;
        try {
          const url = new URL(file.url);
          if (!url.pathname.startsWith('/attachments/' + channelId + '/') || !Number.isSafeInteger(file.size) ||
              file.size <= 0 || file.size > signedSnapshotLimits().maxEnvelopeBytes * 3) throw new Error('reader_history_file_invalid');
          const { bytes: body } = await download({ url: url.href, maximumBytes: signedSnapshotLimits().maxEnvelopeBytes * 3, signal: AbortSignal.timeout(10_000) });
          accept(JSON.parse(body.toString('utf8')));
        } catch (error) { if (error instanceof RangeError) throw error; skipped++; }
      }
    }
    if (messages.length < 100) { complete = true; break; }
    before = messages.reduce((oldest, message) => BigInt(message.id) < BigInt(oldest) ? message.id : oldest, messages[0].id);
  }
  if (profile.initialSnapshot) accept(profile.initialSnapshot);
  for (const delta of deltas.sort((a, b) => a.updateSequence - b.updateSequence)) {
    try { accept(expandSignedSnapshotTransfer(delta, sequences.get(delta.baseSequence))); }
    catch (error) { if (error instanceof RangeError) throw error; skipped++; }
  }
  const archive = discordRecoveryDocument(profile, [...records.values()].sort((a, b) =>
    (a.updateSequence ?? 0) - (b.updateSequence ?? 0) || a.snapshot.sourceVersion - b.snapshot.sourceVersion ||
    a.snapshot.publishedAt.localeCompare(b.snapshot.publishedAt)), { complete, skipped });
  if (Buffer.byteLength(JSON.stringify(archive, null, 2)) + 1 > recoveryLimit) throw new Error('reader_history_limit');
  return archive;
}
