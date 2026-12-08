import { createHash, randomUUID } from 'node:crypto';

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export function createAdministrativeOperations(db) {
  const insert = db.prepare(`INSERT INTO administrative_operations
    (operation_id,actor_identity,action,route_hash,trace_id,started_at,state)
    VALUES (?,?,?,?,?,?,'pending') ON CONFLICT(operation_id) DO NOTHING`);
  const lookup = db.prepare('SELECT actor_identity,action,route_hash,state FROM administrative_operations WHERE operation_id=?');
  const finish = db.prepare(`UPDATE administrative_operations SET state=?, response_status=?, finished_at=?
    WHERE operation_id=? AND state='pending'`);
  return {
    recover() {
      // A reply can be lost after a domain transaction commits. Keep its key
      // reserved. Domain outboxes reconcile remote side effects independently.
      db.prepare("UPDATE administrative_operations SET state='interrupted',finished_at=? WHERE state='pending'")
        .run(new Date().toISOString());
    },
    begin(request, response, actor, action) {
      const id = request.headers['idempotency-key'] ?? randomUUID();
      if (typeof id !== 'string' || !uuid.test(id)) return { status: 400, error: 'invalid_operation_key' };
      const routeHash = createHash('sha256').update(request.method + ' ' + request.url).digest('hex');
      const traceId = response.getHeader('X-DWBOT-Trace-ID');
      const created = insert.run(id, actor.identity, action, routeHash, traceId, new Date().toISOString()).changes;
      response.setHeader('X-DWBOT-Operation-ID', id);
      if (!created) {
        const prior = lookup.get(id);
        const same = prior.actor_identity === actor.identity && prior.action === action && prior.route_hash === routeHash;
        return { status: 409, error: same ? 'operation_' + prior.state : 'operation_key_conflict' };
      }
      const complete = status => {
        const state = status >= 500 ? 'interrupted' : status >= 400 ? 'rejected' : 'completed';
        response.finishAdministrativeOperation = null;
        finish.run(state, status, new Date().toISOString(), id);
      };
      response.finishAdministrativeOperation = complete;
      response.once('close', () => {
        if (!response.finishAdministrativeOperation) return;
        try { complete(response.writableFinished ? response.statusCode : 503); }
        catch { console.error('Administrative operation completion could not be recorded.'); }
      });
      return null;
    },
  };
}
