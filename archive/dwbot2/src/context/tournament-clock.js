let monotonicAnchor = performance.now();
let utcAnchor = Date.now();
let calibrated = false;

export function tournamentTimeMs() {
  return Math.floor(utcAnchor + performance.now() - monotonicAnchor);
}

export function tournamentDate() {
  return new Date(tournamentTimeMs());
}

export function observeDiscordTime(response, requestStarted) {
  if (typeof response?.url !== 'string' || !response.url.startsWith('https://discord.com/api/') ||
      !response.ok || typeof response.headers?.get !== 'function' || Number(response.headers.get('age')) > 0) return;
  const received = performance.now();
  const latency = received - requestStarted;
  const date = response.headers.get('date');
  const serverTime = Date.parse(date);
  if (!Number.isFinite(serverTime) || new Date(serverTime).toUTCString() !== date || latency < 0 || latency > 5000) return;
  const estimate = serverTime + latency / 2;
  const current = tournamentTimeMs();
  if (calibrated && Math.abs(estimate - current) > 60000) return;
  // Discord dates have one-second resolution. Never rewind an established
  // clock when concurrent responses arrive in a different order.
  utcAnchor = calibrated ? Math.max(estimate, current) : estimate;
  monotonicAnchor = received;
  calibrated = true;
}
