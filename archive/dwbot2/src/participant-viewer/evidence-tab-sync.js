const CHANNEL_NAME = 'dwbot-participant-evidence-v1';
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const STATES = new Set(['pending', 'cleared']);

function makeSenderId(cryptoObject) {
  try {
    if (typeof cryptoObject?.randomUUID === 'function') return cryptoObject.randomUUID();
  } catch {}
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createEvidenceTabSync({ BroadcastChannelImpl = globalThis.BroadcastChannel, cryptoObject = globalThis.crypto, onChange = () => {} } = {}) {
  if (typeof onChange !== 'function') throw new TypeError('Evidence tab-change handler is required.');
  if (typeof BroadcastChannelImpl !== 'function') return Object.freeze({ available: false, publish() {}, close() {} });

  let channel;
  try { channel = new BroadcastChannelImpl(CHANNEL_NAME); }
  catch { return Object.freeze({ available: false, publish() {}, close() {} }); }
  const senderId = makeSenderId(cryptoObject);
  let closed = false;

  channel.onmessage = (event) => {
    const message = event?.data;
    if (!message || typeof message !== 'object' || Array.isArray(message) ||
        Object.keys(message).sort().join(',') !== 'eventCode,senderId,state,version' ||
        message.version !== 1 || message.senderId === senderId || typeof message.senderId !== 'string' || message.senderId.length > 80 ||
        !EVENT_CODE.test(message.eventCode || '') || !STATES.has(message.state)) return;
    try { Promise.resolve(onChange(message.eventCode, message.state)).catch(() => {}); } catch {}
  };

  return Object.freeze({
    available: true,
    publish(eventCode, state) {
      if (closed || !EVENT_CODE.test(eventCode || '') || !STATES.has(state)) return false;
      try { channel.postMessage({ version: 1, senderId, eventCode, state }); return true; }
      catch { return false; }
    },
    close() {
      if (closed) return;
      closed = true;
      channel.onmessage = null;
      try { channel.close(); } catch {}
    },
  });
}
