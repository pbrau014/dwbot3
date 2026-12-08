import { WebSocket, WebSocketServer } from 'ws';

const DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_WEBSOCKET_CONTROL_BYTES = 125;

function decodePong(data) {
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        !Number.isSafeInteger(parsed.sequence) || parsed.sequence < 1 ||
        typeof parsed.nonce !== 'string' || parsed.nonce.length < 16 || parsed.nonce.length > 128) {
      return null;
    }
    return Object.freeze({ sequence: parsed.sequence, nonce: parsed.nonce });
  } catch {
    return null;
  }
}

export function createWebSocketTransportAdapter({
  maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES,
  closeTimeoutMs = 250,
} = {}) {
  if (!Number.isSafeInteger(maxMessageBytes) || maxMessageBytes < 1 || maxMessageBytes > 64 * 1024 ||
      !Number.isSafeInteger(closeTimeoutMs) || closeTimeoutMs < 1 || closeTimeoutMs > 2_000) {
    throw new TypeError('WebSocket transport limits are invalid.');
  }

  const server = new WebSocketServer({
    noServer: true,
    clientTracking: true,
    maxPayload: maxMessageBytes,
    perMessageDeflate: false,
    skipUTF8Validation: false,
  });
  let closed = false;
  let closePromise = null;

  function accept(request, socket, head) {
    if (closed) return Promise.reject(new Error('websocket_transport_closed'));
    return new Promise((resolve, reject) => {
      try {
        server.handleUpgrade(request, socket, head, resolve);
      } catch (error) {
        reject(error);
      }
    });
  }

  function listen(connection, handlers) {
    if (!connection || typeof handlers?.message !== 'function' ||
        typeof handlers?.pong !== 'function' || typeof handlers?.close !== 'function' ||
        typeof handlers?.error !== 'function') {
      throw new TypeError('WebSocket event handlers are invalid.');
    }
    const onMessage = (data, isBinary) => {
      if (isBinary) {
        connection.close(1003, 'text_frames_required');
        return;
      }
      if (data.byteLength > maxMessageBytes) {
        connection.close(1009, 'message_too_large');
        return;
      }
      handlers.message(data);
    };
    const onPong = (data) => {
      const pong = decodePong(data);
      if (pong) handlers.pong(pong);
    };
    const onClose = () => handlers.close();
    const onError = () => handlers.error();
    connection.on('message', onMessage);
    connection.on('pong', onPong);
    connection.on('close', onClose);
    connection.on('error', onError);
    return () => {
      connection.removeListener('message', onMessage);
      connection.removeListener('pong', onPong);
      connection.removeListener('close', onClose);
      connection.removeListener('error', onError);
    };
  }

  function ping(connection, payload) {
    if (connection?.readyState !== WebSocket.OPEN) throw new Error('websocket_not_open');
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8');
    if (encoded.byteLength > MAX_WEBSOCKET_CONTROL_BYTES) throw new Error('websocket_ping_too_large');
    connection.ping(encoded);
  }

  function send(connection, envelope) {
    if (connection?.readyState !== WebSocket.OPEN) throw new Error('websocket_not_open');
    const encoded = JSON.stringify(envelope);
    if (Buffer.byteLength(encoded, 'utf8') > maxMessageBytes ||
        connection.bufferedAmount > maxMessageBytes * 4) {
      throw new Error('websocket_send_limit_exceeded');
    }
    return new Promise((resolve, reject) => {
      connection.send(encoded, { binary: false, compress: false }, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  function close(connection, code, reason) {
    if (!connection || connection.readyState === WebSocket.CLOSED ||
        connection.readyState === WebSocket.CLOSING) return;
    if (connection.readyState === WebSocket.CONNECTING) {
      connection.terminate();
      return;
    }
    connection.close(code, reason);
  }

  function terminate(connection) {
    if (connection && connection.readyState !== WebSocket.CLOSED) connection.terminate();
  }

  async function closeAll() {
    if (closePromise) return closePromise;
    closed = true;
    closePromise = (async () => {
      const clients = [...server.clients];
      for (const client of clients) close(client, 1001, 'service_stopped');
      if (clients.length) {
        await Promise.race([
          Promise.all(clients.map((client) => new Promise((resolve) => {
            if (client.readyState === WebSocket.CLOSED) resolve();
            else client.once('close', resolve);
          }))),
          new Promise((resolve) => setTimeout(resolve, closeTimeoutMs)),
        ]);
      }
      for (const client of server.clients) terminate(client);
      await new Promise((resolve) => server.close(() => resolve()));
    })();
    return closePromise;
  }

  return Object.freeze({ accept, listen, ping, send, close, terminate, closeAll });
}
