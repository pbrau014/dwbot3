import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('organizer readiness headline tracks confirmed setup state', async () => {
  const html = await readFile(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8');

  assert.match(html, /<strong id="setup-readiness-title">Event setup is not ready<\/strong>/);
  assert.match(app, /statusText\('setup-readiness-title', confirmed\s*\? 'Setup confirmed — administration is available'\s*:\s*'Event setup is not ready'\)/);
});
