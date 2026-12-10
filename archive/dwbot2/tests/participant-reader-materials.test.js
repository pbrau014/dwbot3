import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { loadParticipantResource } from '../src/participant-viewer/server.js';

test('participant reader presents compact slideshow and the downloadable YOLO Novella beside it', async () => {
  const html = await readFile(new URL('../src/participant-viewer/viewer.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../src/participant-viewer/viewer.css', import.meta.url), 'utf8');
  const js = await readFile(new URL('../src/participant-viewer/viewer.js', import.meta.url), 'utf8');
  assert.match(html, /data-view-page="awards"/);
  assert.match(html, /id="public-awards"/);
  assert.match(js, /title\.textContent = award\.awardName/);
  assert.match(js, /details\.textContent = \[award\.description/);
  assert.match(html, /id="participant-rules-card"/);
  assert.match(html, /title="There Is No Team, It Is a YOLO slideshow"/);
  assert.match(html, /src="\/resources\/yolo-slideshow"/);
  assert.match(html, /href="\/resources\/yolo-decision-architecture" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /Architectural content describing the decision tree administrators use when setting up a new YOLO event\./);
  assert.match(html, /id="rules-slideshow-toggle"[^>]*aria-expanded="false"/);
  assert.match(html, /The YOLO Novella/);
  assert.match(html, /href="\/resources\/yolo-novella\.pdf"[^>]*download/);
  assert.match(html, /href="\/resources\/yolo-scenario-workbook\.xlsm"[^>]*download/);
  assert.match(html, /href="\/resources\/participant-materials\.zip"[^>]*download/);
  assert.match(css, /\.rules-slideshow-frame\s*\{[^}]*height:\s*240px/s);
  assert.match(css, /\.rules-slideshow-frame--expanded\s*\{[^}]*height:\s*min\(72vh,\s*820px\)/s);
  assert.match(css, /@media\(max-width:650px\)[\s\S]*?\.rules-material-actions\{[^}]*flex-direction:\s*column/);
  assert.match(js, /rules-slideshow-toggle/);
  assert.match(js, /rules-slideshow-frame--expanded/);
});

test('participant reader defaults to a read-only view with session-aware gateway controls and hidden write controls', async () => {
  const html = await readFile(new URL('../src/participant-viewer/viewer.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../src/participant-viewer/viewer.js', import.meta.url), 'utf8');
  assert.match(html, /id="connect-feed"[^>]*hidden/);
  assert.match(html, /id="signout"[^>]*hidden/);
  for (const selector of ['participant-chat-card', 'participant-support-card', 'participant-reward-card',
    'participant-correction-card', 'replay-upload-card', 'screenshot-evidence-card', 'participant-result-card']) {
    assert.match(html, new RegExp(`class="[^"]*\\b${selector}\\b[^"]*"[^>]*hidden`));
  }
  assert.match(js, /setReadOnlyGatewayMode\(true\)/);
  const readOnlySelectors = js.match(/for \(const selector of \[([\s\S]*?)\]\) \{/);
  assert.ok(readOnlySelectors, 'read-only mode should have an explicit control list');
  assert.doesNotMatch(readOnlySelectors[1], /\.replay-upload-card/);
  assert.match(js, /replayUploadCard\.hidden = !replayUploadAvailable/);
  assert.match(js, /const canConnect = liveGatewayAvailable && Boolean\(eventProfileSelect\?\.value\) && !sessionActive/);
  assert.match(js, /if \(connectFeedButton\) connectFeedButton\.hidden = !canConnect/);
  assert.match(js, /if \(signoutButton\) signoutButton\.hidden = !sessionActive/);
  assert.match(html, /id="signed-update-import"/);
});

test('participant reader copy distinguishes read-only results from enabled private submissions', async () => {
  const html = await readFile(new URL('../src/participant-viewer/viewer.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../src/participant-viewer/viewer.js', import.meta.url), 'utf8');
  assert.match(html, /Tournament results are read-only\./);
  assert.match(html, /submit checklist-approved evidence through this viewer’s private intake/);
  assert.doesNotMatch(html, /This viewer does not upload files/);
  assert.match(html, /can submit evidence or send private participant messages only when those options are enabled/);
  assert.match(html, /Connect to the tournament to see whether evidence submission is available/);
  assert.match(js, /Choose the game installation folder to find and send an allowed replay/);
  assert.match(js, /File or folder selection was cancelled/);
  assert.match(html, /The full log stays on this computer; only the configured Damage or Kills value is sent to DWBOT for review/);
  assert.match(html, /id="first-log-score-file"/);
  assert.doesNotMatch(html, /id="python-log-file"|id="battle-log-source-path"|newest available <code>python\.log<\/code>/);
  assert.doesNotMatch(js, /Allowed replay and python\.log files may be sent separately or together/);
  assert.doesNotMatch(html, /This viewer cannot run commands or send messages for you/);
});

test('participant reader prepares only fixed slideshow and material downloads with safe headers', async () => {
  const cases = [
    ['/resources/yolo-slideshow', 'text/html', 'There_Is_No_Team_It_Is_A_YOLO_Slideshow_7s_Rules_and_Tactics_Controls_Fixed'],
    ['/resources/yolo-decision-architecture', 'text/html', ''],
    ['/resources/yolo-novella.pdf', 'application/pdf', 'The_YOLO_Novella.pdf'],
    ['/resources/yolo-scenario-workbook.xlsm', 'application/vnd.ms-excel.sheet.macroEnabled.12', 'YOLO_Scoring_Scenario.xlsm'],
    ['/resources/participant-materials.zip', 'application/zip', 'YOLO_Participant_Reading_Materials.zip'],
  ];
  for (const [route, mime, downloadName] of cases) {
    const resource = await loadParticipantResource(route);
    assert.ok(resource, route);
    assert.match(resource.contentType, new RegExp(mime.replace(/[.+]/g, '\\$&')));
    if (route.endsWith('.pdf') || route.endsWith('.xlsm') || route.endsWith('.zip')) assert.ok(resource.contentDisposition?.includes(downloadName), route);
    const bytes = resource.bytes;
    assert.ok(bytes.length > 1000, `${route} should not be an empty placeholder`);
    if (route.endsWith('.pdf')) assert.equal(Buffer.from(bytes.subarray(0, 5)).toString('ascii'), '%PDF-');
    if (route.endsWith('.xlsm') || route.endsWith('.zip')) assert.equal(Buffer.from(bytes.subarray(0, 2)).toString('ascii'), 'PK');
    if (route.endsWith('yolo-slideshow')) {
      assert.match(resource.contentSecurityPolicy || '', /frame-ancestors 'self'/);
      assert.match(resource.contentSecurityPolicy || '', /script-src 'unsafe-inline'/);
      assert.match(resource.frameOptions || '', /SAMEORIGIN/i);
    }
    if (route.endsWith('yolo-decision-architecture')) {
      assert.match(resource.contentSecurityPolicy || '', /script-src 'none'/);
      assert.match(resource.contentSecurityPolicy || '', /connect-src 'none'/);
      assert.match(resource.frameOptions || '', /DENY/i);
      assert.doesNotMatch(Buffer.from(bytes).toString('utf8'), /<script\b/i);
    }
  }
  assert.equal(await loadParticipantResource('/resources/..%2f..%2fpackage.json'), null);
  assert.equal(await loadParticipantResource('/resources/yolo-novella.pdf/extra'), null);
});

test('participant material manifest hashes match the files served from the reader', async () => {
  const manifest = JSON.parse(await readFile(new URL('../src/participant-viewer/resources/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.resources.find((item) => item.id === 'yolo-novella')?.file, 'The_YOLO_Novella.pdf');
  for (const resource of manifest.resources) {
    const bytes = await readFile(new URL(`../src/participant-viewer/resources/${resource.file}`, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), resource.sha256.toLowerCase(), resource.id);
    assert.equal(bytes.length, resource.bytes, resource.id);
  }
  const archive = await readFile(new URL('../src/participant-viewer/resources/YOLO_Participant_Reading_Materials.zip', import.meta.url));
  assert.equal(archive.length, manifest.participantMaterialsArchive.bytes);
  assert.equal(createHash('sha256').update(archive).digest('hex'), manifest.participantMaterialsArchive.sha256);
});
