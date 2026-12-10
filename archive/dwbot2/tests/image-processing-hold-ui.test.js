import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../src/ui/index.html', import.meta.url), 'utf8');
const app = await readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8');
const start = await readFile(new URL('../src/runtime/start.js', import.meta.url), 'utf8');
const server = await readFile(new URL('../src/runtime/http-server.js', import.meta.url), 'utf8');
const prerequisites = await readFile(new URL('../src/application/organizer-setup-prerequisites.js', import.meta.url), 'utf8');

test('participant screenshot intake remains hidden and server rejects it while image processing is held', () => {
  assert.match(html, /id="image-intake"[^>]*hidden/);
  assert.match(server, /Image processing and OCR are on hold/);
  assert.doesNotMatch(app, /image-intake'\)\.hidden = false/);
});

test('participant result text describes replay processing instead of implying OCR is active', () => {
  assert.match(html, /Replay candidates, identity status, authorized corrections, and score details/);
  assert.doesNotMatch(html, /After OCR, the result view/);
});

test('owner setup and startup report OCR as held without loading OCR credentials or showing OCR prerequisites', () => {
  assert.doesNotMatch(html, /Image recognition and all OCR readers\/providers are on indefinite hold/);
  assert.doesNotMatch(html, /online providers are enabled by default/i);
  assert.doesNotMatch(app, /Online OCR providers are enabled by default/);
  assert.doesNotMatch(start, /Online OCR providers are enabled by default/);
  assert.doesNotMatch(start, /createProviderCredentialRuntime/);
  assert.doesNotMatch(start, /providerCredentialStatus/);
  assert.match(start, /Image recognition and all OCR readers\/providers remain on indefinite hold/);
  assert.doesNotMatch(server, /providerCredentialStatus:\s*options\.providerCredentialStatus/);
  assert.doesNotMatch(prerequisites, /online-provider-credentials|ocr-provider-usage-controls/);
  assert.doesNotMatch(html, /Online OCR provider credentials present|OCR provider account and usage controls/i);
});
