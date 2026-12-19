import { readFrozenAdmissionPolicy } from './frozen-admission-policy.js';

const action='evidence.measurement_policy.approved';
export function pendingMeasurementPolicy(db,eventId,gameId) {
  const game=db.prepare(`SELECT c.configuration_json FROM event_games g JOIN event_configuration_versions c
    ON c.event_id=g.event_id AND c.event_configuration_id=g.event_configuration_id
    WHERE g.game_id=? AND g.event_id=? AND g.status IN ('open','closed')`).get(gameId,eventId);
  if(!game)return null;
  const rules=JSON.parse(game.configuration_json).rulePackage;
  const evidence=rules?.evidenceCollectionPolicy;
  if(evidence?.pairedReplayLogUploadSupported!==true && evidence?.independentReplayLogUploadSupported!==true &&
     !rules?.evidenceRetentionPolicy?.participantPythonLog)return null;
  const policy=readFrozenAdmissionPolicy({db,eventId,gameId});
  if(!policy || !policy.items.some(item=>item.id==='python_log'&&item.status==='required'))return null;
  const revision=policy.openingSnapshotSha256;
  const receipt=db.prepare(`SELECT 1 FROM admin_audit_events WHERE action=? AND actor_role='administrator'
    AND target_type='event_game' AND target_id=? AND json_extract(redacted_after_json,'$.eventId')=?
    AND json_extract(redacted_after_json,'$.mode')='verified_measurements' AND json_extract(redacted_after_json,'$.revision')=?
    AND json_extract(redacted_after_json,'$.configurationSha256')=?`).get(action,gameId,eventId,revision,policy.configurationSha256);
  return receipt ? null : {eventId,gameId,revision,configurationSha256:policy.configurationSha256};
}

// Append a decision for the original frozen occurrence. Never rewrite the
// configuration, opening snapshot, historical score or stored evidence.
export function approveMeasurementPolicy({opened,eventId,gameId,actor,revision,occurredAt}) {
  const {db,repositories}=opened;
  if(!db.isTransaction || actor?.role!=='administrator')throw new Error('Administrator transaction required.');
  const state=db.prepare('SELECT status FROM events WHERE event_id=?').get(eventId);
  const target=pendingMeasurementPolicy(db,eventId,gameId);
  if(!target || target.revision!==revision || !['active','paused','closed'].includes(state?.status))
    throw Object.assign(new Error('Evidence policy changed.'),{code:'evidence_policy_changed',status:409});
  repositories.adminAudit.insertInTransaction({actor,action,targetType:'event_game',targetId:gameId,occurredAt,
    before:{mode:'legacy_original_required'},after:{...target,mode:'verified_measurements'}});
}
