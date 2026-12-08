const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;

function timeoutSignal(timeoutMs, signal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

async function readBoundedBody(response, maxBytes) {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw Object.assign(new Error('Provider artifact exceeded its configured size limit.'), { code: 'provider_artifact_too_large' });
  }
  const chunks = [];
  let total = 0;
  const reader = response.body?.getReader?.();
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.length;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw Object.assign(new Error('Provider artifact exceeded its configured size limit.'), { code: 'provider_artifact_too_large' });
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock?.();
    }
  } else {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maxBytes) {
      throw Object.assign(new Error('Provider artifact exceeded its configured size limit.'), { code: 'provider_artifact_too_large' });
    }
    chunks.push(bytes);
    total = bytes.length;
  }
  return Buffer.concat(chunks, total);
}

export async function fetchPdfArtifact({
  fetchImpl = globalThis.fetch,
  url: urlValue,
  allowedOrigins,
  headers = {},
  signal,
  timeoutMs = 30_000,
  maxBytes = DEFAULT_MAX_BYTES,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('A fetch implementation is required for provider artifacts.');
  const url = new URL(urlValue);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      !Array.isArray(allowedOrigins) || !allowedOrigins.includes(url.origin)) {
    throw Object.assign(new Error('Provider artifact URL is outside the configured HTTPS origin allowlist.'), { code: 'provider_artifact_origin_blocked' });
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120_000 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 8 || maxBytes > DEFAULT_MAX_BYTES) {
    throw new Error('Provider artifact download limits are invalid.');
  }
  const response = await fetchImpl(url, {
    method: 'GET',
    headers,
    redirect: 'manual',
    signal: timeoutSignal(timeoutMs, signal),
  });
  if (response.status >= 300 && response.status < 400) {
    throw Object.assign(new Error('Provider artifact redirects are not followed.'), { code: 'provider_artifact_redirect_blocked' });
  }
  if (!response.ok) {
    throw Object.assign(new Error('Provider artifact download returned HTTP ' + response.status + '.'), { code: 'provider_artifact_http_error' });
  }
  const mediaType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['application/pdf', 'application/octet-stream'].includes(mediaType)) {
    throw Object.assign(new Error('Provider artifact was not returned as a PDF.'), { code: 'provider_artifact_invalid_type' });
  }
  const bytes = await readBoundedBody(response, maxBytes);
  if (bytes.length < 8 || !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw Object.assign(new Error('Provider artifact did not contain a valid PDF signature.'), { code: 'provider_artifact_invalid_pdf' });
  }
  return bytes;
}

export function isAllowedArtifactHost(urlValue, allowedHosts = []) {
  let url;
  try { url = new URL(urlValue); }
  catch { return false; }
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash &&
    url.port === '' && Array.isArray(allowedHosts) &&
    allowedHosts.some((host) => typeof host === 'string' && host === host.trim() && host.toLowerCase() === url.hostname.toLowerCase());
}
