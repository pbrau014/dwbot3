function uploadError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

export function createSubmissionUploadController({
  xhrFactory = () => new XMLHttpRequest(),
  formDataFactory = () => new FormData(),
  idFactory = () => crypto.randomUUID(),
} = {}) {
  const keysByFile = new WeakMap();
  const noCompanionFile = Object.freeze({});

  function keyFor(file, companion, eventId, participantId, consentNoticeVersion) {
    let companionKeys = keysByFile.get(file);
    if (!companionKeys) {
      companionKeys = new WeakMap();
      keysByFile.set(file, companionKeys);
    }
    let contextKeys = companionKeys.get(companion);
    if (!contextKeys) { contextKeys = new Map(); companionKeys.set(companion, contextKeys); }
    const context = JSON.stringify([eventId, participantId, consentNoticeVersion]);
    if (!contextKeys.has(context)) contextKeys.set(context, idFactory());
    return contextKeys.get(context);
  }

  function startUpload({ eventId, participantId, consentNoticeVersion, sessionToken, file, imageFile = file, replayFile = null, collection = false }, onProgress = () => {}) {
    if ((!imageFile || typeof imageFile !== 'object') && (!replayFile || typeof replayFile !== 'object')) {
      throw new TypeError('An image or replay file is required.');
    }
    const required = { eventId, participantId, sessionToken };
    if (!collection || imageFile) required.consentNoticeVersion = consentNoticeVersion;
    for (const [name, value] of Object.entries(required)) {
      if (typeof value !== 'string' || !value.trim()) throw new TypeError(name + ' is required.');
    }
    const primaryFile = imageFile || replayFile;
    const companionFile = imageFile && replayFile ? replayFile : noCompanionFile;
    const idempotencyKey = keyFor(primaryFile, companionFile, eventId, participantId, consentNoticeVersion || 'replay-only');
    const body = formDataFactory();
    body.append('eventId', eventId);
    body.append('participantId', participantId);
    body.append('idempotencyKey', idempotencyKey);
    if (consentNoticeVersion) body.append('consentNoticeVersion', consentNoticeVersion);
    if (imageFile) body.append('image', imageFile, imageFile.name || 'screenshot');
    if (replayFile) body.append('replay', replayFile, replayFile.name || 'battle.wowsreplay');

    const xhr = xhrFactory();
    xhr.open('POST', collection ? '/api/score-collections' : '/api/submissions');
    xhr.setRequestHeader('x-dwbot-session-token', sessionToken);
    xhr.setRequestHeader('accept', 'application/json');
    const promise = new Promise((resolve, reject) => {
      xhr.upload.addEventListener('progress', (event) => {
        if (!event.lengthComputable || !Number.isFinite(event.loaded) || !Number.isFinite(event.total) || event.total <= 0) return;
        onProgress({ loaded: event.loaded, total: event.total, percent: Math.min(100, Math.round(event.loaded / event.total * 100)) });
      });
      xhr.addEventListener('load', () => {
        let response = {};
        try { response = JSON.parse(xhr.responseText || '{}'); } catch { response = {}; }
        if (xhr.status >= 200 && xhr.status < 300) resolve(response);
        else reject(uploadError(response.error || 'upload_failed'));
      });
      xhr.addEventListener('error', () => reject(uploadError('upload_outcome_uncertain')));
      xhr.addEventListener('abort', () => reject(uploadError('upload_cancelled')));
      xhr.send(body);
    });
    return Object.freeze({ idempotencyKey, xhr, promise, cancel: () => xhr.abort() });
  }

  return Object.freeze({ startUpload });
}
