import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { createEventScoringCoefficientsRepository } from '../src/persistence/event-scoring-coefficients-repository.js';

async function fixture() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-score-profile-'));
  const opened = openDatabase({ dataDir });
  const now = '2026-11-12T12:00:00.000Z';
  opened.db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES('e1','SYN','Synthetic','pilot','UTC','draft','v1',?,?)").run(now,now);
  const artifacts = { rulePackage:{compiledScoringProfile:{ready:true}} };
  const hash = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
  opened.db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES('d1','v1','{}','in_progress',1,'admin','admin',?,?)").run(now,now);
  opened.db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('r1','d1',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(hash,now);
  opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('c1','d1',1,'v1','v1',?,'r1',?,'admin',?)").run(hash,'a'.repeat(64),now);
  const configuration = opened.repositories.eventConfigurations.activate({ eventId:'e1',confirmationId:'c1',artifacts,actor:{identity:'admin',role:'administrator'},reason:'Synthetic setup',activatedAt:now });
  return { dataDir, opened, now, configuration };
}

test('event scoring coefficients are versioned, validated, audited and immutable', async () => {
  const value = await fixture();
  try {
    const { opened, now, configuration } = value;
    const repo = opened.repositories.eventScoringCoefficients;
    const actor = { identity:'admin', role:'administrator' };
    const initial = repo.getLatest({ eventId:'e1', scoringNightKey:'2026-11-12', eventConfigurationId:configuration.event_configuration_id });
    assert.equal(initial, null);
    const request = { eventId:'e1', eventConfigurationId:configuration.event_configuration_id, scoringNightKey:'2026-11-12', scoreKind:'damage',
      settings:{pool:100,multiplier:1,tierPower:1}, classWeights:{Destroyer:1,Cruiser:1,Battleship:1}, expectedVersion:0,
      actor, reason:'Set neutral event-night coefficients', createdAt:now };
    const first = repo.save(request);
    assert.equal(first.profileVersion, 1);
    assert.equal(repo.getLatest({eventId:'e1',scoringNightKey:'2026-11-12',eventConfigurationId:configuration.event_configuration_id}).profileSha256, first.profileSha256);
    const second = repo.save({...request,expectedVersion:1,settings:{pool:100,multiplier:1.2,tierPower:1},reason:'Increase event-night multiplier'});
    assert.equal(second.profileVersion, 2);
    assert.equal(repo.getLatest({eventId:'e1',scoringNightKey:'2026-11-12'}).settings.multiplier, 1.2);
    assert.throws(()=>repo.save({...request,expectedVersion:2,settings:{pool:100,multiplier:5.1,tierPower:1}}),/outside its supported range/);
    assert.throws(()=>repo.save({...request,expectedVersion:2,settings:{pool:100,multiplier:1,tierPower:1},classWeights:{Destroyer:1,Cruiser:1}}),/must define/);
    assert.throws(()=>repo.save({...request,expectedVersion:1}),/changed since it was loaded/);
    assert.throws(()=>opened.db.prepare('UPDATE event_scoring_coefficient_versions SET reason=?').run('tamper'),/immutable/);
    assert.throws(()=>opened.db.prepare('DELETE FROM event_scoring_coefficient_versions').run(),/immutable/);
    assert.equal(opened.db.prepare("SELECT count(*) AS count FROM admin_audit_events WHERE action='scoring.coefficients.save'").get().count,2);
  } finally {
    value.opened.close();
    await fs.rm(value.dataDir,{recursive:true,force:true});
  }
});

test('event scoring coefficient save rolls back the profile when audit fails', async () => {
  const value = await fixture();
  try {
    const repo = createEventScoringCoefficientsRepository({db:value.opened.db,adminAudit:{insertInTransaction(){throw new Error('synthetic audit failure');}}});
    assert.throws(()=>repo.save({eventId:'e1',eventConfigurationId:value.configuration.event_configuration_id,scoringNightKey:'2026-11-12',scoreKind:'grand',
      settings:{multiplier:1,tierWeight:1,damageWeight:1,killsWeight:1,timeWeight:1},classWeights:{Destroyer:1,Cruiser:1,Battleship:1},expectedVersion:0,
      actor:{identity:'admin',role:'administrator'},reason:'Synthetic rollback',createdAt:value.now}),/synthetic audit failure/);
    assert.equal(value.opened.db.prepare('SELECT count(*) AS count FROM event_scoring_coefficient_versions').get().count,0);
  } finally { value.opened.close(); await fs.rm(value.dataDir,{recursive:true,force:true}); }
});

