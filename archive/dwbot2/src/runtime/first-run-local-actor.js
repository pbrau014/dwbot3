import os from 'node:os';
import { canAccessOperation } from '../application/role-access-policy.js';

const FIRST_RUN_OPERATIONS = new Set([
  'manage-organizer-setup',
  'review-organizer-setup',
  'read-organizer-setup-readiness',
  'confirm-organizer-setup',
  'read-setup-credentials',
  'manage-setup-credentials',
]);
const MAX_WINDOWS_ACCOUNT_LENGTH = 90;
const ACCEPTED_PILOT_EVENT_STATES = new Set(['scheduled', 'active', 'paused', 'closed', 'archived']);

export function isAcceptedPilotAccessReady(pilot) {
  return pilot?.accepted === true && pilot.workspaceReady === true &&
    ACCEPTED_PILOT_EVENT_STATES.has(pilot.event?.status);
}

export function isAnyAcceptedPilotAccessReady(pilots) {
  return Array.isArray(pilots) && pilots.some(isAcceptedPilotAccessReady);
}

export function createAcceptedPilotAccessCheck({ getCurrentPilot = async () => null,
  getAcceptedCandidates = () => [] } = {}) {
  if (typeof getCurrentPilot !== 'function' || typeof getAcceptedCandidates !== 'function') {
    throw new Error('Accepted pilot access providers are required.');
  }
  return async () => {
    try {
      if (isAnyAcceptedPilotAccessReady(await getAcceptedCandidates())) return true;
    } catch {
      // A stale or incomplete current setup must not hide older accepted events.
    }
    try {
      return isAcceptedPilotAccessReady(await getCurrentPilot());
    } catch {
      return false;
    }
  };
}

export function createLocalOwnerActorResolver({ userInfo = () => os.userInfo(), isSetupReady = async () => false,
  isAcceptedPilotReady = async () => false } = {}) {
  if (typeof userInfo !== 'function') throw new Error('A Windows account identity provider is required.');
  if (typeof isSetupReady !== 'function' || typeof isAcceptedPilotReady !== 'function') throw new Error('A setup-readiness provider is required.');
  const username = userInfo()?.username;
  if (typeof username !== 'string' || !username.trim() || username.length > MAX_WINDOWS_ACCOUNT_LENGTH ||
      /[\u0000-\u001f\u007f]/.test(username)) {
    throw new Error('A valid Windows account name is required for first-run organizer setup.');
  }
  const identity = `windows:${username.trim()}`;
  const owner = Object.freeze({ identity, role: 'administrator' });
  return async ({ operation } = {}) => {
    if (FIRST_RUN_OPERATIONS.has(operation)) {
      return Object.freeze({ ...owner, authorizationScope: 'first_run_organizer_setup' });
    }
    if (!canAccessOperation(owner, operation)) throw new Error('Operation is not a supported DWBOT operation.');
    if (await isSetupReady() === true) return owner;
    try {
      if (await isAcceptedPilotReady() === true) return owner;
    } catch {
      // Keep event operations locked if accepted-pilot readiness cannot be verified.
    }
    return Object.freeze({ ...owner, authorizationScope: 'setup_incomplete_owner_admin' });
  };
}

// Retain the old export for internal callers while migrating to the owner-role name.
export const createFirstRunLocalActorResolver = createLocalOwnerActorResolver;
