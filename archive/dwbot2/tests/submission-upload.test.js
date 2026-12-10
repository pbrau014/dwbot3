import test from 'node:test';
import assert from 'node:assert/strict';
const uploadModule = await import('../src/ui/submission-upload.js').catch(() => ({}));
const controllerFactory = uploadModule.createSubmissionUploadController;
function createSubmissionUploadController(options) {
  assert.equal(typeof controllerFactory, 'function', 'submission upload controller must be implemented');
  return controllerFactory(options);
}

class FakeXhr {
  static instances = [];
  constructor() { this.events = new Map(); this.upload = { events: new Map(), addEventListener: (name, callback) => this.upload.events.set(name, callback) }; FakeXhr.instances.push(this); }
  addEventListener(name, callback) { this.events.set(name, callback); }
  open(method, url) { this.method = method; this.url = url; }
  setRequestHeader(name, value) { (this.headers ||= {})[name] = value; }
  send(body) { this.body = body; }
  abort() { this.events.get('abort')?.(); }
  progress(loaded, total) { this.upload.events.get('progress')?.({ lengthComputable: true, loaded, total }); }
  finish(status, result) { this.status = status; this.responseText = JSON.stringify(result); this.events.get('load')?.(); }
  fail() { this.events.get('error')?.(); }
}

const testFile = () => new File([Buffer.from('synthetic image bytes')], 'synthetic.png', { type: 'image/png' });
const input = (file, overrides = {}) => ({
  file, sessionToken: 'opaque-session-token', eventId: 'event-synthetic', participantId: 'participant-synthetic',
  consentNoticeVersion: 'notice-1', ...overrides,
});

test('reuses the same idempotency key for an interrupted retry of the same image and event', async () => {
  FakeXhr.instances.length = 0;
  const controller = createSubmissionUploadController({ xhrFactory: () => new FakeXhr(), idFactory: () => 'request-key-1' });
  const file = testFile();
  const first = controller.startUpload(input(file));
  first.cancel();
  await assert.rejects(first.promise, (error) => error.code === 'upload_cancelled');
  const retry = controller.startUpload(input(file));
  assert.equal(retry.idempotencyKey, first.idempotencyKey);
  assert.equal(retry.idempotencyKey, 'request-key-1');
  assert.equal(retry.xhr.body.get('idempotencyKey'), first.idempotencyKey);
  assert.equal(retry.xhr.headers['x-dwbot-session-token'], 'opaque-session-token');
  retry.xhr.finish(202, { submissionId: 'submission-1' });
  assert.deepEqual(await retry.promise, { submissionId: 'submission-1' });
});

test('reports byte upload progress and creates separate request keys for different event contexts', async () => {
  FakeXhr.instances.length = 0;
  let nextId = 0;
  const controller = createSubmissionUploadController({ xhrFactory: () => new FakeXhr(), idFactory: () => `request-key-${++nextId}` });
  const file = testFile();
  let progress;
  const first = controller.startUpload(input(file), (value) => { progress = value; });
  first.xhr.progress(25, 100);
  assert.deepEqual(progress, { loaded: 25, total: 100, percent: 25 });
  first.xhr.finish(202, { submissionId: 'submission-1' });
  await first.promise;
  const otherEvent = controller.startUpload(input(file, { eventId: 'event-other' }));
  assert.notEqual(otherEvent.idempotencyKey, first.idempotencyKey);
  otherEvent.cancel();
  await assert.rejects(otherEvent.promise, (error) => error.code === 'upload_cancelled');
});

test('reports an uncertain network outcome distinctly so the UI can offer a safe retry', async () => {
  FakeXhr.instances.length = 0;
  const controller = createSubmissionUploadController({ xhrFactory: () => new FakeXhr(), idFactory: () => 'request-key-1' });
  const upload = controller.startUpload(input(testFile()));
  upload.xhr.fail();
  await assert.rejects(upload.promise, (error) => error.code === 'upload_outcome_uncertain');
});

test('uploads a replay-only collection without an image consent field and retries with the same idempotency key', async () => {
  FakeXhr.instances.length = 0;
  const controller = createSubmissionUploadController({ xhrFactory: () => new FakeXhr(), idFactory: () => 'replay-request-1' });
  const replayFile = new File([Buffer.from('synthetic replay')], 'battle.wowsreplay', { type: 'application/x-world-of-warships-replay' });
  const request = {
    collection: true, imageFile: null, replayFile, eventId: 'event-synthetic', participantId: 'participant-synthetic',
    consentNoticeVersion: null, sessionToken: 'opaque-session-token',
  };
  const first = controller.startUpload(request);
  assert.equal(first.xhr.url, '/api/score-collections');
  assert.equal(first.xhr.body.has('image'), false);
  assert.equal(first.xhr.body.get('replay').name, 'battle.wowsreplay');
  assert.equal(first.xhr.body.has('consentNoticeVersion'), false);
  first.cancel();
  await assert.rejects(first.promise, (error) => error.code === 'upload_cancelled');
  const retry = controller.startUpload(request);
  assert.equal(retry.idempotencyKey, first.idempotencyKey);
  retry.xhr.finish(202, { submissionId: 'submission-replay' });
  assert.deepEqual(await retry.promise, { submissionId: 'submission-replay' });
});

test('uploads combined replay and image in one collection with the configured image notice', async () => {
  FakeXhr.instances.length = 0;
  const controller = createSubmissionUploadController({ xhrFactory: () => new FakeXhr(), idFactory: () => 'combined-request-1' });
  const imageFile = testFile();
  const replayFile = new File([Buffer.from('synthetic replay')], 'battle.wowsreplay');
  const upload = controller.startUpload({
    collection: true, imageFile, replayFile, eventId: 'event-synthetic', participantId: 'participant-synthetic',
    consentNoticeVersion: 'notice-1', sessionToken: 'opaque-session-token',
  });
  assert.equal(upload.xhr.body.get('image').name, 'synthetic.png');
  assert.equal(upload.xhr.body.get('replay').name, 'battle.wowsreplay');
  assert.equal(upload.xhr.body.get('consentNoticeVersion'), 'notice-1');
  upload.cancel();
  await assert.rejects(upload.promise, (error) => error.code === 'upload_cancelled');
});
