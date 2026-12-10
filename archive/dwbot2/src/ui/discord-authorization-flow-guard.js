function targetKey(target = {}) {
  return JSON.stringify([String(target.guildId || ''), String(target.guildName || ''), String(target.existingChannelId || '')]);
}

export function createDiscordAuthorizationFlowGuard() {
  let revision = 0;
  return Object.freeze({
    invalidate() { revision += 1; },
    begin(target) { return Object.freeze({ revision, targetKey: targetKey(target) }); },
    isCurrent(request, target) {
      return request?.revision === revision && request.targetKey === targetKey(target);
    },
  });
}
