import { createHash, randomUUID } from 'node:crypto';
import { assertSettingsEditable } from './settings-deadline.js';
import { createMetricCollectionPolicy, METRIC_CATALOG_VERSION } from '../scoring/metric-catalog.js';
import { SCORING_SOURCE_SHA256, SCORING_VERSION } from '../scoring/workbook-scorer.js';
const ID = /^[A-Za-z0-9_-]{1,80}$/;
export function createEventConfigurationsRepository({ db, adminAudit }) {
  function getLatest({ eventId }) {
    if (!ID.test(eventId || '')) throw new Error('Invalid event configuration lookup.');
    const row = db.prepare('SELECT * FROM event_configuration_versions WHERE event_id = ? ORDER BY configuration_version DESC LIMIT 1').get(eventId);
    if (!row) return null;
    if (createHash('sha256').update(row.configuration_json).digest('hex') !== row.configuration_sha256) throw new Error('Stored event configuration hash mismatch.');
    return Object.freeze({ ...row, configuration: JSON.parse(row.configuration_json) });
  }
  function activate({ eventId, confirmationId, artifacts, actor, reason, activatedAt = new Date().toISOString() }) {
    if (actor?.role !== 'administrator' || !ID.test(eventId || '') || !ID.test(confirmationId || '') || typeof reason !== 'string' || !reason.trim() || reason.length > 500) throw new Error('Administrator and valid configuration activation evidence are required.');
    const json = JSON.stringify(artifacts);
    if (!artifacts || typeof artifacts !== 'object' || Array.isArray(artifacts) || !json || Buffer.byteLength(json) > 1000000) throw new Error('Invalid generated configuration artifacts.');
    const rulePackage = artifacts.rulePackage;
    if (typeof rulePackage?.questionnaireRegistryVersion === 'string') {
      const metricPolicy = rulePackage.metricCollectionPolicy;
      try {
        if (!metricPolicy || metricPolicy.schemaVersion !== 1 || metricPolicy.catalogVersion !== METRIC_CATALOG_VERSION) throw new Error();
        createMetricCollectionPolicy(metricPolicy);
      } catch {
        throw new Error('Questionnaire-generated event configuration requires a complete versioned metric collection policy.');
      }
    }
    const hash = createHash('sha256').update(json).digest('hex');
    db.exec('BEGIN IMMEDIATE');
    try {
      const confirmation = db.prepare('SELECT artifact_sha256 FROM organizer_setup_readiness_confirmations WHERE confirmation_id = ?').get(confirmationId);
      if (!confirmation || confirmation.artifact_sha256 !== hash) throw new Error('Configuration must match confirmed questionnaire artifacts.');
      const prior = getLatest({ eventId });
      if(prior) assertSettingsEditable(db,{eventId,at:activatedAt});
      const id = randomUUID(); const version = (prior?.configuration_version || 0) + 1;
      db.prepare('INSERT INTO event_configuration_versions (event_configuration_id, event_id, configuration_version, setup_confirmation_id, configuration_json, configuration_sha256, activated_by, activated_at, amendment_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, eventId, version, confirmationId, json, hash, actor.identity, activatedAt, reason.trim());
      const scoringRuleSetId = `rules_${randomUUID().replaceAll('-', '')}`;
      db.prepare("INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, effective_from, status) VALUES (?, ?, 'DWBOT-SCORING-D13', ?, ?, 'active')")
        .run(scoringRuleSetId, SCORING_VERSION, SCORING_SOURCE_SHA256, activatedAt);
      db.prepare('UPDATE events SET scoring_rule_set_id = ?, updated_at = ? WHERE event_id = ?').run(scoringRuleSetId, activatedAt, eventId);
      adminAudit.insertInTransaction({ actor, action: 'event.configuration.activate', targetType: 'event', targetId: eventId, occurredAt: activatedAt, after: { configurationId: id, version, confirmationId, hash, scoringRuleSetId, scoringVersion: SCORING_VERSION, scoringSourceSha256: SCORING_SOURCE_SHA256, reason } });
      db.exec('COMMIT');
      return getLatest({ eventId });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return Object.freeze({ getLatest, activate });
}
