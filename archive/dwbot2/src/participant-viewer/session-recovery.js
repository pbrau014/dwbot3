const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const MAX_DRAFT_BYTES = 24 * 1024;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function keyFor(eventCode) {
  if (typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode)) return null;
  return `dwbot-participant-draft-v1:${eventCode}`;
}

function globalStorage(name) {
  try { return globalThis[name] || null; } catch { return null; }
}

// A visible tab holds the origin lock until it is hidden or closed. Other
// visible tabs wait for takeover and receive only local service metadata.
export function monitorReaderConnection({ poll, receive, unavailable, recovering }) {
  let channel;
  try { channel = new BroadcastChannel('dwbot-reader-connection-v1'); } catch { /* Isolated browser profile. */ }
  const leaseKey = 'dwbot-reader-connection-lease';
  const signalKey = 'dwbot-reader-connection-signal';
  const tabId = crypto.randomUUID();
  let leaseTimer;
  let usesLease = false;
  let storage;
  try { storage = window.localStorage; } catch { /* Storage may be disabled by the browser. */ }
  if (!channel && storage) {
    channel = { postMessage(data) {
      try { storage.setItem(signalKey, JSON.stringify({ id: crypto.randomUUID(), data })); } catch { /* Optional notification. */ }
    } };
    window.addEventListener('storage', event => {
      if (event.key !== signalKey || !event.newValue || event.newValue.length > 2048) return;
      try { channel.onmessage?.({ data: JSON.parse(event.newValue).data }); } catch { /* Ignore invalid saved signals. */ }
    });
  }
  let election;
  let leader = false;
  let timer;
  let failures = 0;
  let pending = false;
  let running = false;
  function schedule(delay) {
    clearTimeout(timer);
    if (leader) timer = setTimeout(tick, delay);
  }
  async function tick() {
    if (!leader) return;
    if (running) { pending = true; return; }
    const term = election;
    running = true;
    try {
      if (failures) recovering();
      const heartbeat = await poll();
      if (term !== election) return;
      failures = 0;
      channel?.postMessage({ heartbeat });
    } catch {
      if (term !== election) return;
      failures++;
      unavailable();
      channel?.postMessage({ unavailable: true });
    } finally {
      running = false;
      schedule(pending ? 0 : failures ? Math.min(30000, 1000 * 2 ** Math.min(failures, 5)) : 30000);
      pending = false;
    }
  }
  function wake() {
    if (leader) schedule(0);
    else channel?.postMessage({ wake: true });
  }
  if (channel) channel.onmessage = ({ data }) => {
    if (document.hidden || !election) return;
    if (data?.wake && leader) schedule(0);
    else if (!leader && data?.heartbeat) void receive(data.heartbeat).catch(unavailable);
    else if (!leader && data?.unavailable) unavailable();
  };
  function stop() {
    clearTimeout(timer);
    clearTimeout(leaseTimer);
    if (usesLease) {
      usesLease = false;
      try { if (JSON.parse(storage.getItem(leaseKey))?.id === tabId) storage.removeItem(leaseKey); } catch { /* Expiry releases the lease. */ }
    }
    leader = false;
    election?.abort();
    election = null;
  }
  function acquireFallback(term) {
    if (term !== election) return;
    let owns = true;
    if (storage && channel) {
      try {
        const now = Date.now();
        const lease = JSON.parse(storage.getItem(leaseKey));
        if (!lease || lease.id === tabId || !Number.isFinite(lease.until) || lease.until <= now || lease.until > now + 20000) {
          storage.setItem(leaseKey, JSON.stringify({ id: tabId, until: now + 15000 }));
        }
        owns = JSON.parse(storage.getItem(leaseKey))?.id === tabId;
        usesLease = true;
      } catch { /* Independent polling keeps a storage-isolated Reader online. */ }
    }
    if (owns && !leader) { leader = true; schedule(0); }
    if (!owns) { leader = false; clearTimeout(timer); }
    leaseTimer = setTimeout(() => acquireFallback(term), 5000);
  }
  function start() {
    if (document.hidden) { stop(); return; }
    if (election) { wake(); return; }
    const term = election = new AbortController();
    if (!channel || !navigator.locks?.request) { acquireFallback(term); return; }
    void navigator.locks.request('dwbot-reader-connection-v1', { signal: term.signal }, async () => {
      if (term.signal.aborted) return;
      leader = true;
      schedule(0);
      await new Promise(resolve => term.signal.addEventListener('abort', resolve, { once: true }));
    }).catch(() => {
      if (term === election) acquireFallback(term);
    });
    wake();
  }
  document.addEventListener('visibilitychange', start);
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', start);
  window.addEventListener('online', wake);
  start();
  return wake;
}

