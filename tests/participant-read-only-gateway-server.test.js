import test from 'node:test';
import assert from 'node:assert/strict';
import { startParticipantReadOnlyGatewayServer } from '../src/runtime/participant-read-only-gateway-server.js';

const gateway = { dispatch: async () => ({ status: 200, body: { state: 'ready' } }), getStatus: () => ({ state: 'ready' }), close() {} };

test('participant gateway refuses non-loopback binds before opening a listener', async () => {
  await assert.rejects(startParticipantReadOnlyGatewayServer({ gateway, host: '0.0.0.0', port: 0 }), /loopback/);
  await assert.rejects(startParticipantReadOnlyGatewayServer({ gateway, host: '192.168.1.20', port: 54432 }), /loopback/);
});

test('participant gateway validates its port without opening a listener', async () => {
  await assert.rejects(startParticipantReadOnlyGatewayServer({ gateway, port: 65536 }), /port is invalid/);
});

test('participant gateway accepts only explicit exact hosts for a proxied route', async () => {
  await assert.rejects(startParticipantReadOnlyGatewayServer({ gateway, allowedHosts: ['*'] }), /allowed host is invalid/);
  await assert.rejects(startParticipantReadOnlyGatewayServer({ gateway, allowedHosts: ['good.example', 'good.example'] }), /must be unique/);
});

test('gateway streams bounded binary replay bodies to the authenticated dispatch handler', async (t) => {
  let received = null;
  const uploadGateway = {
    getStatus: () => ({ state: 'ready' }),
    async dispatch(request) {
      try {
        received = await request.readReplayPackage(10);
        return { status: 202, body: { bytes: received.length } };
      } catch (error) {
        return { status: error.status, body: { error: error.code } };
      }
    },
  };
  const server = await startParticipantReadOnlyGatewayServer({ gateway: uploadGateway });
  t.after(() => server.close());
  const headers = { 'content-type': 'application/vnd.dwbot.replay-package', 'x-dwbot-idempotency-key': 'synthetic-replay-1234' };
  const accepted = await fetch(server.baseUrl + '/v1/events/SYN/replay-submissions', {
    method: 'POST', headers, body: Buffer.from([1, 2, 3, 4]),
  });
  assert.equal(accepted.status, 202);
  assert.deepEqual([...received], [1, 2, 3, 4]);
  const oversized = await fetch(server.baseUrl + '/v1/events/SYN/replay-submissions', {
    method: 'POST', headers, body: Buffer.alloc(11),
  });
  assert.equal(oversized.status, 413);
});
