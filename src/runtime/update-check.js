const RELEASES_ENDPOINT = 'https://api.github.com/repos/pbrau014/dwbot3/releases/latest';
const RELEASES_PAGE = 'https://github.com/pbrau014/dwbot3/releases';
const CACHE_MS = 6 * 60 * 60 * 1000;
const TIMEOUT_MS = 3000;

function parseVersion(value, beta = false) {
  if (typeof value !== 'string') return null;
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/.exec(value);
  if (!match || (!beta && match[4] !== undefined)) return null;
  const numbers = match.slice(1).map(n => n === undefined ? Infinity : Number(n));
  return numbers.every((n, i) => Number.isSafeInteger(n) || (i === 3 && match[4] === undefined)) ? numbers : null;
}

function isNewer(latest, current) {
  const left = parseVersion(latest, true);
  const right = parseVersion(current, true);
  if (!left || !right) return false;
  for (let index = 0; index < 4; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index];
  }
  return false;
}

async function readRelease(response) {
  const limit = 1024 * 1024;
  const reader = response.body?.getReader?.();
  if (!reader && typeof response.text !== 'function') return response.json();
  if (Number(response.headers?.get?.('content-length')) > limit) {
    await reader?.cancel();
    throw new Error('release_response_too_large');
  }
  if (!reader) {
    const body = await response.text();
    if (Buffer.byteLength(body) > limit) throw new Error('release_response_too_large');
    return JSON.parse(body);
  }
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error('release_response_too_large'); }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
  } finally { reader.releaseLock(); }
}

export function createUpdateCheckService({ currentVersion, channel = 'stable', fetchImpl = globalThis.fetch, clock = () => Date.now(), cacheMs = CACHE_MS } = {}) {
  if (!['stable', 'beta'].includes(channel) || !parseVersion(currentVersion, true) || typeof fetchImpl !== 'function' || typeof clock !== 'function' ||
      !Number.isSafeInteger(cacheMs) || cacheMs < 0 || cacheMs > 24 * 60 * 60 * 1000) {
    throw new TypeError('A stable application version, fetch implementation, and bounded update cache are required.');
  }
  let cached = null;
  let cachedAt = 0;
  let inFlight = null;
  async function check({ force = false } = {}) {
    const now = clock();
    if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) return { state: 'unavailable', channel, currentVersion, latestVersion: null, releasesUrl: RELEASES_PAGE, checkedAt: null };
    if (!force && cached && now >= cachedAt && now - cachedAt < cacheMs) return cached;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      timer.unref?.();
      try {
        const response = await fetchImpl(channel === 'beta' ? RELEASES_ENDPOINT.replace('/latest', '?per_page=30') : RELEASES_ENDPOINT, {
          method: 'GET', redirect: 'error', signal: controller.signal,
          headers: { accept: 'application/vnd.github+json', 'user-agent': 'DWBOT3-update-check' },
        });
        if (!response.ok) throw new Error('release_lookup_failed');
        const payload = await readRelease(response);
        const releases = channel === 'beta' ? payload : [payload];
        if (!Array.isArray(releases)) throw new Error('release_list_invalid');
        let version = null;
        for (const release of releases) {
          if (release?.draft || !parseVersion(release?.tag_name, channel === 'beta') ||
              (release.prerelease && !release.tag_name.includes('-beta.'))) continue;
          const candidate = release.tag_name.replace(/^v/, '');
          if (version === null || isNewer(candidate, version)) version = candidate;
        }
        if (!version) throw new Error('release_version_invalid');
        const result = Object.freeze({
          state: isNewer(version, currentVersion) ? 'update_available' : 'current',
          currentVersion,
          channel,
          latestVersion: version,
          releasesUrl: RELEASES_PAGE,
          checkedAt: new Date(now).toISOString(),
        });
        cached = result;
        cachedAt = now;
        return result;
      } catch {
        const result = Object.freeze({ state: 'unavailable', channel, currentVersion, latestVersion: null, releasesUrl: RELEASES_PAGE, checkedAt: new Date(now).toISOString() });
        cached = result;
        cachedAt = now;
        return result;
      } finally {
        clearTimeout(timer);
      }
    })().finally(() => { inFlight = null; });
    return inFlight;
  }
  return Object.freeze({ check, clearCache() { cached = null; cachedAt = 0; } });
}
