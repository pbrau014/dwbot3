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

const recoveryHelp = new Map([
  ['discord_credential_rejected','Reconnect the bot using a valid credential in Discord setup.'],
  ['discord_permission_denied','Restore the bot’s channel access, message history and posting permissions.'],
  ['discord_destination_missing','Check whether the channel or saved message was deleted. Review the destination with the organizer.'],
  ['discord_rate_limited','Discord asked the organizer to wait. Check the queue after the retry delay.'],
  ['discord_unavailable','Check the connection and the bot’s status in Discord setup.'],
]);

export function renderPublicationRecovery(root, status, requestCheck, create = tag=>document.createElement(tag)) {
  const parts=[];
  const add=(parent,tag,text)=>{
    const el=create(tag);
    el.textContent=text;
    if (parent) parent.append(el);
    else parts.push(el);
    return el;
  };
  for (const item of status.discord || []) {
    if (!item.enabled || item.status!=='failed' || !Object.hasOwn(PURPOSE,item.purpose) ||
        !recoveryHelp.has(item.issue)) continue;
    add(null,'p','Discord · '+PURPOSE[item.purpose]+' · '+recoveryHelp.get(item.issue));
  }
  for (const hold of status.reconciliationHolds || []) {
    if (!Object.hasOwn(PURPOSE,hold.purpose) || validVersion(hold.sourceVersion)===null) continue;
    const panel=add(null,'div','');
    panel.className='status-box';
    if (TARGET_KEY.test(hold.outboxId)) panel.dataset.receipt=hold.outboxId;
    add(panel,'h5','Check Discord delivery · '+PURPOSE[hold.purpose]+' · version '+hold.sourceVersion);
    add(panel,'p','A previous delivery may have succeeded. Check the existing message before sending another update.');
    if (hold.canRequest!==true || !TARGET_KEY.test(hold.outboxId) || !/^[a-f0-9]{64}$/.test(hold.sha256)) {
      add(panel,'p',hold.requested || hold.state==='processing'?'Checking the receipt. Refresh delivery history shortly.':
        'The receipt is on hold. Check the saved destination and contact the organizer.');
      continue;
    }
    const reason=add(add(panel,'label','Reason for checking the receipt '),'input','');
    reason.type='text';reason.maxLength=500;reason.required=true;
    const label=add(panel,'label','');
    const confirm=add(label,'input','');confirm.type='checkbox';
    add(label,'span',' Only look for the existing message. Do not post again.');
    const button=add(panel,'button','Check existing message');
    button.type='button';button.className='button secondary';button.disabled=true;
    const feedback=add(panel,'p','');
    feedback.setAttribute('role','status');
    const enable=()=>{button.disabled=!confirm.checked || !reason.value.trim();};
    confirm.onchange=reason.oninput=enable;
    button.onclick=async()=>{
      if (button.disabled || !confirm.checked || !reason.value.trim() || !panel.isConnected) return;
      reason.disabled=confirm.disabled=button.disabled=true;
      try {
        const reply=await requestCheck({outboxId:hold.outboxId,expectedSha256:hold.sha256,
          confirmation:true,reason:reason.value.trim()});
        if (!reply?.requested || reply.observationOnly!==true || reply.outboxId!==hold.outboxId) throw Error();
        feedback.textContent='Receipt check requested. Refresh delivery history to see the result.';
      } catch {
        feedback.textContent='The request could not be confirmed. Refresh delivery history before trying again.';
      }
    };
  }
  root.replaceChildren(...parts);
  root.hidden=parts.length===0;
  return parts.length;
}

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
