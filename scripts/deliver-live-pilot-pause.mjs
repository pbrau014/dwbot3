// Sends the actual paused pilot snapshot, never generated battle results.
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createWindowsCredentialStore } from '../src/runtime/windows-credential-store.js';
import { verifySignedPublicSnapshot, decodeCompactPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
const root = '../../../scratch/live-pilot-20261116';
const recordPath = root + '/paused-signed-delivery.json';
try { await fs.stat(recordPath); throw Error('This delivery is already recorded.'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const exported = JSON.parse(await fs.readFile(root + '/paused-published-signed-update-export.json', 'utf8'));
const profile = JSON.parse(await fs.readFile(root + '/owner-exported-reader/participant-event-profile.json', 'utf8'));
const trust = { publicKey: profile.snapshotPublicKeyPem, expectedEventCode: profile.eventCode, expectedKeyId: profile.snapshotKeyId };
verifySignedPublicSnapshot(exported.envelope, trust);
if (exported.envelope.snapshot.event.status !== 'paused' || exported.eventCode !== 'LIVE_PILOT_20261116') throw Error('Unexpected event snapshot.');
verifySignedPublicSnapshot(decodeCompactPublicSnapshot(exported.compactText), trust);
const bytes = Buffer.from(JSON.stringify(exported.envelope, null, 2) + '\n');
const sha256 = createHash('sha256').update(bytes).digest('hex');
if (sha256 !== exported.sha256 || exported.compactText.length > 1800) throw Error('The export failed its original-byte or text-size check.');
const temporaryFile = root + '/paused-live-signed-update.json';
try {
  if (!Buffer.from(await fs.readFile(temporaryFile)).equals(bytes)) throw Error('Existing update bytes differ; preserve and inspect them before delivery.');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  await fs.writeFile(temporaryFile, bytes, { flag: 'wx' });
}
const channelId = '1571772428395483187';
let token = await createWindowsCredentialStore().get('discord-bot-token');
async function request(route, options = {}) {
  const response = await fetch('https://discord.com/api/v10' + route, { ...options,
    headers: { authorization: 'Bot ' + token, ...options.headers }, redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    const failure = await response.json();
    throw Error('Live Discord request failed: ' + response.status + ' ' + JSON.stringify({ code: failure.code, errors: failure.errors }));
  }
  return response.json();
}
try {
  const channel = await request('/channels/' + channelId);
  if (channel.guild_id !== '1559037347939749960' || channel.name !== 'tournament-information') throw Error('Unexpected Discord destination.');
  const form = new FormData();
  form.set('payload_json', JSON.stringify({ content: 'LIVE VERIFICATION ONLY — pilot paused pending actual battle reports. No game scores or prizes have been awarded. Load the attached signed update in the DWBOT reader to see the recorded status and planned schedule.',
    allowed_mentions: { parse: [] }, nonce: 'dwbot-pause-file-1', enforce_nonce: true,
    attachments: [{ id: 0, filename: exported.fileName }] }));
  form.set('files[0]', new Blob([bytes], { type: 'application/json' }), exported.fileName);
  const file = await request('/channels/' + channelId + '/messages', { method: 'POST', body: form });
  const text = await request('/channels/' + channelId + '/messages', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'Same paused pilot update as signed text; paste the line below into the DWBOT reader:\n' + exported.compactText,
      allowed_mentions: { parse: [] }, nonce: 'dwbot-pause-text-1', enforce_nonce: true }) });
  const downloaded = await fetch(file.attachments[0].url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!downloaded.ok || !Buffer.from(await downloaded.arrayBuffer()).equals(bytes)) throw Error('Attachment readback differs from the signed export.');
  const readback = await request('/channels/' + channelId + '/messages/' + text.id);
  if (!readback.content.endsWith(exported.compactText)) throw Error('Text readback differs from the signed export.');
  const evidence = { checkedAt: new Date().toISOString(), channelId, fileMessageId: file.id, textMessageId: text.id,
    sha256, sourceVersion: exported.sourceVersion, updateSequence: exported.envelope.updateSequence,
    textCharacters: exported.compactText.length, fileReadback: true, textReadback: true };
  await fs.writeFile(recordPath, JSON.stringify(evidence, null, 2), { flag: 'wx' });
  console.log(JSON.stringify(evidence));
} finally { token = null; }
