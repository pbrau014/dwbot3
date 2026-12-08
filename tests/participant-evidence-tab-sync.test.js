import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvidenceTabSync } from '../src/participant-viewer/evidence-tab-sync.js';

function channelBus() {
  const channels = new Set();
  class SyntheticBroadcastChannel {
    constructor(name) { this.name = name; this.onmessage = null; channels.add(this); }
    postMessage(data) {
      for (const peer of channels) if (peer !== this && peer.name === this.name) peer.onmessage?.({ data: structuredClone(data) });
    }
    close() { channels.delete(this); }
  }
  return SyntheticBroadcastChannel;
}

test('Reader tabs receive only validated pending-state notices and close their channel cleanly', () => {
  const BroadcastChannelImpl = channelBus();
  const received = [];
  const first = createEvidenceTabSync({ BroadcastChannelImpl, cryptoObject: { randomUUID: () => 'tab-one' } });
  const second = createEvidenceTabSync({ BroadcastChannelImpl, cryptoObject: { randomUUID: () => 'tab-two' }, onChange: (...args) => received.push(args) });
  const sender = new BroadcastChannelImpl('dwbot-participant-evidence-v1');
  try {
    assert.equal(first.available, true);
    assert.equal(first.publish('EVENT_1', 'pending'), true);
    assert.deepEqual(received, [['EVENT_1', 'pending']]);
    sender.postMessage({ version: 1, senderId: 'other-tab', eventCode: 'EVENT_1', state: 'cleared' });
    sender.postMessage({ version: 1, senderId: 'other-tab', eventCode: '../EVENT', state: 'pending' });
    sender.postMessage({ version: 1, senderId: 'other-tab', eventCode: 'EVENT_1', state: 'pending', token: 'must-ignore' });
    assert.deepEqual(received, [['EVENT_1', 'pending'], ['EVENT_1', 'cleared']]);
    second.close();
    assert.equal(first.publish('EVENT_1', 'cleared'), true);
    assert.deepEqual(received, [['EVENT_1', 'pending'], ['EVENT_1', 'cleared']]);
  } finally { first.close(); second.close(); sender.close(); }
});

test('Reader tab sync degrades safely when BroadcastChannel is unavailable', () => {
  const sync = createEvidenceTabSync({ BroadcastChannelImpl: null });
  assert.equal(sync.available, false);
  assert.equal(sync.publish('EVENT_1', 'pending'), undefined);
  assert.doesNotThrow(() => sync.close());
});
