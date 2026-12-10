import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [app, html, setup, server, workspaceRuntime] = await Promise.all([
  readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/ui/index.html', import.meta.url), 'utf8'),
  readFile(new URL('../src/ui/pilot-setup.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/runtime/http-server.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/runtime/publication-credential-runtime.js', import.meta.url), 'utf8'),
]);

test('editable Discord publication destination controls are removed in favor of fixed channel defaults', () => {
  assert.doesNotMatch(app, /function clearPublicationTargetEdit\(/);
  assert.doesNotMatch(app, /byId\('publication-enabled'\)/);
  assert.doesNotMatch(html, /id="publication-enabled"/);
});

test('default Discord channel structure is presented as read-only information', () => {
  assert.match(html, /tournament-information/);
  assert.match(html, /tournament-chat/);
  assert.match(html, /admin-operations/);
  for (const channel of ['tournament-information','tournament-chat','tournament-help','admin-operations','replay-intake']) assert.ok(setup.includes('#'+channel));
  assert.match(setup, /Channel names and purposes are fixed/);
  assert.ok(server.includes("categoryName: priorWorkspace?.categoryName || 'DWBOT Tournament'"));
  assert.ok(workspaceRuntime.includes("categoryName: savedWorkspace?.categoryName || 'DWBOT Tournament'"));
  assert.equal(server.split('publication_destinations_fixed_use_workspace_repair').length - 1, 2);
});
