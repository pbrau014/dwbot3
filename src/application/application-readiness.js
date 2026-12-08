const REQUIRED_APPLICATION_CHECKS = new Set([
  'discord-bot-token',
  'discord-workspace',
  'discord-participant-commands',
  'backup-schedule',
  'evidence-retention-enforcement',
]);

function validateActor(actor) {
  if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim() || actor.identity.length > 100) {
    throw new Error('Application readiness access is not authorized.');
  }
  return Object.freeze({identity:actor.identity.trim(),role:'administrator'});
}

export function createApplicationReadinessService({ prerequisitesProvider, database } = {}) {
  if (typeof prerequisitesProvider !== 'function' || !database?.connection || typeof database.schemaVersion !== 'string') {
    throw new Error('Application readiness requires the shared setup prerequisites and initialized database.');
  }

  async function getStatus({actor} = {}) {
    const safeActor = validateActor(actor);
    const journalReady = database.connection.journalMode === 'wal' && /^\d{4}$/.test(database.schemaVersion);
    const checks = [{
      id:'local-database',label:'Local database and schema',status:journalReady?'ready':'blocked',required:true,
      detail:journalReady?'The local database is initialized with WAL journaling and current schema migrations.':'The local database is not ready. Restart DWBOT and review its local health status.',
    }];
    let supplied;
    try { supplied = await prerequisitesProvider(Object.freeze({actor:safeActor,draft:null})); }
    catch { supplied = null; }
    const sourceChecks = Array.isArray(supplied?.checks) ? supplied.checks : [];
    for (const check of sourceChecks) {
      if (REQUIRED_APPLICATION_CHECKS.has(check.id)) checks.push(Object.freeze({...check,required:true}));
    }
    for (const id of REQUIRED_APPLICATION_CHECKS) {
      if (!checks.some(check=>check.id===id)) checks.push(Object.freeze({
        id,label:'Required application service',status:'unavailable',required:true,
        detail:'DWBOT could not check this application requirement. Refresh the screen and retry.',
      }));
    }
    const ready = checks.every(check=>!check.required||check.status==='ready'||check.status==='not_applicable');
    return Object.freeze({ready,checks:Object.freeze(checks)});
  }

  return Object.freeze({getStatus});
}
