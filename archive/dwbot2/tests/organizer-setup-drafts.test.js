import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { QUESTIONNAIRE_CATALOG } from '../src/setup/tournament-questionnaire.js';
import { createOrganizerSetupDraftService } from '../src/application/organizer-setup-drafts.js';
import { completeOrganizerAnswers } from './fixtures/complete-organizer-answers.js';

const owner = Object.freeze({ identity: 'synthetic-owner', role: 'administrator' });
const participant = Object.freeze({ identity: 'synthetic-participant', role: 'participant' });

async function withService(fn, authorize = (actor) => actor?.role === 'administrator' || actor?.role === 'operator') {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-organizer-setup-'));
  const opened = openDatabase({ dataDir });
  let tick = 0;
  const service = createOrganizerSetupDraftService({
    repository: opened.repositories.organizerSetupDrafts,
    authorize,
    now: () => new Date(Date.UTC(2026, 10, 8, 12, 0, tick++)).toISOString(),
  });
  try { await fn({ dataDir, opened, service }); }
  finally { opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

test('new organizer draft persists locally as incomplete and never event-ready', async () => {
  await withService(async ({ opened, service }) => {
    const result = await service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: {}, actor: owner });
    assert.equal(result.created, true);
    assert.equal(result.draft.revision, 1);
    assert.equal(result.draft.status, 'in_progress');
    assert.deepEqual(result.draft.answers, {});
    assert.equal(result.evaluation.status, 'incomplete');
    assert.equal(result.evaluation.eventReady, false);
    assert.equal(result.evaluation.hostApprovalRequired, true);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_drafts').get().count, 1);
  });
});

test('saving a valid partial answer increments revision and reloads the same private draft', async () => {
  await withService(async ({ service }) => {
    const first = await service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: {}, actor: owner });
    const nextAnswers = { event_shape: { choiceId: 'one_night_pilot' } };
    const second = await service.saveDraft({
      draftId: first.draft.draftId, expectedRevision: 1,
      registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: nextAnswers, actor: owner,
    });
    assert.equal(second.created, false);
    assert.equal(second.draft.revision, 2);
    assert.deepEqual(second.draft.answers, nextAnswers);
    assert.equal(second.evaluation.status, 'incomplete');
    assert.equal((await service.getDraft({ draftId: first.draft.draftId, actor: owner })).draft.updatedBy, owner.identity);
  });
});

function completePilotAnswers() {
  return completeOrganizerAnswers({
    wants_participant_viewer: { choiceId: 'yes' },
    participant_view_pages: [{ choiceId: 'event_overview' }, { choiceId: 'standings' }],
    participant_public_fields: [{ choiceId: 'player_display_name' }, { choiceId: 'overall_standing' }, { choiceId: 'published_battle_score' }],
  });
}
test('completed questionnaire draft returns reviewable rules and a participant-view manifest', async () => {
  await withService(async ({ service }) => {
    const result = await service.saveDraft({
      registryVersion: QUESTIONNAIRE_CATALOG.registryVersion,
      answers: completePilotAnswers(),
      actor: owner,
    });
    assert.equal(result.draft.status, 'complete_for_host_review');
    assert.equal(result.derivedArtifacts.rulePackage.status, 'draft');
    assert.equal(result.derivedArtifacts.rulePackage.eventReady, false);
    assert.equal(result.derivedArtifacts.participantViewManifest.enabled, true);
    assert.equal(result.derivedArtifacts.rulePackage.blockers.some((blocker) => blocker.code === 'general_rule_set_unresolved'), false);
    assert.equal(result.derivedArtifacts.rulePackage.generalRuleSet.version, 'v3.22');
    assert.ok(result.derivedArtifacts.rulePackage.generalRuleSet.clauseIds.includes('D21'));
    assert.equal(result.derivedArtifacts.rulePackage.eventConfigVersion, result.draft.draftId + '.r1');
    assert.ok(result.derivedArtifacts.rulePackage.participantEdition.sections.some((section) => section.questionId === 'event_shape'));
    assert.ok(result.derivedArtifacts.rulePackage.administratorEdition.sections.some((section) => section.questionId === 'discord_channel_role_plan'));
    assert.equal(result.derivedArtifacts.participantViewManifest.questionnaireRegistryVersion, QUESTIONNAIRE_CATALOG.registryVersion);
  });
});
test('stale revision cannot overwrite a newer organizer draft', async () => {
  await withService(async ({ service }) => {
    const first = await service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: {}, actor: owner });
    await service.saveDraft({ draftId: first.draft.draftId, expectedRevision: 1, registryVersion: QUESTIONNAIRE_CATALOG.registryVersion,
      answers: { event_shape: { choiceId: 'one_night_pilot' } }, actor: owner });
    await assert.rejects(() => service.saveDraft({ draftId: first.draft.draftId, expectedRevision: 1,
      registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: {}, actor: owner }), /revision conflict/i);
    assert.equal((await service.getDraft({ draftId: first.draft.draftId, actor: owner })).draft.revision, 2);
  });
});

