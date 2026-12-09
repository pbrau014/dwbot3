import { createHash, timingSafeEqual } from 'node:crypto';

const ALL_CREDENTIALS = Object.freeze([
  Object.freeze({ name: 'discord-bot-token', label: 'DWBOT Discord bot token', purpose: 'Connect the event-owner bot to Discord. Only the host installation stores this credential.', required: true }),
  Object.freeze({ name: 'cloudflare-tunnel-token', label: 'Cloudflare named Tunnel token (optional)', purpose: 'Stored only in Windows Credential Manager for an explicitly started named Tunnel. Not required for Tailscale or direct HTTPS.', required: false }),
  Object.freeze({ name: 'discord-replay-intake-webhook-url', label: 'Private replay intake webhook', purpose: 'Required only when the organizer enables replay forwarding through the private Discord intake channel.', required: false }),
]);
// The replay webhook remains implemented for a future route, but is not exposed
// by the active Discord-command plus signed-reader pilot setup.
const VISIBLE_CREDENTIALS = Object.freeze(ALL_CREDENTIALS.filter((credential) => ['discord-bot-token', 'cloudflare-tunnel-token'].includes(credential.name)));
const CREDENTIAL_BY_NAME = new Map(ALL_CREDENTIALS.map((credential) => [credential.name, credential]));
const DISCORD_VERIFICATION_RECORD = 'dwbot-discord-token-verification';

