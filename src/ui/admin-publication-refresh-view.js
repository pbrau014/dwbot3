const STATUS = Object.freeze({
  pending: 'Waiting to publish',
  published: 'Published',
  failed: 'Delivery failed',
  stale: 'Update available',
  disabled: 'Disabled',
});
const PURPOSE = Object.freeze({
  participant_hub: 'participant hub',
  status: 'event status',
  standings: 'standings',
  schedule: 'schedule',
  announcement: 'announcement',
  admin_operations: 'administrator operations',
});

function safeVersion(value) {
  return Number.isSafeInteger(value) && value >= 0 ? String(value) : 'Unavailable';
}
function safeDeliveryTime(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return 'No successful delivery recorded';
  return new Date(value).toLocaleString();
}
function safeRetryTime(value) {
  if (value === null || value === undefined) return 'No retry scheduled';
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return 'Status unavailable';
  return new Date(value).toLocaleString();
}
function safeState(value, enabled) {
  if (enabled !== true) return 'Disabled';
  return STATUS[value] || 'Status unavailable';
}
function safeAge(value) {
  if (value === null || value === undefined) return 'Not stale';
  if (!Number.isSafeInteger(value) || value < 0) return 'Status unavailable';
  if (value < 60) return `${value} seconds`;
  if (value < 3600) return `${Math.floor(value / 60)} minutes`;
  const hours = Math.floor(value / 3600); const minutes = Math.floor((value % 3600) / 60);
  return minutes ? `${hours} hours ${minutes} minutes` : `${hours} hour${hours === 1 ? '' : 's'}`;
}
function safeConnector(value) {
  return ({ not_configured: 'Not configured', configuration_required: 'Credential or setup required',
    configured_not_checked: 'Configured · not checked' })[value] || 'Status unavailable';
}
function appendQueueRows(add, label, queue) {
  if (!queue || typeof queue !== 'object' || Array.isArray(queue) ||
      !Number.isSafeInteger(queue.queueDepth) || queue.queueDepth < 0 ||
      !Number.isSafeInteger(queue.queued) || !Number.isSafeInteger(queue.retry) || !Number.isSafeInteger(queue.processing)) {
    add(`${label} queue`, 'Status unavailable'); return;
  }
  add(`${label} queue depth`, queue.queueDepth);
  add(`${label} queued / retry / processing`, `${queue.queued} / ${queue.retry} / ${queue.processing}`);
  add(`${label} stale age`, safeAge(queue.staleAgeSeconds));
  add(`${label} next retry`, safeRetryTime(queue.nextRetryAt));
  if(Number.isSafeInteger(queue.uncertainDeliveries) && queue.uncertainDeliveries>0) {
    add(`${label} delivery hold`, `${queue.uncertainDeliveries} unresolved delivery attempt(s); new publication blocked pending receipt verification.`);
  }
}

export function renderPublicationRefreshPreview(target, payload, createElement = (tag) => document.createElement(tag)) {
  if (!target || typeof target.replaceChildren !== 'function' || typeof createElement !== 'function' ||
      !payload || typeof payload !== 'object' || Array.isArray(payload) ||
      (payload.feed !== null && payload.feed !== undefined && (typeof payload.feed !== 'object' || Array.isArray(payload.feed))) ||
      !Array.isArray(payload.discord)) {
    throw new Error('A publication status response is required.');
  }
  const rows = [];
  function add(label, value) { rows.push([label, String(value)]); }
  const feed = payload.feed || null;
  add('Feed destination', feed ? safeState(feed.status, feed.enabled) : 'Not configured');
  add('Feed publisher connector', safeConnector(payload.connectorStatus?.feed));
  add('Feed source version', feed ? safeVersion(feed.sourceVersion) : 'Not configured');
  add('Feed published version', feed ? safeVersion(feed.publishedVersion) : 'Not configured');
  add('Feed last confirmed delivery', feed ? safeDeliveryTime(feed.lastPublishedAt) : 'Not configured');
  if (feed) appendQueueRows(add, 'Feed', feed.queue);
  for (const publication of payload.discord) {
    if (!publication || typeof publication !== 'object' || Array.isArray(publication)) throw new Error('A publication status response is required.');
    const purpose = PURPOSE[publication.purpose] || 'DWBOT publication';
    const visibility = publication.visibility === 'public' ? 'public' : publication.visibility === 'administrator' ? 'administrator' : 'visibility unavailable';
    const label = `Discord ${purpose} · ${visibility}`;
    add(label, safeState(publication.status, publication.enabled));
    add(`${label} publisher connector`, safeConnector(payload.connectorStatus?.discord));
    add(`${label} source version`, safeVersion(publication.sourceVersion));
    add(`${label} published version`, safeVersion(publication.publishedVersion));
    add(`${label} last confirmed delivery`, safeDeliveryTime(publication.lastPublishedAt));
    appendQueueRows(add, label, publication.queue);
  }
  const nodes = [];
  for (const [label, value] of rows) {
    const term = createElement('dt'); term.textContent = label;
    const detail = createElement('dd'); detail.textContent = value;
    nodes.push(term, detail);
  }
  target.replaceChildren(...nodes);
  return rows.length;
}