test('unknown, malformed, or inapplicable answers are rejected without replacing the saved draft', async () => {
  await withService(async ({ opened, service }) => {
    const first = await service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: {}, actor: owner });
    await assert.rejects(() => service.saveDraft({ draftId: first.draft.draftId, expectedRevision: 1,
      registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: { private_credential: 'do-not-store' }, actor: owner }),
      (error) => error.code === 'invalid_questionnaire_answers' && error.validation.invalidAnswers.some((item) => item.reason === 'unknown_question'));
    assert.equal(opened.db.prepare('SELECT answers_json FROM organizer_setup_drafts').get().answers_json, '{}');
  });
});

test('organizer drafts reject unapproved stale catalog versions', async () => {
  await withService(async ({ opened, service }) => {
    await assert.rejects(() => service.saveDraft({ registryVersion: 'old-registry', answers: {}, actor: owner }), /catalog version/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_drafts').get().count, 0);
  });
});

test('current draft lookup refuses to reinterpret an older registry revision', async () => {
  await withService(async ({ opened }) => {
    const first = createOrganizerSetupDraftService({
      repository: opened.repositories.organizerSetupDrafts,
      authorize: (actor) => actor?.role === 'administrator',
      now: () => '2026-11-08T12:00:00.000Z',
    });
    const saved = await first.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: {}, actor: owner });
    const newer = createOrganizerSetupDraftService({
      repository: opened.repositories.organizerSetupDrafts,
      authorize: (actor) => actor?.role === 'administrator',
      now: () => '2026-11-09T12:00:00.000Z',
      catalog: { ...QUESTIONNAIRE_CATALOG, registryVersion: '2026-11-09.3' },
    });
    await assert.rejects(() => newer.getCurrentDraft({ actor: owner }), /catalog version/i);
    assert.equal(opened.repositories.organizerSetupDrafts.getDraft({ draftId: saved.draft.draftId }).registryVersion, QUESTIONNAIRE_CATALOG.registryVersion);
  });
});

test('participants cannot read or change organizer questionnaire drafts', async () => {
  await withService(async ({ service }) => {
    await assert.rejects(() => service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: {}, actor: participant }), /not authorized/i);
    await assert.rejects(() => service.getCurrentDraft({ actor: participant }), /not authorized/i);
  });
});

test('invalid draft size is rejected before any database write', async () => {
  await withService(async ({ opened, service }) => {
    const tooLarge = { event_shape: { choiceId: 'custom_calendar', detail: 'x'.repeat(4001) } };
    await assert.rejects(() => service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: tooLarge, actor: owner }),
      (error) => error.code === 'invalid_questionnaire_answers');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_drafts').get().count, 0);
  });
});

test('organizer review requires a complete, current preview and records an approval that is never event readiness', async () => {
  await withService(async ({ opened, service }) => {
    const incomplete = await service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: {}, actor: owner });
    await assert.rejects(() => service.reviewDraft({
      draftId: incomplete.draft.draftId, expectedRevision: 1, registryVersion: QUESTIONNAIRE_CATALOG.registryVersion,
      sourceRuleCatalogVersion: '2026-11-08.3', artifactSha256: 'a'.repeat(64), decision: 'approved_for_prerequisites',
      acknowledgeReview: true, actor: owner,
    }), /complete/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_reviews').get().count, 0);

    const saved = await service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: completePilotAnswers(), actor: owner });
    assert.equal(saved.reviewState.status, 'pending');
    const approved = await service.reviewDraft({
      draftId: saved.draft.draftId, expectedRevision: saved.draft.revision,
      registryVersion: QUESTIONNAIRE_CATALOG.registryVersion,
      sourceRuleCatalogVersion: saved.derivedArtifacts.rulePackage.sourceRuleCatalogVersion,
      artifactSha256: saved.reviewState.artifactSha256,
      decision: 'approved_for_prerequisites', acknowledgeReview: true, actor: owner,
    });
    assert.equal(approved.review.decision, 'approved_for_prerequisites');
    assert.equal(approved.review.reviewerIdentity, owner.identity);
    assert.equal(approved.reviewState.status, 'approved_for_prerequisites');
    assert.equal(approved.derivedArtifacts.rulePackage.eventReady, false);
    assert.equal(approved.reviewState.eventReady, false);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_reviews').get().count, 1);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS count FROM admin_audit_events WHERE action = 'organizer_setup.review' AND redacted_after_json LIKE ?").get('%' + saved.draft.draftId + '%').count, 1);
  });
});