test('coefficient versions remain monotonic while profiles stay scoped to each event configuration', async () => {
  const value=await fixture();
  try{
    const {opened,configuration,now}=value;const repo=opened.repositories.eventScoringCoefficients;const actor={identity:'admin',role:'administrator'};
    const base={eventId:'e1',eventConfigurationId:configuration.event_configuration_id,scoringNightKey:'2026-11-12',scoreKind:'damage',settings:{pool:100,multiplier:1,tierPower:1},classWeights:{Destroyer:1,Cruiser:1,Battleship:1},expectedVersion:0,actor,reason:'Initial profile',createdAt:now};
    const first=repo.save(base);assert.equal(first.profileVersion,1);
    const nextJson=JSON.stringify({rulePackage:{compiledScoringProfile:{ready:true}}});const nextHash=createHash('sha256').update(nextJson).digest('hex');
    opened.db.prepare('INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES(?,?,?,?,?,?,?,?,?)').run('c2','e1',2,'c1',nextJson,nextHash,'admin',now,'Synthetic configuration update');
    assert.equal(repo.getLatest({eventId:'e1',scoringNightKey:'2026-11-12',eventConfigurationId:'c2'}),null);
    const second=repo.save({...base,eventConfigurationId:'c2',expectedVersion:0,reason:'Profile for current configuration'});
    assert.equal(second.profileVersion,2);assert.equal(repo.getLatest({eventId:'e1',scoringNightKey:'2026-11-12',eventConfigurationId:configuration.event_configuration_id}).profileVersion,1);assert.equal(repo.getLatest({eventId:'e1',scoringNightKey:'2026-11-12',eventConfigurationId:'c2'}).profileVersion,2);
  }finally{value.opened.close();await fs.rm(value.dataDir,{recursive:true,force:true});}
});

test('phase pool defaults are versioned, configuration-scoped, audited and immutable', async () => {
  const value=await fixture();
  try {
    const {opened,configuration,now}=value;
    const repo=opened.repositories.eventScoringCoefficients;
    const actor={identity:'admin',role:'administrator'};
    const request={eventId:'e1',eventConfigurationId:configuration.event_configuration_id,tournamentPhase:'regular_season',poolAmount:250,
      expectedVersion:0,actor,reason:'Set regular-season default',createdAt:now};
    assert.equal(repo.getLatestPhasePool({eventId:'e1',tournamentPhase:'regular_season',eventConfigurationId:configuration.event_configuration_id}),null);
    const first=repo.savePhasePool(request);
    assert.equal(first.profileVersion,1);
    assert.equal(repo.getLatestPhasePool({eventId:'e1',tournamentPhase:'regular_season',eventConfigurationId:configuration.event_configuration_id}).poolAmount,250);
    const second=repo.savePhasePool({...request,poolAmount:300,expectedVersion:1,reason:'Adjust regular-season default'});
    assert.equal(second.profileVersion,2);
    assert.equal(repo.getLatestPhasePool({eventId:'e1',tournamentPhase:'regular_season'}).poolAmount,300);
    assert.throws(()=>repo.savePhasePool({...request,expectedVersion:2,tournamentPhase:'final_grand_yolo'}),/invalid/);
    assert.throws(()=>repo.savePhasePool({...request,expectedVersion:2,poolAmount:-1}),/invalid/);
    assert.throws(()=>opened.db.prepare('UPDATE event_scoring_phase_pool_versions SET reason=?').run('tamper'),/immutable/);
    assert.throws(()=>opened.db.prepare('DELETE FROM event_scoring_phase_pool_versions').run(),/immutable/);
    assert.equal(opened.db.prepare("SELECT count(*) AS count FROM admin_audit_events WHERE action='scoring.phase-pool.save'").get().count,2);
  } finally { value.opened.close(); await fs.rm(value.dataDir,{recursive:true,force:true}); }
});
