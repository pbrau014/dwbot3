function oversizedResponseError(providerName) {
  return Object.assign(new Error(`${providerName} response exceeded the configured limit.`), {
    code: 'provider_response_too_large',
  });
}

export async function readBoundedResponseText(response, maxBytes, providerName = 'Provider') {
  if (!response || !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError('A response and positive byte limit are required.');
  }

  const declaredLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw oversizedResponseError(providerName);
  }

  const reader = response.body?.getReader?.();
  if (reader) {
    const chunks = [];
    let byteLength = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        byteLength += chunk.byteLength;
        if (byteLength > maxBytes) {
          try { await reader.cancel(); } catch {}
          throw oversizedResponseError(providerName);
        }
        chunks.push(Buffer.from(chunk));
      }
    } catch (error) {
      if (error?.code === 'provider_response_too_large') throw error;
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw Object.assign(new Error(`${providerName} response body could not be read.`), {
        code: timedOut ? 'provider_timeout' : 'provider_network_error',
      });
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    return Buffer.concat(chunks, byteLength).toString('utf8');
  }

  // Keep compatibility with response shims that do not expose a readable stream.
  let text;
  try {
    text = await response.text();
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    throw Object.assign(new Error(`${providerName} response body could not be read.`), {
      code: timedOut ? 'provider_timeout' : 'provider_network_error',
    });
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw oversizedResponseError(providerName);
  return text;
}