test('questionnaire edits make prior administrator review stale and require a new revision decision', async () => {
  await withService(async ({ opened, service }) => {
    const saved = await service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: completePilotAnswers(), actor: owner });
    await service.reviewDraft({ draftId: saved.draft.draftId, expectedRevision: 1, registryVersion: QUESTIONNAIRE_CATALOG.registryVersion,
      sourceRuleCatalogVersion: saved.derivedArtifacts.rulePackage.sourceRuleCatalogVersion,
      artifactSha256: saved.reviewState.artifactSha256, decision: 'approved_for_prerequisites', acknowledgeReview: true, actor: owner });
    const changedAnswers = { ...saved.draft.answers, timezone: 'America/Chicago' };
    const changed = await service.saveDraft({ draftId: saved.draft.draftId, expectedRevision: 1,
      registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: changedAnswers, actor: owner });
    assert.equal(changed.draft.revision, 2);
    assert.equal(changed.reviewState.status, 'stale');
    assert.equal(changed.reviewState.eventReady, false);
    assert.notEqual(changed.reviewState.artifactSha256, saved.reviewState.artifactSha256);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_reviews').get().count, 1);
    assert.throws(() => opened.db.prepare('UPDATE organizer_setup_reviews SET reason = ?').run('tampered'), /immutable/i);
  });
});

test('administrator review rejects missing acknowledgement, stale artifact hash, and duplicate review', async () => {
  await withService(async ({ opened, service }) => {
    const saved = await service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: completePilotAnswers(), actor: owner });
    const base = { draftId: saved.draft.draftId, expectedRevision: 1, registryVersion: QUESTIONNAIRE_CATALOG.registryVersion,
      sourceRuleCatalogVersion: saved.derivedArtifacts.rulePackage.sourceRuleCatalogVersion,
      artifactSha256: saved.reviewState.artifactSha256, decision: 'approved_for_prerequisites', actor: owner };
    await assert.rejects(() => service.reviewDraft({ ...base, acknowledgeReview: false }), /acknowledge/i);
    await assert.rejects(() => service.reviewDraft({ ...base, artifactSha256: 'b'.repeat(64), acknowledgeReview: true }), /preview changed/i);
    await service.reviewDraft({ ...base, acknowledgeReview: true });
    await assert.rejects(() => service.reviewDraft({ ...base, acknowledgeReview: true }), /already been reviewed/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_reviews').get().count, 1);
  });
});

test('requesting changes requires a reason and does not count as approval', async () => {
  await withService(async ({ service }) => {
    const saved = await service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: completePilotAnswers(), actor: owner });
    const base = { draftId: saved.draft.draftId, expectedRevision: 1, registryVersion: QUESTIONNAIRE_CATALOG.registryVersion,
      sourceRuleCatalogVersion: saved.derivedArtifacts.rulePackage.sourceRuleCatalogVersion,
      artifactSha256: saved.reviewState.artifactSha256, decision: 'changes_requested', acknowledgeReview: true, actor: owner };
    await assert.rejects(() => service.reviewDraft(base), /reason/i);
    const reviewed = await service.reviewDraft({ ...base, reason: 'Confirm the selected map rotation.' });
    assert.equal(reviewed.reviewState.status, 'changes_requested');
    assert.equal(reviewed.reviewState.eventReady, false);
  });
});

test('unresolved source conflicts remain blockers to administrator approval', async () => {
  await withService(async ({ opened, service }) => {
    const answers = { ...completePilotAnswers(), registration_method: { choiceId: 'show_up' } };
    const saved = await service.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers, actor: owner });
    assert.equal(saved.draft.status, 'complete_for_host_review');
    assert.ok(saved.derivedArtifacts.rulePackage.blockers.some((blocker) => blocker.questionId === 'registration_method'));
    await assert.rejects(() => service.reviewDraft({
      draftId: saved.draft.draftId, expectedRevision: 1, registryVersion: QUESTIONNAIRE_CATALOG.registryVersion,
      sourceRuleCatalogVersion: saved.derivedArtifacts.rulePackage.sourceRuleCatalogVersion,
      artifactSha256: saved.reviewState.artifactSha256, decision: 'approved_for_prerequisites', acknowledgeReview: true, actor: owner,
    }), (error) => error.code === 'organizer_review_blocked' && error.blockers.some((blocker) => blocker.questionId === 'registration_method'));
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_reviews').get().count, 0);
  });
});