function discordTokenFingerprint(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function verificationRecord(token, botId) {
  return JSON.stringify({ version: 1, botId, tokenSha256: discordTokenFingerprint(token) });
}

function matchesVerifiedToken(token, serialized) {
  if (typeof token !== 'string' || typeof serialized !== 'string') return false;
  let record;
  try { record = JSON.parse(serialized); } catch { return false; }
  if (!record || Object.keys(record).sort().join(',') !== 'botId,tokenSha256,version' ||
      record.version !== 1 || !/^\d{17,24}$/.test(record.botId || '') || !/^[a-f0-9]{64}$/.test(record.tokenSha256 || '')) return false;
  const current = Buffer.from(discordTokenFingerprint(token), 'hex');
  const prior = Buffer.from(record.tokenSha256, 'hex');
  return current.length === prior.length && timingSafeEqual(current, prior);
}

function validateActor(actor) {
  const identity = typeof actor?.identity === 'string' ? actor.identity.trim() : '';
  if (!identity || identity.length > 100 || actor?.role !== 'administrator') {
    throw new Error('Credential setup access is not authorized.');
  }
  return Object.freeze({ identity, role: 'administrator' });
}

function validateSecret(name, secret) {
  if (typeof secret !== 'string' || secret.length < 1 || secret.length > 1200 || !secret.trim() ||
      /[\u0000-\u001f\u007f]/.test(secret)) {
    throw new Error('Credential value is invalid or exceeds the protected-store limit.');
  }
  if (name === 'discord-replay-intake-webhook-url') {
    let url;
    try { url = new URL(secret); } catch { throw new Error('Discord replay webhook URL is invalid.'); }
    if (url.protocol !== 'https:' || !['discord.com', 'discordapp.com'].includes(url.hostname) ||
        !url.pathname.startsWith('/api/webhooks/')) {
      throw new Error('Discord replay webhook URL must use the official HTTPS webhook endpoint.');
    }
  }
}

function descriptor(credential, status) {
  return Object.freeze({ ...credential, status, restartRequired: !['not_configured', 'unavailable'].includes(status) });
}

export function createCredentialSetupService({ store, audit, authorize, discordBotTokenValidator } = {}) {
  if (!store || typeof store.has !== 'function' || typeof store.set !== 'function' || typeof store.delete !== 'function' ||
      !audit || typeof audit.append !== 'function' || typeof authorize !== 'function') {
    throw new Error('Credential setup requires a protected store, audit service, and authorization callback.');
  }

  async function authorizeActor(actor, operation) {
    const safeActor = validateActor(actor);
    if (await authorize(safeActor, Object.freeze({ operation })) !== true) {
      throw new Error('Credential setup access is not authorized.');
    }
    return safeActor;
  }

  async function statusFor(credential) {
    try {
      const present = await store.has(credential.name);
      if (!present) return descriptor(credential, 'not_configured');
      if (credential.name !== 'discord-bot-token' || typeof store.get !== 'function') {
        return descriptor(credential, 'stored_unverified');
      }
      const [token, savedVerification] = await Promise.all([
        store.get(credential.name), store.get(DISCORD_VERIFICATION_RECORD),
      ]);
      return descriptor(credential, matchesVerifiedToken(token, savedVerification) ? 'verified' : 'stored_unverified');
    } catch {
      return descriptor(credential, 'unavailable');
    }
  }

  async function getStatus({ actor } = {}) {
    await authorizeActor(actor, 'read-setup-credentials');
    const credentials = await Promise.all(VISIBLE_CREDENTIALS.map(statusFor));
    return Object.freeze({ status: credentials.some((item) => item.status === 'unavailable') ? 'partially_unavailable' : 'available',
      credentials: Object.freeze(credentials) });
  }

  async function save({ actor, name, secret } = {}) {
    const safeActor = await authorizeActor(actor, 'manage-setup-credentials');
    const credential = CREDENTIAL_BY_NAME.get(name);
    if (!credential) throw new Error('A recognized DWBOT credential name is required.');
    if (name === 'discord-bot-token') throw new Error('Discord bot tokens must be verified with Discord before storage.');
    validateSecret(name, secret);
    const wasStored = await store.has(name);
    await store.set(name, secret);
    await audit.append({ actor: safeActor, action: 'setup.credential.store', targetType: 'setup_credential', targetId: name,
      before: { configured: wasStored }, after: { configured: true, validation: 'not_validated' } });
    return Object.freeze({ credential: descriptor(credential, 'stored_unverified') });
  }

  async function verifyDiscordAndSave({ actor, secret } = {}) {
    const safeActor = await authorizeActor(actor, 'manage-setup-credentials');
    if (typeof discordBotTokenValidator !== 'function') {
      throw Object.assign(new Error('Discord bot-token validation is unavailable.'), { code: 'discord_token_validation_unavailable' });
    }
    validateSecret('discord-bot-token', secret);
    const identity = await discordBotTokenValidator(secret);
    if (!identity || typeof identity.botId !== 'string' || !/^\d{17,24}$/.test(identity.botId)) {
      throw Object.assign(new Error('Discord did not confirm a bot identity.'), { code: 'discord_token_invalid' });
    }
    const wasStored = await store.has('discord-bot-token');
    await store.set('discord-bot-token', secret);
    await store.set(DISCORD_VERIFICATION_RECORD, verificationRecord(secret, identity.botId));
    await audit.append({ actor: safeActor, action: 'setup.credential.verify_store', targetType: 'setup_credential', targetId: 'discord-bot-token',
      before: { configured: wasStored }, after: { configured: true, discordBotId: identity.botId, validation: 'verified' } });
    return Object.freeze({ credential: Object.freeze({
      ...descriptor(CREDENTIAL_BY_NAME.get('discord-bot-token'), 'verified'),
      verification: 'discord_confirmed_for_this_save', botId: identity.botId,
    }) });
  }

  async function remove({ actor, name } = {}) {
    const safeActor = await authorizeActor(actor, 'manage-setup-credentials');
    const credential = CREDENTIAL_BY_NAME.get(name);
    if (!credential) throw new Error('A recognized DWBOT credential name is required.');
    const wasStored = await store.has(name);
    await store.delete(name);
    if (name === 'discord-bot-token') await store.delete(DISCORD_VERIFICATION_RECORD);
    await audit.append({ actor: safeActor, action: 'setup.credential.remove', targetType: 'setup_credential', targetId: name,
      before: { configured: wasStored }, after: { configured: false } });
    return Object.freeze({ credential: descriptor(credential, 'not_configured') });
  }

  return Object.freeze({ getStatus, save, verifyDiscordAndSave, remove });
}