function resolveStores({ storage, legacyStorage } = {}) {
  const explicitStorage = storage !== undefined;
  const primary = storage ?? globalStorage('localStorage');
  return {
    primary,
    legacy: legacyStorage ?? (explicitStorage ? null : globalStorage('sessionStorage')),
    primaryAvailable: explicitStorage || Boolean(primary),
  };
}

export function saveParticipantDraft(eventCode, draft, { storage, now = Date.now } = {}) {
  const key = keyFor(eventCode);
  if (!key || typeof draft !== 'object' || !draft) return false;
  try {
    storage ??= globalStorage('localStorage');
    if (!storage) return false;
    const serialized = JSON.stringify({ savedAt: now(), draft });
    if (new TextEncoder().encode(serialized).byteLength > MAX_DRAFT_BYTES) return false;
    storage.setItem(key, serialized);
    return true;
  } catch { return false; }
}

export function loadParticipantDraft(eventCode, { storage, legacyStorage, now = Date.now } = {}) {
  const key = keyFor(eventCode);
  if (!key) return null;
  const stores = resolveStores({ storage, legacyStorage });
  for (const candidate of [stores.primary, stores.legacy]) {
    if (!candidate) continue;
    let raw;
    try { raw = candidate.getItem(key); } catch { continue; }
    if (typeof raw !== 'string' || raw.length > MAX_DRAFT_BYTES) continue;
    let record;
    try { record = JSON.parse(raw); } catch { continue; }
    if (!Number.isFinite(record?.savedAt) || now() - record.savedAt > MAX_AGE_MS || record.savedAt > now() + 60_000 ||
        !record.draft || typeof record.draft !== 'object' || Array.isArray(record.draft)) continue;
    if (candidate === stores.legacy && stores.primary) {
      try { stores.primary.setItem(key, raw); candidate.removeItem(key); } catch { /* Keep the legacy tab copy if migration is blocked. */ }
    }
    return record.draft;
  }
  return null;
}

export function clearParticipantDraft(eventCode, { storage, legacyStorage } = {}) {
  const key = keyFor(eventCode);
  if (!key) return false;
  const stores = resolveStores({ storage, legacyStorage });
  const candidates = [...new Set([stores.primary, stores.legacy].filter(Boolean))];
  if (!candidates.length) return false;
  let failed = !stores.primaryAvailable;
  for (const candidate of candidates) {
    try { candidate.removeItem(key); } catch { failed = true; }
  }
  return !failed;
}

export function clearAllParticipantDrafts({ storage, legacyStorage } = {}) {
  const stores = resolveStores({ storage, legacyStorage });
  const candidates = [...new Set([stores.primary, stores.legacy].filter(Boolean))];
  if (!candidates.length) return false;
  // If persistent storage cannot be inspected, clearing a legacy tab store
  // does not prove that browser-profile drafts were removed.
  let failed = !stores.primaryAvailable;
  for (const candidate of candidates) {
    try {
      const keys = [];
      for (let index = 0; index < candidate.length; index += 1) {
        const key = candidate.key(index);
        if (typeof key === 'string' && key.startsWith('dwbot-participant-draft-v1:')) keys.push(key);
      }
      for (const key of keys) candidate.removeItem(key);
    } catch { failed = true; }
  }
  return !failed;
}
