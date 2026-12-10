/*
 * Create a fresh, isolated synthetic profile after the initial end-to-end run
 * exposed a simulated-clock ordering error. This preserves the original run,
 * reuses only its already-authorized single Discord message identity, and
 * rewinds only a copied synthetic profile before replaying the test timeline.
 */
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/persistence/database.js';

const SOURCE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE_ROOT = path.resolve(SOURCE_ROOT, '..', '..', '..');
const SOURCE_PROFILE = path.join(WORKSPACE_ROOT, 'synthetic-approved-pilot-profile');
const RECOVERY_PROFILE = path.join(WORKSPACE_ROOT, 'synthetic-approved-pilot-final-profile');
const EVIDENCE_DIR = path.join(SOURCE_ROOT, 'docs', 'evidence', 'runs', 'synthetic-approved-pilot-2026-11-16');
const EVENT_ID = '3cb5ad43-d806-45b5-9c08-06bd92a5719b';
const EVENT_CODE = 'SYN_PILOT_20261120';
const PUBLICATION_ID = 'SYNTH_PILOT_DISCORD_HUB';
const MESSAGE_ID = '1571894567492649001';
const CHANNEL_ID = '1571772428395483187';
const ADMIN_ID = '11111111111111111';
const actor = Object.freeze({ identity: ADMIN_ID, participantId: 'SYN_ADMIN', role: 'administrator' });

function assert(value, message) { if (!value) throw new Error(message); }
assert(path.resolve(RECOVERY_PROFILE).startsWith(WORKSPACE_ROOT + path.sep), 'Recovery profile must stay under the isolated workspace.');
assert(!(await fs.stat(RECOVERY_PROFILE).catch(() => null)), 'The fixed synthetic recovery profile already exists; refusing to overwrite it.');

const source = openDatabase({ dataDir: SOURCE_PROFILE });
try {
  const event = source.db.prepare('SELECT event_id,event_code,name,status FROM events WHERE event_id=?').get(EVENT_ID);
  assert(event?.event_code === EVENT_CODE && event.status === 'archived' && event.name.includes('NOT A REAL EVENT'),
    'The source must be the completed, unmistakably synthetic pilot.');
  const counts = {
    submissions: source.db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE event_id=?').get(EVENT_ID).n,
    scores: source.db.prepare('SELECT COUNT(*) AS n FROM score_results WHERE event_id=? AND round_number=1').get(EVENT_ID).n,
    publications: source.db.prepare('SELECT COUNT(*) AS n FROM discord_publications WHERE event_id=? AND publication_id=? AND channel_id=? AND message_id=? AND status=\'published\'').get(EVENT_ID, PUBLICATION_ID, CHANNEL_ID, MESSAGE_ID).n,
  };
  assert(counts.submissions === 14 && counts.scores === 2 && counts.publications === 1,
    'The source profile does not match the one completed synthetic event and authorized message.');
  const maxSelection = source.db.prepare(`SELECT MAX(rr.selected_at) AS at FROM reconciled_records rr
    JOIN submissions s USING(submission_id) WHERE s.event_id=?`).get(EVENT_ID).at;
  const earliestCalculation = source.db.prepare('SELECT MIN(calculated_at) AS at FROM score_results WHERE event_id=? AND round_number=1').get(EVENT_ID).at;
  assert(maxSelection && earliestCalculation && earliestCalculation < maxSelection,
    'The recovery is only permitted for the known simulated ordering defect.');
} finally { source.close(); }

await fs.cp(SOURCE_PROFILE, RECOVERY_PROFILE, { recursive: true, errorOnExist: true, force: false });
for (const name of ['event.json', 'README.md']) {
  await fs.copyFile(path.join(EVIDENCE_DIR, name), path.join(EVIDENCE_DIR, `first-attempt-${name}`), fsConstants.COPYFILE_EXCL);
}

const opened = openDatabase({ dataDir: RECOVERY_PROFILE });
try {
  const now = new Date().toISOString();
  opened.db.exec('BEGIN IMMEDIATE');
  try {
    const before = opened.db.prepare('SELECT status,closed_at,appeal_deadline_at,archived_at FROM events WHERE event_id=?').get(EVENT_ID);
    const removedScores = opened.db.prepare('DELETE FROM score_results WHERE event_id=? AND round_number=1').run(EVENT_ID).changes;
    assert(removedScores === 2, 'The copied profile must contain exactly the two stale synthetic scores.');
    opened.db.prepare(`UPDATE events SET status='active',closed_at=NULL,appeal_deadline_at=NULL,archived_at=NULL,updated_at=? WHERE event_id=?`).run(now, EVENT_ID);
    opened.db.prepare(`UPDATE event_schedule_items SET status='active',updated_at=? WHERE event_id=? AND schedule_item_id='SYN_PILOT_PUBLIC_SCHEDULE'`).run(now, EVENT_ID);
    opened.repositories.adminAudit.insertInTransaction({ actor, action: 'synthetic_pilot.test_profile_recovery',
      targetType: 'event', targetId: EVENT_ID, occurredAt: now, before,
      after: { status: 'active', scoreRowsReset: removedScores, reason: 'Replay the isolated synthetic test with score calculation sequenced after every selected claim; production profile untouched.' } });
    opened.db.exec('COMMIT');
  } catch (error) { opened.db.exec('ROLLBACK'); throw error; }
  assert(opened.db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok', 'Recovered SQLite profile failed integrity check.');
  assert(opened.db.prepare('PRAGMA foreign_key_check').all().length === 0, 'Recovered SQLite profile has a foreign-key violation.');
  console.log(JSON.stringify({ syntheticOnly: true, copiedProfile: path.relative(WORKSPACE_ROOT, RECOVERY_PROFILE).replaceAll('\\', '/'),
    eventCode: EVENT_CODE, submissionsRetained: 14, staleSyntheticScoresRemoved: 2, existingDiscordMessageRetained: MESSAGE_ID,
    sqliteIntegrity: 'ok', foreignKeyViolations: 0, noNetworkUsed: true }));
} finally { opened.close(); }
