export async function readDiscordJson(response, maximumBytes = 64 * 1024) {
  const invalid = message => Object.assign(new Error(message), { code: 'discord_invalid_response', retryable: false });
  const reader = response.body?.getReader?.();
  const chunks = [];
  let size = 0;
  try {
    if (Number(response.headers?.get?.('content-length')) > maximumBytes) {
      await reader?.cancel();
      throw invalid('Discord returned an oversized response.');
    }
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maximumBytes) { await reader.cancel(); throw invalid('Discord returned an oversized response.'); }
        chunks.push(value);
      }
    } else {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > maximumBytes) throw invalid('Discord returned an oversized response.');
      chunks.push(bytes);
      size = bytes.length;
    }
  } finally { reader?.releaseLock(); }
  if (!size || response.status === 204) return null;
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))); }
  catch { throw invalid('Discord returned invalid JSON.'); }
}
