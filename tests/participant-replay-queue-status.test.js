import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/participant-viewer/viewer.js', import.meta.url), 'utf8');

test('both Readers explain durable registration and name the current replay action', async()=>{
  for (const file of ['viewer.html','browser-reader.html']) {
    const html=await readFile(new URL('../src/participant-viewer/'+file,import.meta.url),'utf8');
    assert.match(html,/30 minutes across organizer restarts/);
    assert.doesNotMatch(html,/Find allowed battle files and send/);
    if (file==='viewer.html') {
      assert.match(html,/id="reader-backup-file" aria-label=/);
      assert.match(html,/id="choose-replay"[^>]*>Select replay for organizer parsing/);
    }
  }
  assert.doesNotMatch(source,/Use the event’s Discord server for participant actions|Find allowed battle files and send/);
});

test('clears the saved-upload notice after the final queued upload is confirmed', () => {
  assert.match(source, /if \(cleared && !remainingQueue\.length && currentEvent === submissionEvent && participantDraftNotice\) \{\s*participantDraftNotice\.textContent = '';/);
});

test('recovery notices distinguish browser drafts from device-level battle-file recovery', () => {
  assert.match(source, /Draft text and unresolved requests were restored from this browser\./);
  assert.match(source, /saved battle files are restored on this device too/);
  assert.match(source, /Saved battle uploads and their request IDs were restored on this device/);
  assert.match(source, /Your unfinished battle uploads are saved on this device/);
  assert.doesNotMatch(source, /restored from this browser profile|saved in this browser profile/);
});
