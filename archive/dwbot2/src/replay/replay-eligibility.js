import { FIELD_NAMES } from '../domain/field-candidate-parser.js';
/** Evaluate stored replay evidence against verified roster/event associations. */
export function evaluateReplayEligibility({ result, verifiedAccountId, eventMatch, eventGameMatch = false, requiredFields = [], supportedVersions = [], trainingRoomVerified = false } = {}) {
  if (!result || !Array.isArray(result.fields) || !Array.isArray(requiredFields) || !Array.isArray(supportedVersions)) throw new Error('Replay eligibility input is invalid.');
  if (requiredFields.length === 0 || requiredFields.some(name => !FIELD_NAMES.includes(name)) || new Set(requiredFields).size !== requiredFields.length) throw new Error('A non-empty validated core required-field policy is required.');
  const reasons = [];
  if (!['review_required', 'training_room_review_required'].includes(result.status)) reasons.push('incomplete_or_unusable_replay');
  if (typeof verifiedAccountId !== 'string' || !/^[1-9]\d{0,23}$/.test(verifiedAccountId) || result.identity?.accountDbId !== verifiedAccountId) reasons.push('participant_identity_not_verified');
  if (eventMatch !== true) reasons.push('event_match_not_verified');
  if (eventGameMatch !== true) reasons.push('scheduled_event_game_not_verified');
  if (!supportedVersions.includes(result.metadata?.gameVersion)) reasons.push('client_version_not_verified');
  if (result.metadata?.battleResultsSchemaCompatible !== true) reasons.push('battle_results_schema_not_qualified');
  if (result.status === 'training_room_review_required' && trainingRoomVerified !== true) reasons.push('training_room_not_verified');
  const byName = new Map();
  for (const field of result.fields) {
    if (byName.has(field.fieldName)) throw new Error('Duplicate replay field evidence.');
    byName.set(field.fieldName, field);
  }
  for (const name of new Set(requiredFields)) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('Required field name is invalid.');
    const field = byName.get(name);
    if (!field || field.status !== 'candidate' || field.normalizedValue === null || field.normalizedValue === undefined || (typeof field.normalizedValue === 'number' && (!Number.isFinite(field.normalizedValue) || field.normalizedValue < 0)) || (typeof field.normalizedValue === 'string' && !field.normalizedValue.trim())) reasons.push('required_field_unavailable:' + name);
  }
  return Object.freeze({ eligible: reasons.length === 0, reasons: Object.freeze(reasons) });
}


/** Resolve account ownership from authoritative local roster verification. */
export function evaluateVerifiedReplayEligibility({ accountRepository, participantId, result, eventMatch, eventGameMatch = false, requiredFields, supportedVersions, trainingRoomVerified = false } = {}) {
  if (typeof accountRepository?.getActive !== 'function') throw new Error('Verified game-account repository is required.');
  const realm = result?.identity?.realm;
  if (!['NA', 'EU', 'ASIA'].includes(realm)) return Object.freeze({ eligible: false, reasons: Object.freeze(['account_realm_not_verified']) });
  const link = accountRepository.getActive({ participantId, realm });
  if (!link || link.verification_method !== 'administrator_verified' || link.revoked_at !== null) return Object.freeze({ eligible: false, reasons: Object.freeze(['participant_identity_not_verified']) });
  return evaluateReplayEligibility({ result, verifiedAccountId: link.account_db_id, eventMatch, eventGameMatch, requiredFields, supportedVersions, trainingRoomVerified });
}