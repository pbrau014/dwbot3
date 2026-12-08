const PURPOSE = Object.freeze({
  participant_hub: 'participant hub',
  status: 'event status',
  standings: 'standings',
  schedule: 'schedule',
  announcement: 'announcement',
  admin_operations: 'administrator operations',
});
const STATUS = Object.freeze({
  pending: 'Pending',
  published: 'Published',
  failed: 'Delivery failed',
  stale: 'Update available',
  disabled: 'Disabled',
});
const TARGET_KEY = /^[A-Za-z0-9_-]{1,100}$/;

function validVersion(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function publicationTargetStatus(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.targets)) {
    throw new Error('A publication destination list is required.');
  }
  const enabled = payload.targets.filter((item) => item?.destination === 'discord' && item.enabled === true).length;
  return enabled
    ? `Outbound Discord publication is enabled for ${enabled} destination${enabled === 1 ? '' : 's'}.`
    : 'No outbound Discord publication destinations are enabled.';
}

export function renderAdminPublicationTargets(container, payload, createElement = (tag) => document.createElement(tag)) {
  if (!container || typeof container.replaceChildren !== 'function' || typeof createElement !== 'function' ||
      !payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.targets) || payload.targets.length > 100) {
    throw new Error('A publication destination list is required.');
  }
  const nodes = [];
  for (const item of payload.targets) {
    if (item?.destination === 'participant_feed') continue;
    if (!item || typeof item !== 'object' || Array.isArray(item) || !TARGET_KEY.test(item.targetKey || '') ||
        typeof item.enabled !== 'boolean' || !STATUS[item.status] ||
        validVersion(item.sourceVersion) === null || validVersion(item.publishedVersion) === null ||
        item.destination !== 'discord') {
      throw new Error('A publication destination is malformed.');
    }
    if (!PURPOSE[item.purpose] || !['public', 'administrator'].includes(item.visibility) || item.targetKey === 'feed') {
      throw new Error('A Discord publication target is malformed.');
    }
    const label = 'Discord · ' + PURPOSE[item.purpose] + ' · ' + item.visibility;
    const row = createElement('li');
    const summary = createElement('span');
    summary.textContent = label + ' · ' + (item.enabled ? 'enabled' : 'disabled') + ' · ' + STATUS[item.status] +
      ' · version ' + item.sourceVersion + '/' + item.publishedVersion;
    row.append(summary);
    nodes.push(row);
  }
  container.replaceChildren(...nodes);
  return nodes.length;
}
