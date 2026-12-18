import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { loadParticipantResource } from '../src/participant-viewer/server.js';
import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

test('owner resource refresh: independently verify byte-level SHA-256 and ZIP inventory', async (t) => {
  const directory = new URL('../src/participant-viewer/resources/', import.meta.url);
  for (const entry of (await readdir(directory)).sort()) {
    const bytes = await readFile(new URL(entry, directory));
    t.diagnostic(JSON.stringify({ file: entry, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }));
  }
  const python = process.env.DWBOT_TEST_PYTHON_EXECUTABLE || (process.platform === 'win32' ? 'python' : 'python3');
  const audit = spawnSync(python, ['-c', [
    'import hashlib, json, pathlib, sys, zipfile',
    'root = pathlib.Path(sys.argv[1])',
    'for p in sorted(root.iterdir()):',
    '    if p.is_file():',
    '        with p.open("rb") as stream: digest = hashlib.file_digest(stream, "sha256").hexdigest()',
    '        print(json.dumps({"independentFile": p.name, "bytes": p.stat().st_size, "sha256": digest}))',
    'with zipfile.ZipFile(root / "YOLO_Participant_Reading_Materials.zip") as z:',
    '    entries = z.infolist()',
    '    if len(entries) > 500 or sum(i.file_size for i in entries) > 1073741824: raise ValueError("Archive exceeds inspection bounds")',
    '    for i in entries:',
    '        if i.is_dir(): continue',
    '        with z.open(i) as stream: digest = hashlib.file_digest(stream, "sha256").hexdigest()',
    '        print(json.dumps({"zipMember": i.filename, "bytes": i.file_size, "sha256": digest}))',
    '    original = z.read("yoloNovella/Three-Class-Playbook.html")',
    '    normalized = original.replace(b"\\r\\n", b"\\n")',
    '    if normalized != (root / "Three-Class-Playbook.html").read_bytes(): raise ValueError("Standalone playbook differs from the original beyond line endings")',
    '    print(json.dumps({"playbookOriginalBytes": len(original), "sha256": hashlib.sha256(original).hexdigest(), "normalizedSha256": hashlib.sha256(normalized).hexdigest()}))',
  ].join('\n'), fileURLToPath(directory)], { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout: 180000 });
  assert.ifError(audit.error);
  assert.equal(audit.status, 0, audit.stderr);
  const verified = audit.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
  const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
  const archive = manifest.participantMaterialsArchive;
  for (const record of [...manifest.resources, archive]) {
    const actual = verified.find((entry) => entry.independentFile === record.file);
    assert.deepEqual(actual, { independentFile: record.file, bytes: record.bytes, sha256: record.sha256 });
  }
  assert.deepEqual(verified.filter((entry) => entry.zipMember).map(({zipMember, ...entry}) => ({file: zipMember, ...entry})), archive.members);
  assert.deepEqual(archive.members.map((entry) => entry.file), archive.contents);
  const playbook = manifest.resources.find((item) => item.id === 'three-class-playbook');
  assert.deepEqual(verified.find((entry) => entry.playbookOriginalBytes), { playbookOriginalBytes: playbook.sourceBytes, sha256: playbook.sourceSha256, normalizedSha256: playbook.sha256 });
  for (const line of verified) t.diagnostic(JSON.stringify(line));
  const grep = spawnSync('git', ['grep', '-l', '-I', '-e', 'YOLO_Decision_Architecture.html', '-e', 'YOLO_Scoring_Scenario.xlsm', '-e', 'yolo-decision-architecture', '--', 'src', 'scripts', 'tests', 'packaging', ':(exclude)src/participant-viewer/resources/**', ':(exclude)tests/participant-reader-materials.test.js'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout: 60000
  });
  assert.ifError(grep.error);
  assert.equal(grep.status, 1, `Unexpected active legacy references or git error: ${grep.stdout}\n${grep.stderr}`);
});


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
  assert.match(html, /href="\/resources\/three-class-playbook\.html" download="Three-Class-Playbook\.html"/);
  assert.match(html, /Three-Class Playbook/);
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
  assert.match(html, /separately confirm sending a complete replay or a required screenshot/);
  assert.match(js, /Send the complete replay .*allow retries/);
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
    ['/resources/three-class-playbook.html', 'text/html', 'Three-Class-Playbook.html'],
    ['/resources/yolo-novella.pdf', 'application/pdf', 'The_YOLO_Novella.pdf'],
    ['/resources/yolo-scenario-workbook.xlsm', 'application/vnd.ms-excel.sheet.macroEnabled.12', 'ExcelScoreCalculator.xlsm'],
    ['/resources/participant-materials.zip', 'application/zip', 'YOLO_Participant_Reading_Materials.zip'],
  ];
  for (const [route, mime, downloadName] of cases) {
    const resource = await loadParticipantResource(route);
    assert.ok(resource, route);
    assert.match(resource.contentType, new RegExp(mime.replace(/[.+]/g, '\\$&')));
    if (!route.endsWith('yolo-slideshow')) assert.equal(resource.contentDisposition, `attachment; filename="${downloadName}"`, route);
    const bytes = resource.bytes;
    assert.ok(bytes.length > 1000, `${route} should not be an empty placeholder`);
    if (route.endsWith('.pdf')) assert.equal(Buffer.from(bytes.subarray(0, 5)).toString('ascii'), '%PDF-');
    if (route.endsWith('.xlsm') || route.endsWith('.zip')) assert.equal(Buffer.from(bytes.subarray(0, 2)).toString('ascii'), 'PK');
    if (route.endsWith('yolo-slideshow')) {
      assert.match(resource.contentSecurityPolicy || '', /frame-ancestors 'self'/);
      assert.match(resource.contentSecurityPolicy || '', /script-src 'unsafe-inline'/);
      assert.match(resource.frameOptions || '', /SAMEORIGIN/i);
    }
    if (route.endsWith('three-class-playbook.html')) {
      assert.match(resource.contentSecurityPolicy || '', /script-src 'none'/);
      assert.match(resource.contentSecurityPolicy || '', /connect-src 'none'/);
      assert.match(resource.frameOptions || '', /DENY/i);
      assert.match(resource.contentSecurityPolicy || '', /sandbox/);
    }
  }
  assert.equal(await loadParticipantResource('/resources/yolo-decision-architecture'), null);
  assert.equal(await loadParticipantResource('/resources/..%2f..%2fpackage.json'), null);
  assert.equal(await loadParticipantResource('/resources/yolo-novella.pdf/extra'), null);
});

test('participant material manifest hashes match the files served from the reader', async () => {
  const manifest = JSON.parse(await readFile(new URL('../src/participant-viewer/resources/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.resources.find((item) => item.id === 'yolo-novella')?.file, 'The_YOLO_Novella.pdf');
  assert.deepEqual(manifest.resources.map((item) => item.file).sort(), (await readdir(new URL('../src/participant-viewer/resources/', import.meta.url))).filter((file) => file !== 'manifest.json' && file !== 'YOLO_Participant_Reading_Materials.zip').sort());
  for (const resource of manifest.resources) {
    const bytes = await readFile(new URL(`../src/participant-viewer/resources/${resource.file}`, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), resource.sha256.toLowerCase(), resource.id);
    assert.equal(bytes.length, resource.bytes, resource.id);
  }
  const archive = await readFile(new URL('../src/participant-viewer/resources/YOLO_Participant_Reading_Materials.zip', import.meta.url));
  assert.equal(archive.length, manifest.participantMaterialsArchive.bytes);
  assert.equal(createHash('sha256').update(archive).digest('hex'), manifest.participantMaterialsArchive.sha256);
});
