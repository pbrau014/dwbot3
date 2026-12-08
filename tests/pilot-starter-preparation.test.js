import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { createOrganizerSetupDraftService } from '../src/application/organizer-setup-drafts.js';
import { createOrganizerSetupReadinessService } from '../src/application/organizer-setup-readiness.js';
import { createPilotStarterPreparation } from '../src/application/pilot-starter-preparation.js';
import { getPilotStarterEventTimes } from '../src/domain/pilot-starter-defaults.js';

test('authorized starter saves approved defaults, waits for Discord, then opens only its first match once', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-synthetic-starter-'));
  const opened = openDatabase({ dataDir: dir });
  const now = () => '2026-11-22T17:32:00.000Z';
  const actor = { identity: 'windows:synthetic-owner', role: 'administrator' };
  let discordReady = false;
  try {
    const setup = createOrganizerSetupDraftService({ repository: opened.repositories.organizerSetupDrafts, writeQueue: opened.writeQueue, authorize: () => true, now });
    const readiness = createOrganizerSetupReadinessService({ setupDraftService: setup, repository: opened.repositories.organizerSetupReadiness,
      authorize: () => true, now, prerequisitesProvider: () => ({ checks: [
        { id: 'discord-workspace', label: 'Discord access', status: discordReady ? 'ready' : 'pending', required: true },
      ] }) });
    const starter = createPilotStarterPreparation({ opened, setup, readiness, now });
    const initial = await starter.prepare({ actor });
    assert.equal(initial.status, 'waiting_for_discord');
    assert.equal(initial.event.status, 'draft');
    assert.equal(initial.reviewState.status, 'approved_for_prerequisites');
    assert.equal(initial.draft.answers.rule_summary_reviewed, true);
    assert.match(initial.draft.answers.unresolved_items, /Discord/);
    assert.equal(initial.event.startsAt, '2026-11-23T17:32:00.000Z');
    assert.equal(opened.repositories.events.getEventDetails({ eventId: initial.event.eventId }).participants.length, 8);
    assert.equal(opened.repositories.eventGames.list({ eventId: initial.event.eventId }).length, 0);
    discordReady = true;
    const started = await starter.complete({ actor });
    assert.equal(started.status, 'first_match_open');
    assert.equal(started.event.status, 'active');
    assert.equal(started.readiness.eventReady, true);
    const games = opened.repositories.eventGames.list({ eventId: initial.event.eventId });
    assert.equal(games.length, 1);
    assert.equal(games[0].status, 'open');
    assert.equal(games[0].map_name, 'Estuary');
    assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM score_results').get().n, 0);
    await starter.complete({ actor });
    assert.equal(opened.repositories.eventGames.list({ eventId: initial.event.eventId }).length, 1);
    assert.equal((await starter.prepare({ actor })).event.eventId, initial.event.eventId);
    const current = await setup.getCurrentDraft({ actor });
    await setup.saveDraft({ actor, draftId: current.draft.draftId, expectedRevision: current.draft.revision,
      registryVersion: current.draft.registryVersion, answers: { ...current.draft.answers, expected_scale: 'Changed by organizer' } });
    assert.equal((await starter.complete({ actor })).status, 'changed_by_organizer');
  } finally { opened.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('starter schedule is exactly 24 hours ahead and renders in the selected timezone', () => {
  const times = getPilotStarterEventTimes(new Date('2026-11-22T17:32:00.000Z'));
  assert.equal(times.startsAt, '2026-11-23T17:32:00.000Z');
  assert.equal(times.start, '2026-11-23T12:32');
});
