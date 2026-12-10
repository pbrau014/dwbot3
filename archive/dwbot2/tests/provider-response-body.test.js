import test from 'node:test';
import assert from 'node:assert/strict';
import { readBoundedResponseText } from '../src/ocr/provider-response-body.js';

test('rejects declared oversized response bodies before reading them', async () => {
  let bodyRead = false;
  const response = {
    headers: new Headers({ 'content-length': '101' }),
    body: null,
    async text() { bodyRead = true; return 'not read'; },
  };
  await assert.rejects(() => readBoundedResponseText(response, 100, 'synthetic_provider'),
    (error) => error.code === 'provider_response_too_large');
  assert.equal(bodyRead, false);
});

test('cancels a streamed response as soon as received bytes exceed the limit', async () => {
  let emitted = 0;
  let cancelled = false;
  const response = new Response(new ReadableStream({
    pull(controller) {
      emitted += 1;
      if (emitted <= 3) controller.enqueue(new Uint8Array(40));
      else controller.close();
    },
    cancel() { cancelled = true; },
  }));
  await assert.rejects(() => readBoundedResponseText(response, 100, 'synthetic_provider'),
    (error) => error.code === 'provider_response_too_large');
  assert.equal(emitted, 3);
  assert.equal(cancelled, true);
});

test('decodes a bounded response body without changing its text', async () => {
  const response = new Response('\r\n{"text":"synthetic"}\n', { status: 200 });
  assert.equal(await readBoundedResponseText(response, 100, 'synthetic_provider'), '\r\n{"text":"synthetic"}\n');
});

test('maps a timed out response stream to provider_timeout', async () => {
  const response = new Response(new ReadableStream({
    pull(controller) { controller.error(Object.assign(new Error('synthetic timeout'), { name: 'TimeoutError' })); },
  }));
  await assert.rejects(() => readBoundedResponseText(response, 100, 'synthetic_provider'),
    (error) => error.code === 'provider_timeout');
});

test('maps a broken response stream to provider_network_error', async () => {
  const response = new Response(new ReadableStream({
    pull(controller) { controller.error(new Error('synthetic stream failure')); },
  }));
  await assert.rejects(() => readBoundedResponseText(response, 100, 'synthetic_provider'),
    (error) => error.code === 'provider_network_error');
});
