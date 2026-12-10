import { participantPublicKeyPem } from './event-profile.js';
import path from 'node:path';
import { PARTICIPANT_LIVE_GATEWAY_ENABLED } from '../config/runtime-feature-state.js';

const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;

export function resolveParticipantViewerConfigPath({ runtimeDirectory, override = null } = {}) {
  if (override !== null) {
    if (typeof override !== 'string' || !override.trim()) throw new Error('Participant package configuration override path is invalid.');
    return path.resolve(override);
  }
  if (typeof runtimeDirectory !== 'string' || !runtimeDirectory.trim()) throw new Error('Participant package runtime directory is required.');
  return path.resolve(runtimeDirectory, '../..', 'participant-config.json');
}

export async function loadParticipantViewerPackageConfig({ configPath, env = process.env, readConfig } = {}) {
  if (typeof configPath !== 'string' || !configPath.trim()) throw new Error('A participant package configuration path is required.');
  const load = typeof readConfig === 'function' ? readConfig : async () => (await import('node:fs/promises')).readFile(configPath, 'utf8');
  let packaged = {};
  try {
    const raw = await load(configPath);
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (parsed?.standalone === true) {
      if (Object.keys(parsed).length !== 1) throw new Error('Standalone Reader configuration must not contain event or gateway credentials.');
      return Object.freeze({ gatewayUrl: null, eventCode: null });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).some((key) => !['gatewayUrl', 'feedUrl', 'eventCode', 'snapshotPublicKeyPem', 'snapshotKeyId'].includes(key))) {
      throw new Error('Participant package configuration contains unsupported fields.');
    }
    packaged = parsed;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const gatewayUrl = PARTICIPANT_LIVE_GATEWAY_ENABLED
    ? env.DWBOT_PARTICIPANT_GATEWAY_URL || packaged.gatewayUrl
    : null;
  const eventCode = env.DWBOT_PARTICIPANT_EVENT_CODE || packaged.eventCode || null;
  let snapshotPublicKeyPem = packaged.snapshotPublicKeyPem ?? null;
  const snapshotKeyId = packaged.snapshotKeyId ?? null;
  if (gatewayUrl !== null && gatewayUrl !== undefined && (typeof gatewayUrl !== 'string' || !gatewayUrl.trim())) throw new Error('Participant gateway URL is invalid.');
  if (typeof gatewayUrl !== 'string' && !(snapshotPublicKeyPem && snapshotKeyId)) throw new Error('This participant package needs an owner-configured HTTPS gateway or a trusted signed-update key from the Tournament Administrator. It does not need a Discord Developer Portal account or bot token.');
  if (typeof eventCode === 'string' && !EVENT_CODE.test(eventCode)) throw new Error('Participant package event code is invalid.');
  if (eventCode !== null && typeof eventCode !== 'string') throw new Error('Participant package event code is invalid.');
  if ((snapshotPublicKeyPem === null) !== (snapshotKeyId === null)) throw new Error('Participant signed-update trust configuration is incomplete.');
  if (snapshotPublicKeyPem !== null) {
    if (typeof snapshotPublicKeyPem !== 'string' || snapshotPublicKeyPem.length > 4096 || typeof snapshotKeyId !== 'string' || !/^[a-f0-9]{24}$/.test(snapshotKeyId)) throw new Error('Participant signed-update trust configuration is invalid.');
    snapshotPublicKeyPem = participantPublicKeyPem(snapshotPublicKeyPem, snapshotKeyId);
  }
  return Object.freeze({ gatewayUrl: typeof gatewayUrl === 'string' ? gatewayUrl.trim() : null, eventCode,
    ...(snapshotPublicKeyPem ? { snapshotPublicKeyPem, snapshotKeyId } : {}) });
}
