import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('profile selection feedback remains visible when the add-profile disclosure is closed', async () => {
  const html = await readFile(new URL('../src/participant-viewer/viewer.html', import.meta.url), 'utf8');
  const addProfile = html.match(/<details>\s*<summary>Add a tournament profile<\/summary>([\s\S]*?)<\/details>/);
  assert.ok(addProfile, 'add-profile disclosure exists');
  assert.doesNotMatch(addProfile[1], /id="event-profile-status"/);
  assert.match(html, /<\/details>\s*<p id="event-profile-status" class="status" role="status" aria-live="polite"><\/p>/);
});

test('accepted viewer codes with an unavailable first snapshot are reported and diagnosed', async () => {
  const viewer = await readFile(new URL('../src/participant-viewer/viewer.js', import.meta.url), 'utf8');
  const noSnapshotBranch = viewer.match(/else\s*\{\s*participantDiagnostics\.record\('snapshot_refresh_failed'\);[\s\S]*?status\('The code was accepted, but the tournament view could not be loaded yet\. Select Refresh to try again\.', true\);\s*\}/);
  assert.ok(noSnapshotBranch, 'the no-snapshot branch records a diagnostic and shows a clear retry action');
});
