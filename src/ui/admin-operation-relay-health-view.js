const STATUS_LABELS = Object.freeze({
  not_enabled: 'Not enabled',
  configuration_required: 'Setup required',
  owner_discord_service_unavailable: 'Owner Discord service setup required',
  configured_not_checked: 'Configured · waiting for first owner poll',
  stale: 'Owner poll status is stale',
  available: 'Owner poll connected',
  unavailable: 'Owner poll unavailable',
  not_configured: 'Not configured',
});

const REJECTION_LABELS = Object.freeze({
  rate_limited: 'Participant rate limit',
  queue_full: 'Relay queue full',
});

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString('en-US') : 'Unavailable';
}

function safeTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString()
    : 'No successful poll recorded';
}

export function renderAdminOperationRelayHealth(target, payload, createElement = (tag) => document.createElement(tag)) {
  if (!target || typeof target.replaceChildren !== 'function' || typeof createElement !== 'function' ||
      !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('A participant operation relay health response is required.');
  }
  const relay = payload.relay && typeof payload.relay === 'object' && !Array.isArray(payload.relay) ? payload.relay : null;
  const rows = [
    ['Owner relay state', STATUS_LABELS[payload.status] || 'Status unavailable'],
    ['Relay health', STATUS_LABELS[payload.relayStatus] || 'Status unavailable'],
    ['Last owner poll', safeTimestamp(payload.ownerPollAt)],
    ['Last owner poll result', payload.ownerPollSucceeded === true ? 'Successful' : payload.ownerPollSucceeded === false ? 'Failed' : 'No poll recorded'],
    ['Most recent batch claimed', safeCount(payload.lastBatchClaimed)],
    ['Most recent batch handled', safeCount(payload.lastBatchCompleted)],
    ['Most recent batch deferred', safeCount(payload.lastBatchDeferred)],
  ];
  if (relay) rows.push(
    ['Relay requests waiting', safeCount(relay.waitingCount)],
    ['Relay requests processing', safeCount(relay.processingCount)],
    ['Expired processing leases', safeCount(relay.leaseExpiredCount)],
    ['Relay requests retained', safeCount(relay.retainedRequestCount)],
    ['Expired requests since relay start', safeCount(relay.expiredTotal)],
    ['Rate-limit rejections since relay start', safeCount(relay.rateLimitRejectsTotal)],
    ['Queue-full rejections since relay start', safeCount(relay.queueFullRejectsTotal)],
    ['Requests accepted since relay start', safeCount(relay.acceptedTotal)],
    ['Last relay rejection', REJECTION_LABELS[relay.lastRejectCode] || 'None recorded'],
    ['Last rejection time', Number.isSafeInteger(relay.lastRejectAt) ? new Date(relay.lastRejectAt).toLocaleString() : 'None recorded'],
  );
  const nodes = [];
  for (const [label, value] of rows) {
    const term = createElement('dt'); term.textContent = label;
    const detail = createElement('dd'); detail.textContent = value;
    nodes.push(term, detail);
  }
  target.replaceChildren(...nodes);
  return rows.length;
}
