import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';
import {runInNewContext} from 'node:vm';

test('publication shortcut opens the panel before focusing and centering signed updates', async () => {
  const script = await fs.readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const actions = [];
  const button = { addEventListener(_, fn) { this.click = fn; } };
  const link = runInNewContext(script.slice(script.indexOf('function adminLink('),
    script.indexOf('function adminLoadButton(')) + '\nadminLink', {
    document: { createElement: () => button }, setAdminPanel: name => actions.push(name),
  });
  link('publication', 'Signed updates', {
    focus: options => actions.push(options.preventScroll),
    scrollIntoView: options => actions.push(options.block),
  }).click();
  assert.deepEqual(actions, ['publication', true, 'center']);
  assert.match(script, /signedUpdatePanel\.tabIndex = -1/);
  assert.match(script, /Open signed updates in Publication & Archives', signedUpdatePanel/);
});

test('serves only the packaged local interface and gives it a fragment-scoped launch token', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-ui-'));
  // This test covers browser serving and routes, not Windows ACL enforcement.
  // Codex's sandbox temp folder retains inherited access entries that cannot be
  // removed by the test process, so keep the permission contract out of scope.
  const opened = openDatabase({ dataDir, secureDataDirectory: () => ({ applied: true }) });
  const app = await startLocalServer({ dataDir, opened });
  try {
    const launch = new URL(app.launchUrl);
    assert.equal(launch.origin, app.origin);
    assert.match(launch.hash, /^#launch=[a-f0-9]{64}$/);

    const page = await fetch(app.origin + '/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    const policy = page.headers.get('content-security-policy');
    assert.match(policy, /default-src 'self'/);
    assert.match(policy, /script-src 'self'/);
    assert.match(policy, /connect-src 'self'/);
    const html = await page.text();
    assert.match(html, /id="organizer-setup-view"/);
    assert.ok(html.indexOf('id="organizer-setup-view"') < html.indexOf('class="view-tabs"'));
    assert.match(html, /id="participant-view" class="view"[^>]*hidden/);
    assert.match(html, /id="setup-questions"/);
    assert.match(html, /id="setup-progress"/);
    assert.match(html, /id="participant-view"/);
    assert.match(html, /id="administrator-view"/);
    assert.ok(html.indexOf('id="admin-live-event-name"') < html.indexOf('role="tablist" aria-label="Pilot Administration"'));
    for (const panel of ['live','general','system']) {
      assert.ok(html.includes('role="tab" id="admin-tab-'+panel+'" aria-controls="admin-panel-'+panel+'"'));
      assert.ok(html.includes('id="admin-panel-'+panel+'" role="tabpanel" aria-labelledby="admin-tab-'+panel+'"'));
    }
    assert.match(html, /id="admin-live-game-id"/);
    assert.match(html, /id="admin-live-choose-game"/);
    assert.match(html, /id="application-maintenance-parking" hidden/);
    assert.match(html, /id="application-maintenance-controls"/);
    assert.match(html, /id="open-application-maintenance"/);
    const progression = html.slice(html.indexOf('id="admin-event-progression-form"'), html.indexOf('id="admin-danger-title"'));
    assert.match(progression, /value="scheduled"/);
    assert.match(progression, /value="active"/);
    assert.doesNotMatch(progression, /value="(?:paused|closed|archived)"/);
    const danger = html.slice(html.indexOf('id="admin-event-closeout-form"'), html.indexOf('id="admin-panel-general"'));
    assert.match(danger, /value="archived"/);
    assert.doesNotMatch(danger, /value="(?:scheduled|active)"/);
    assert.match(html, /id="admin-repair-target-label" hidden/);
    assert.doesNotMatch(html, /id="release-channel"/);
    assert.match(html, /id="admin-live-tournament-id"/);
    assert.match(html, /Held in Beta — Manual Review Active/);
    assert.match(html, /src="\/assets\/app\.js"/);
    assert.match(html, /id="submission-evidence"/);
    assert.match(html, /id="copy-evidence"/);
    assert.match(html, /id="download-evidence"/);
    assert.match(html, /id="admin-roster"/);
    assert.match(html, /id="admin-ocr-form"/);
    assert.match(html, /id="admin-submission-search"/);
    assert.match(html, /id="admin-action-history-form"/);
    assert.match(html, /id="admin-operation-health-form"/);
    assert.match(html, /id="admin-search-results"/);
    assert.match(html, /id="admin-persistence-health"/);
    assert.match(html, /<title>There is no team, its a Yolo!!!<\/title>/);
    assert.match(html, /id="download-participant-viewer-package"/);
    assert.match(html, /id="download-signed-viewer-update"/);
    assert.match(html, /id="copy-signed-viewer-update"/);
    assert.match(html, /public tournament-information channel/i);
    assert.doesNotMatch(html, /Discord remains the participant communication and submission channel/);
    assert.match(html,/Direct uses the enrolled Reader.*Hybrid supports both.*Offline keeps results/);
    assert.match(html,/Requests expire after 30 minutes/);
    assert.doesNotMatch(html, /id="load-discord-information-channel"/);
    assert.match(html, /id="admin-reader-input-previews"/);
    assert.match(html, /id="saved-original-preview"/);
    assert.match(html, /Roster view is limited to event members available to this local administrator/);
    assert.match(html, /href="\/assets\/app\.css\?v=2"/);

    const stylesheet = await (await fetch(app.origin + '/assets/app.css')).text();
    assert.match(stylesheet, /@media\s*\(forced-colors:\s*active\)/);
    assert.match(stylesheet, /background:\s*Canvas/);
    assert.match(stylesheet, /font-variant-numeric:\s*tabular-nums/);
    assert.match(stylesheet, /prefers-reduced-motion:\s*reduce/);
    assert.match(stylesheet, /:focus-visible[\s\S]*outline:\s*3px solid Highlight/);

    for (const asset of ['/assets/app.js', '/assets/local-process-health-monitor.js', '/assets/saved-tournament-navigation.js', '/assets/organizer-setup-view.js', '/assets/tournament-questionnaire.js', '/assets/admin-roster-view.js', '/assets/admin-ocr-evidence-view.js', '/assets/admin-python-log-candidate-reconciliation-view.js', '/assets/admin-manual-claim-review-view.js', '/assets/admin-submission-search-view.js', '/assets/admin-health-view.js', '/assets/admin-participant-action-history-view.js', '/assets/admin-operation-relay-health-view.js', '/assets/submission-upload.js', '/assets/submission-evidence-view.js', '/assets/app.css']) {
      const response = await fetch(app.origin + asset);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), asset.endsWith('.js') ? /javascript/ : /text\/css/);
      assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
    }
    const script = await (await fetch(app.origin + '/assets/app.js')).text();
    const pendingModules = ['/assets/app.js'];
    const visitedModules = new Set();
    while (pendingModules.length) {
      const modulePath = pendingModules.pop();
      if (visitedModules.has(modulePath)) continue;
      visitedModules.add(modulePath);
      const response = await fetch(app.origin + modulePath);
      assert.equal(response.status, 200, `Browser module missing: ${modulePath}`);
      assert.match(response.headers.get('content-type'), /javascript/);
      const source = await response.text();
      for (const match of source.matchAll(/(?:from\s+|import\s*)['"]([^'"]+)['"]/g)) {
        if (match[1].startsWith('.')) pendingModules.push(new URL(match[1], app.origin + modulePath).pathname);
      }
    }
    assert.doesNotMatch(script, /https?:\/\//);
    assert.match(script, /participant-viewer-package/);
    assert.match(script, /x-dwbot-session-token/);
    assert.match(script, /Package downloaded with the public event profile and verification key\. Share it through your approved tournament channel\./);
    assert.match(script, /participant-viewer-update/);
    assert.match(script, /signed-viewer-update-status/);
    assert.match(script, /signedUpdatePanel\.before\(adminLink\('publication',/);
    assert.match(script, /adminPublicationPanel\.append\(signedUpdatePanel\)/);
    assert.match(html, /id="signed-viewer-update-status"[^<]*<\/p>\s*<div class="action-row"><button[^>]*id="confirm-offline-delivery" hidden>/);
    assert.doesNotMatch(script, /load-discord-information-channel/);
    assert.doesNotMatch(script, /api\/setup\/discord-information-channel/);
    assert.doesNotMatch(script, /Selected #tournament-information for this event/);
    assert.match(script, /loadOrganizerSetup/);
    assert.match(script, /eventReady/);
    assert.match(script, /could not refresh the current readiness checklist\. Reload the page before retrying\./);
    const questionnaireView = await (await fetch(app.origin + '/assets/organizer-setup-view.js')).text();
    assert.match(questionnaireView, /textContent/);
    assert.doesNotMatch(questionnaireView, /innerHTML/);
    const questionnaireEvaluator = await (await fetch(app.origin + '/assets/tournament-questionnaire.js')).text();
    assert.doesNotMatch(questionnaireEvaluator, /node:fs|node:path/);
    const adminOcrScript = await (await fetch(app.origin + '/assets/admin-ocr-evidence-view.js')).text();
    const candidateReviewScript = await (await fetch(app.origin + '/assets/admin-python-log-candidate-reconciliation-view.js')).text();
    const manualClaimReviewScript = await (await fetch(app.origin + '/assets/admin-manual-claim-review-view.js')).text();
    const adminSearchScript = await (await fetch(app.origin + '/assets/admin-submission-search-view.js')).text();
    const actionHistoryScript = await (await fetch(app.origin + '/assets/admin-participant-action-history-view.js')).text();
    const operationHealthScript = await (await fetch(app.origin + '/assets/admin-operation-relay-health-view.js')).text();
    const adminHealthScript = await (await fetch(app.origin + '/assets/admin-health-view.js')).text();
    assert.doesNotMatch(adminSearchScript, /https?:\/\//);
    assert.match(adminSearchScript, /textContent/);
    assert.match(actionHistoryScript, /textContent/);
    assert.match(manualClaimReviewScript, /renderAdminManualClaimReview/);
    assert.doesNotMatch(manualClaimReviewScript, /innerHTML|https?:\/\//);
    assert.match(operationHealthScript, /textContent/);
    assert.doesNotMatch(adminHealthScript, /https?:\/\//);
    assert.match(adminHealthScript, /detail\.textContent = value/);
    assert.doesNotMatch(adminOcrScript, /https?:\/\//);
    assert.match(adminOcrScript, /detail\.textContent = value/);
    assert.doesNotMatch(candidateReviewScript, /https?:\/\//);
    assert.match(candidateReviewScript, /python-log-candidates\//);
    assert.match(candidateReviewScript, /sourceComparisonReviewed: acknowledge\.checked/);
    const rosterScript = await (await fetch(app.origin + '/assets/admin-roster-view.js')).text();
    assert.doesNotMatch(rosterScript, /https?:\/\//);
    assert.match(rosterScript, /name\.textContent = display/);
    const uploadScript = await (await fetch(app.origin + '/assets/submission-upload.js')).text();
    assert.doesNotMatch(uploadScript, /https?:\/\//);
    const evidenceScript = await (await fetch(app.origin + '/assets/submission-evidence-view.js')).text();
    assert.doesNotMatch(evidenceScript, /https?:\/\//);
    assert.match(evidenceScript, /detail\.textContent = value/);
    assert.match(html, /role="group" aria-label="DWBOT areas"/);
    assert.match(html, /aria-pressed="true"/);
    assert.match(html, /id="drop-zone"[^>]*role="button"/);
    assert.match(html, /id="clear-help"/);
    assert.match(script, /keydown/);
    assert.doesNotMatch(script, /data-roster-event/);
    assert.doesNotMatch(script, /View roster/);
    assert.match(script, /\/api\/artifacts\//);

    const unknown = await fetch(app.origin + '/assets/not-packaged.txt');
    assert.equal(unknown.status, 404);
  } finally {
    await app.close();
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
test('allows authenticated same-origin browser reads that omit the browser-controlled Origin header', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-ui-read-'));
  const opened = openDatabase({ dataDir, secureDataDirectory: () => ({ applied: true }) });
  const app = await startLocalServer({
    dataDir,
    opened,
    resolveLocalActor: async () => ({ identity: 'synthetic-admin', role: 'administrator' }),
    apiServices: { events: { listEvents: async () => ({ events: [] }) } },
  });
  try {
    const sessionResponse = await fetch(app.origin + '/api/session', {
      method: 'POST',
      headers: { origin: app.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ launchToken: app.launchToken }),
    });
    const sessionToken = (await sessionResponse.json()).sessionToken;
    const result = await fetch(app.origin + '/api/events', {
      headers: { 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { events: [] });
  } finally {
    await app.close();
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});







