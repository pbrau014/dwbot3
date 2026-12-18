// Only the participant proxy gets a public origin. Never accept a URL path or credentials.
export function participantEndpoint(value, { custom = false } = {}) {
  if (typeof value !== 'string' || value.length > 500 ||
      !/^https:\/\/[^\s\\/?#@]+\/?$/i.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash || (url.port && (!custom || Number(url.port) < 1))) return null;
  if (url.host.length > 253 || url.host.includes('..') || url.hostname.endsWith('.') ||
      /^(?:localhost|.*\.localhost|127\..*|0\.0\.0\.0|\[::(?:1)?\]|\[::ffff:.*\])$/i.test(url.hostname)) return null;
  return url;
}
