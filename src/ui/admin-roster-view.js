const MAX_ROSTER_ENTRIES = 100;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const RECIPIENT_ROLES = new Set(['participant', 'captain']);

function display(value, fallback) {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

export function renderAdminRoster(target, payload, { eventId = null, viewerInvitesEnabled = false } = {}) {
  if (!target || typeof target.replaceChildren !== 'function' || !target.ownerDocument?.createElement) {
    throw new TypeError('A roster list element is required.');
  }
  const participants = Array.isArray(payload?.participants) ? payload.participants : [];
  target.replaceChildren();
  if (!participants.length) {
    const empty = target.ownerDocument.createElement('li');
    empty.className = 'help empty-state';
    empty.textContent = 'No participants enrolled. Use Add participant to link the first Discord account.';
    target.append(empty);
  }
  for (const participant of participants.slice(0, MAX_ROSTER_ENTRIES)) {
    const item = target.ownerDocument.createElement('li');
    const name = target.ownerDocument.createElement('strong');
    name.textContent = display(participant?.displayName, 'Unnamed participant');
    const assignment = target.ownerDocument.createElement('small');
    assignment.textContent = `${display(participant?.eventRole, 'participant')} · roster ${display(participant?.rosterAssignment, 'unassigned')} · team ${display(participant?.teamAssignment, 'unassigned')}`;
    item.append(name, assignment);
    if (ID.test(eventId || '') && ID.test(participant?.participantId || '') && RECIPIENT_ROLES.has(participant.eventRole) && participant.firstEligibleRound) {
      const attendance = target.ownerDocument.createElement('small');
      attendance.textContent = [
        participant.firstEligibleRound > 1 && 'Eligible from round '+participant.firstEligibleRound,
        participant.checkedInAt && 'Checked in '+participant.checkedInAt,
        participant.withdrawnFromRound && 'Withdrawn from round '+participant.withdrawnFromRound,
      ].filter(Boolean).join(' · ');
      if (attendance.textContent) item.append(attendance);
      if (!participant.withdrawnFromRound && !['closed','archived'].includes(payload.event?.status)) {
        const actions = target.ownerDocument.createElement('form');
        actions.className = 'form-stack';
        actions.dataset.rosterParticipant = participant.participantId;
        actions.dataset.rosterEvent = eventId;
        const label = target.ownerDocument.createElement('label');
        label.textContent = 'Reason for attendance change';
        const reason = target.ownerDocument.createElement('input');
        reason.name = 'reason'; reason.required = true; reason.maxLength = 500;
        label.append(reason); actions.append(label);
        const choices = [['withdraw','Record withdrawal']];
        if (payload.checkInOpensAt && !participant.checkedInAt) choices.unshift(['check_in','Confirm check-in']);
        for (const [action, caption] of choices) {
          const button = target.ownerDocument.createElement('button');
          button.type = 'submit'; button.value = action; button.textContent = caption;
          if (action === 'check_in') button.title = 'Check-in opens '+payload.checkInOpensAt;
          actions.append(button);
        }
        const status = target.ownerDocument.createElement('small');
        status.setAttribute?.('role','status'); actions.append(status); item.append(actions);
      }
    }
    if (typeof eventId === 'string' && eventId && ID.test(eventId) && typeof participant?.participantId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(participant.participantId) && RECIPIENT_ROLES.has(participant.eventRole)) {
      if (viewerInvitesEnabled === true && participant.withdrawnFromRound == null && ['active','closed'].includes(payload.event?.status)) {
        const invite = target.ownerDocument.createElement('button');
        invite.type = 'button'; invite.textContent = 'Create viewer invite';
        invite.dataset.viewerInviteEvent = eventId; invite.dataset.viewerInviteParticipant = participant.participantId;
        invite.setAttribute?.('aria-label', 'Create a one-use participant viewer invite for ' + display(participant.displayName, 'Unnamed participant'));
        item.append(invite);
      }
      const form = target.ownerDocument.createElement('form');
      form.className = 'form-stack roster-account-verification';
      form.dataset.gameAccountParticipant = participant.participantId;
      const heading = target.ownerDocument.createElement('p');
      heading.textContent = 'World of Warships account verification';
      form.append(heading);
      const guidance = target.ownerDocument.createElement('p');
      guidance.className = 'help';
      guidance.textContent = 'Enter the account details and cite the roster evidence you used to confirm the link.';
      form.append(guidance);
      for (const [field, caption, limit] of [['realm', 'Realm (NA, EU, ASIA)', 4], ['accountDbId', 'Game account ID', 24], ['evidenceReference', 'Verification evidence reference', 500], ['reason', 'Reason for revocation (when revoking)', 500]]) {
        const label = target.ownerDocument.createElement('label');
        const labelText = target.ownerDocument.createElement('span');
        labelText.textContent = caption;
        const input = target.ownerDocument.createElement('input');
        input.name = field; input.type = 'text'; input.maxLength = limit;
        if (field === 'realm') input.value = 'NA';
        label.append(labelText, input); form.append(label);
      }
      for (const action of ['verify', 'revoke']) {
        const button = target.ownerDocument.createElement('button');
        button.type = 'submit'; button.name = 'action'; button.value = action;
        button.textContent = action === 'verify' ? 'Save verified account' : 'Revoke account link';
        form.append(button);
      }
      const status = target.ownerDocument.createElement('p');
      status.setAttribute?.('role', 'status'); form.append(status);
      item.append(form);
    }
    target.append(item);
  }
  const displayedCount = Math.min(participants.length, MAX_ROSTER_ENTRIES);
  if (participants.length > MAX_ROSTER_ENTRIES) {
    const overflow = target.ownerDocument.createElement('li');
    overflow.textContent = `${participants.length - MAX_ROSTER_ENTRIES} more roster entries are omitted from this view.`;
    target.append(overflow);
  }
  return Object.freeze({ displayedCount, totalCount: participants.length });
}