export function renderPublicProjectionPreview(target, payload, createElement = (tag) => document.createElement(tag)) {
  const snapshot = payload?.snapshot;
  if (!target || typeof target.replaceChildren !== 'function' || typeof createElement !== 'function' ||
      !snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) ||
      typeof payload.discordMessage !== 'string' || payload.discordMessage.length > 2000) {
    throw new Error('A participant publication projection is required.');
  }
  const rows = [];
  const add = (label, value) => rows.push([String(label), String(value)]);
  const event = snapshot.event;
  const pages = new Set(snapshot.view.pageIds);
  const fields = new Set(snapshot.view.publicFieldIds);
  const selected = (page, field) => pages.has(page) && fields.has(field);
  add('Participant event title', event.name || event.eventCode);
  add('Event code', event.eventCode);
  if (event.status !== null) add('Event status', event.status);
  if (event.timezone !== null) add('Event time zone', event.timezone);
  if (event.startsAt !== null) add('Event starts', safeDeliveryTime(event.startsAt));
  if (event.endsAt !== null) add('Event ends', safeDeliveryTime(event.endsAt));
  add('Published data as of', safeDeliveryTime(snapshot.dataAsOf));
  const rosterPage = pages.has('team_roster') || pages.has('standings') || pages.has('battle_scores');
  if (rosterPage) add('Participant standings', snapshot.standings.length ? snapshot.standings.length + ' players' : 'No public standings yet');
  for (const standing of snapshot.standings) {
    const details = [];
    if (standing.rank !== null) details.push('#' + standing.rank);
    if (standing.displayName !== null) details.push(standing.displayName);
    if (standing.team !== null) details.push(standing.team);
    if (standing.scoreTotalMicrounits !== null) details.push((standing.scoreTotalMicrounits / 1000000).toLocaleString(undefined, { maximumFractionDigits: 2 }));
    const battleScores = standing.battleScores.map((item) => (item.scoreMicrounits / 1000000).toLocaleString(undefined, { maximumFractionDigits: 2 })).join(' · ') || '—';
    if (selected('battle_scores', 'published_battle_score')) details.push('battle scores: ' + battleScores);
    add('Participant entry', details.join(' · ') || 'Listed');
  }
  if (pages.has('event_schedule')) add('Public schedule', snapshot.schedule.length ? snapshot.schedule.length + ' items' : 'No public schedule items');
  for (const item of snapshot.schedule) {
    const details = [item.title, item.startsAt ? safeDeliveryTime(item.startsAt) : null, item.endsAt ? safeDeliveryTime(item.endsAt) : null, item.timezone, item.status].filter((value) => value !== null);
    add('Schedule item', details.join(' · ') || 'Scheduled item');
  }
  const awards = pages.has('awards') && fields.has('public_award_details') ? (snapshot.awards || []) : [];
  if (pages.has('awards') && fields.has('public_award_details')) add('Public side awards', awards.length ? awards.length + ' approved awards' : 'No approved public awards');
  for (const award of awards) add('Public award', [award.awardName, award.description, award.phase, award.scoringNight,
    award.scope?.replaceAll('_', ' '), award.status].filter(Boolean).join(' · '));
  add('Exact Discord information message', payload.discordMessage);
  const nodes = [];
  for (const [label, value] of rows) {
    const term = createElement('dt'); term.textContent = label;
    const detail = createElement('dd'); detail.textContent = value;
    nodes.push(term, detail);
  }
  target.replaceChildren(...nodes);
  return Object.freeze({ standingCount: snapshot.standings.length, scheduleCount: snapshot.schedule.length, awardCount: awards.length, rowCount: rows.length });
}
