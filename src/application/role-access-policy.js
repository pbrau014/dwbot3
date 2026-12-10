const OPERATIONS = new Map([
  ['calculate-round-score', new Set(['administrator'])],
  ['manage-event-games', new Set(['administrator'])],
  ['manage-event-configuration', new Set(['administrator'])],
  ['preview-scoring', new Set(['administrator'])],
  ['manage-game-account', new Set(['administrator'])],
  ['list-events', new Set(['administrator'])],
  ['create-event', new Set(['administrator'])],
  ['read-event', new Set(['administrator'])],
  ['enroll-event-participant', new Set(['administrator'])],
  ['manage-roster-attendance', new Set(['administrator'])],
  ['link-event-participant', new Set(['administrator'])],
  ['export-participant-roster', new Set(['administrator'])],
  ['search-submissions', new Set(['administrator'])],
  ['read-participant-action-receipts', new Set(['administrator'])],
  ['read-admin-audit-history', new Set(['administrator', 'technical_operator'])],
  ['read-recent-logs', new Set(['administrator'])],
  ['check-for-updates', new Set(['administrator'])],
  ['export-support-bundle', new Set(['administrator'])],
  ['manage-backups', new Set(['administrator'])],
  ['read-post-match-replays', new Set(['administrator'])],
  ['manage-post-match-replays', new Set(['administrator'])],
  ['read-participant-operation-health', new Set(['administrator'])],
  ['read-submission-evidence', new Set(['administrator', 'participant'])],
  ['corroborate-map-mode', new Set(['administrator'])],
  ['read-submission-artifact', new Set(['administrator', 'participant'])],
  ['review-screenshot-evidence', new Set(['administrator'])],
  ['list-screenshot-evidence', new Set(['administrator'])],
  ['list-participant-reward-claims', new Set(['administrator'])],
  ['review-participant-reward-claims', new Set(['administrator'])],
  ['reconcile-python-log-candidate', new Set(['administrator'])],
  ['correct-reconciled-field', new Set(['administrator', 'participant'])],
  ['submit-screenshot', new Set(['administrator', 'participant'])],
  ['submit-score-collection', new Set(['administrator', 'participant'])],
  ['list-public-tournaments', new Set(['administrator', 'participant', 'operator', 'technical_operator'])],
  ['read-tournament-dashboard', new Set(['administrator', 'participant', 'operator', 'technical_operator'])],
  ['configure-publication', new Set(['administrator'])],
  ['read-publication-status', new Set(['administrator'])],
  ['read-publication-preview', new Set(['administrator'])],
  ['refresh-publication', new Set(['administrator'])],
  ['issue-participant-viewer-invite', new Set(['administrator'])],
  ['manage-direct-communication-devices', new Set(['administrator'])],
  ['export-participant-viewer-package', new Set(['administrator'])],
  ['export-participant-event-profile', new Set(['administrator'])],
  ['export-participant-viewer-update', new Set(['administrator'])],
  ['manage-organizer-setup', new Set(['administrator'])],
  ['review-organizer-setup', new Set(['administrator'])],
  ['read-organizer-setup-readiness', new Set(['administrator'])],
  ['confirm-organizer-setup', new Set(['administrator'])],
  ['read-setup-credentials', new Set(['administrator'])],
  ['manage-setup-credentials', new Set(['administrator'])],
  ['manage-evidence-retention', new Set(['administrator'])],
  ['manage-submission-quarantine', new Set(['administrator'])],
  ['manage-admin-interface-preferences', new Set(['administrator'])],
]);

export function canAccessOperation(actor, operation) {
  if (!actor || typeof actor.role !== 'string') return false;
  const allowedRoles = OPERATIONS.get(operation);
  return Boolean(allowedRoles && allowedRoles.has(actor.role));
}

export function operationRoles(operation) {
  const roles = OPERATIONS.get(operation);
  return roles ? Object.freeze([...roles]) : Object.freeze([]);
}

export function knownOperations() {
  return Object.freeze([...OPERATIONS.keys()]);
}






