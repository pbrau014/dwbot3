import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Can run against the exact installed package without accessing any real profile or service.
const root = process.env.DWBOT_ACCEPTANCE_ROOT ? pathToFileURL(path.resolve(process.env.DWBOT_ACCEPTANCE_ROOT) + path.sep) : new URL('../', import.meta.url);
const { startLocalServer } = await import(new URL('src/runtime/http-server.js', root));
const { createMemoryCredentialStore } = await import(new URL('src/runtime/memory-credential-store.js', root));
for (const initiallyReady of [false, true]) test(`packaged pilot startup: Discord ${initiallyReady ? 'synthetically ready' : 'absent'}`, async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-synthetic-installed-starter-'));
  let app;
  let ready = initiallyReady;
  try {
    const store = createMemoryCredentialStore();
    app = await startLocalServer({ dataDir: path.join(base, 'data'), backupDestinationDirectory: path.join(base, 'backups'),
      credentialStore: store, preparePilotStarter: true,
      organizerSetupPrerequisitesProvider: () => ({ checks: [
        { id: 'discord-workspace', label: 'Synthetic Discord status; no connection', required: true, status: ready ? 'ready' : 'pending' },
      ] }) });
    const response = await fetch(app.origin + '/api/session', { method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ launchToken: app.launchToken }) });
    assert.equal(response.status, 201);
    const { sessionToken } = await response.json();
    const headers = { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' };
    const read = async (route) => { const res = await fetch(app.origin + route, { headers }); assert.equal(res.status, 200); return res.json(); };
    const draft = await read('/api/setup/questionnaire');
    assert.equal(draft.pilotStarterEnabled, true);
    assert.equal(draft.evaluation.missingQuestionIds.length, 0);
    assert.equal(draft.evaluation.invalidAnswers.length, 0);
    assert.equal(draft.derivedArtifacts.rulePackage.blockers.length, 0);
    assert.equal(draft.reviewState.status, 'approved_for_prerequisites');
    for (const asset of ['/assets/app.js', '/domain/pilot-starter-defaults.js', '/scoring/metric-catalog.js'])
      assert.equal((await fetch(app.origin + asset)).status, 200);
    assert.equal((await read('/api/setup/readiness')).eventReady, initiallyReady);
    ready = true;
    const completed = await fetch(app.origin + '/api/setup/pilot-starter/complete', { method: 'POST', headers, body: '{}' });
    assert.equal(completed.status, 200);
    const { starter } = await completed.json();
    assert.equal(starter.status, 'first_match_open');
    assert.equal(starter.event.status, 'active');
    const event = await read('/api/events/' + starter.event.eventId);
    assert.equal(event.participants.length, 8);
    assert.ok(event.participants.every(p => p.displayName.startsWith('Sample ')));
    assert.equal((await read('/api/setup/readiness')).eventReady, true);
    const denied = await fetch(app.origin + '/api/setup/pilot-starter/complete', { method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(denied.status, 403);
  } finally {
    await app?.close();
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('fresh installed starter has only actual Discord prerequisites outstanding', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-synthetic-starter-real-checks-'));
  let app;
  try {
    app = await startLocalServer({ dataDir: path.join(base, 'data'), backupDestinationDirectory: path.join(base, 'backups'),
      credentialStore: createMemoryCredentialStore(), preparePilotStarter: true });
    const res = await fetch(app.origin + '/api/session', { method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ launchToken: app.launchToken }) });
    const { sessionToken } = await res.json();
    const state = await (await fetch(app.origin + '/api/setup/readiness', { headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken } })).json();
    assert.equal(state.eventReady, false);
    assert.ok(state.blockers.length > 0);
    assert.deepEqual(state.blockers.filter(c => !c.id.startsWith('discord-')), []);
  } finally { await app?.close(); await fs.rm(base, { recursive: true, force: true }); }
});
