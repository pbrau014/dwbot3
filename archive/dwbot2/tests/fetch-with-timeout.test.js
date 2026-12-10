import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fetchWithTimeout } from '../src/ui/fetch-with-timeout.js';

test('fetchWithTimeout aborts a stalled local request and reports a stable timeout code', async () => {
  const stalledFetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  await assert.rejects(fetchWithTimeout(stalledFetch, '/api/setup/questionnaire', {}, 5), (error) => {
    assert.equal(error.message, 'request_timed_out');
    assert.equal(error.code, 'request_timed_out');
    return true;
  });
});

test('fetchWithTimeout returns a prompt response without aborting it', async () => {
  const expected = { ok: true };
  const fetchImpl = async (_url, { signal }) => {
    assert.equal(signal.aborted, false);
    return expected;
  };
  assert.equal(await fetchWithTimeout(fetchImpl, '/api/setup/questionnaire', {}, 100), expected);
});

test('fetchWithTimeout preserves unrelated request failures', async () => {
  const failure = new Error('connection refused');
  await assert.rejects(fetchWithTimeout(async () => { throw failure; }, '/api/setup/questionnaire', {}, 100), (error) => error === failure);
});

test('fetchWithTimeout forwards caller cancellation and preserves its error', async () => {
  const caller = new AbortController();
  const failure = new Error('screen closed');
  const request = fetchWithTimeout((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }), '/api/setup/questionnaire', { signal: caller.signal }, 1000);
  caller.abort(failure);
  await assert.rejects(request, (error) => error === failure);
});

test('new organizer entry opens the shared one question tournament format chooser', async () => {
  const app = await readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const setup = await readFile(new URL('../src/ui/pilot-setup.js', import.meta.url), 'utf8');
  assert.match(app, /mountPilotSetup/);
  assert.match(setup, /One-night or four-night tournament/);
  assert.match(setup, /One night/);
  assert.match(setup, /Four nights/);
  assert.match(setup, /four-night-organizer\.js/);
  assert.match(setup, /single-night-organizer\.js/);
});
