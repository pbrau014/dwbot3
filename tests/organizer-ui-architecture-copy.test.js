import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('owner interface presents the signed-reader route and conditionally reveals live gateway guidance', async () => {
  const html = await readFile(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const viewer = await readFile(new URL('../src/participant-viewer/viewer.js', import.meta.url), 'utf8');
  const viewerCss = await readFile(new URL('../src/participant-viewer/viewer.css', import.meta.url), 'utf8');
  const viewerHtml = await readFile(new URL('../src/participant-viewer/viewer.html', import.meta.url), 'utf8');
  const pilotSetup = await readFile(new URL('../src/ui/pilot-setup.js', import.meta.url), 'utf8');
  assert.ok(html.indexOf('id="pilot-setup-view"') < html.indexOf('id="organizer-setup-view"'), 'the Pilot format chooser should precede the hidden legacy setup');
  assert.match(pilotSetup, /One-night or four-night tournament\?/);
  assert.match(html, /Downloadable signed update file/);
  assert.match(html, /Signed update text to copy/);
  assert.match(html, /id="participant-gateway-route-controls"[^>]*hidden/,
    'live gateway controls remain hidden until the organizer selects that route');
  assert.match(app, /participant-gateway-route-controls'\)\.hidden = !liveViewerSelected/);
  assert.match(viewer, /const canConnect = liveGatewayAvailable && Boolean\(eventProfileSelect\?\.value\) && !sessionActive/,
    'a configured live gateway must expose its connect action only for a selected profile without an active session');
  assert.match(viewer, /connectFeedButton\.hidden = !canConnect/);
  assert.doesNotMatch(viewerCss, /#(?:access-form|connect-feed|signout|read-only-gateway-notice)(?!\[hidden\])[^{}]*\{[^}]*display\s*:\s*none\s*!important/i,
    'the live connection, one-use-code form, sign-out button, and read-only notice must remain revealable');
  assert.match(viewerCss, /#access-form\[hidden\][^{]*\{display:none!important\}/,
    'the one-use-code form must remain hidden until the participant chooses to connect');
  assert.match(viewerHtml, /Connect to organizer/);
  assert.match(html, /Discord applies these permissions to GhostFace's server role/i);
  assert.match(html, /may also apply in other channels unless channel permissions deny them/i);
  assert.match(html, /Manage Channels is a server-level permission/i);
  assert.match(html, /review GhostFace's role and channel access in Discord after setup/i);
  assert.match(app, /discordAuthorizationFlowGuard\.begin\(/);
  assert.ok((app.match(/discordAuthorizationFlowGuard\.isCurrent\(/g) || []).length >= 4,
    'both Discord authorization requests must discard stale success and error responses');
});
