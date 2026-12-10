import { randomUUID } from 'node:crypto';
import { createPilotStarterAnswers, getPilotStarterEventTimes } from '../domain/pilot-starter-defaults.js';
import { QUESTIONNAIRE_CATALOG } from '../setup/tournament-questionnaire.js';

const AUTHORIZATION = 'Owner instruction 2026-11-22: prepare and approve all pilot defaults; start first match when actual Discord and local prerequisites are ready.';
const STARTER_ID = 'owner-authorized-v1';

/** A one-time, attributed starter. Existing events and changed drafts are never rewritten. */
export function createPilotStarterPreparation({ opened, setup, readiness, now = () => new Date().toISOString() }) {
  const { db, repositories: repos } = opened;
  const delegate = { identity: 'dwbot:owner-authorized-starter', role: 'administrator' };
  let pending;
  const serialize = (operation) => {
    const run = (pending || Promise.resolve()).catch(() => {}).then(operation);
    pending = run;
    return run;
  };
  const state = () => db.prepare('SELECT * FROM pilot_starter_preparations WHERE starter_id=?').get(STARTER_ID);
  async function read(actor) {
    const saved = state();
    if (!saved) return null;
    const current = await setup.getCurrentDraft({ actor });
    const unchanged = current?.draft.draftId === saved.setup_draft_id && current?.draft.revision === saved.draft_revision;
    const event = repos.events.getEventDetails({ eventId: saved.event_id })?.event;
    const checks = await readiness.getStatus({ actor });
    return { status: !unchanged ? 'changed_by_organizer' : saved.started_at ? (event?.status === 'active' ? 'first_match_open' : 'organizer_managed')
      : checks.blockers.every(c => c.id.startsWith('discord-')) ? 'waiting_for_discord' : 'waiting_for_prerequisites',
      event, draft: current?.draft, reviewState: current?.reviewState, readiness: checks,
      authorization: AUTHORIZATION, sampleRoster: true };
  }
  async function prepareCore(actor) {
    if (actor?.role !== 'administrator') throw new Error('Pilot starter requires administrator access.');
    if (state()) return read(actor);
    const time = now();
    const times = getPilotStarterEventTimes(new Date(time));
    const saved = await setup.saveDraft({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion,
      answers: createPilotStarterAnswers(new Date(time)), actor: delegate });
    await setup.reviewDraft({ draftId: saved.draft.draftId, expectedRevision: saved.draft.revision,
      registryVersion: saved.draft.registryVersion, sourceRuleCatalogVersion: saved.reviewState.sourceRuleCatalogVersion,
      artifactSha256: saved.reviewState.artifactSha256, decision: 'approved_for_prerequisites', acknowledgeReview: true, actor: delegate });
    const eventId = randomUUID();
    const eventCode = 'YOLO_STARTER_' + eventId.replaceAll('-', '').slice(0, 8).toUpperCase();
    const reason = AUTHORIZATION;
    repos.events.createEventWithAudit({ event: { eventId, eventCode, name: 'YOLO Starter Pilot (sample roster)', format: 'pilot',
      timezone: 'America/New_York', startsAt: times.startsAt, endsAt: times.endsAt,
      rulesVersion: saved.reviewState.sourceRuleCatalogVersion, createdAt: time, updatedAt: time },
      audit: { actor: delegate, action: 'event.create', targetType: 'event', targetId: eventId, occurredAt: time,
        after: { eventCode, status: 'draft', authorization: reason, sampleRoster: true } } });
    // Non-numeric identities cannot match a Discord user. They are explicit local placeholders.
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const team of ['Blue', 'Gold']) for (let n = 1; n <= 4; n++) {
        const participantId = randomUUID();
        db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES(?,?,?,?,?,'active')")
          .run(participantId, 'unlinked:' + participantId, `Sample ${team} 0${n}`, time, time);
        db.prepare('INSERT INTO event_participants(event_id,participant_id,roster_assignment,team_assignment,event_role,joined_at) VALUES(?,?,?,?,?,?)')
          .run(eventId, participantId, 'Sample slot; link a real participant before gameplay', team, n === 1 ? 'captain' : 'participant', time);
      }
      db.prepare('INSERT INTO pilot_starter_preparations(starter_id,setup_draft_id,draft_revision,event_id,authorization_ref,created_at) VALUES(?,?,?,?,?,?)')
        .run(STARTER_ID, saved.draft.draftId, saved.draft.revision, eventId, AUTHORIZATION, time);
      repos.adminAudit.insertInTransaction({ actor: delegate, action: 'organizer_setup.starter_authorization', targetType: 'event',
        targetId: eventId, occurredAt: time, after: { authorization: AUTHORIZATION, sampleRoster: true, samplePlayers: 8 } });
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return read(actor);
  }
  async function completeCore(actor) {
    if (actor?.role !== 'administrator') throw new Error('Pilot starter requires administrator access.');
    const before = await read(actor);
    if (!before || ['changed_by_organizer', 'first_match_open', 'organizer_managed'].includes(before.status)) return before;
    if (!before.readiness.canConfirm) return before;
    let confirmed = before.readiness;
    if (!confirmed.eventReady) confirmed = await readiness.confirm({ actor: delegate,
      expectedFingerprint: confirmed.readinessFingerprint, acknowledgeReadiness: true });
    const current = await setup.getCurrentDraft({ actor });
    const eventId = before.event.eventId;
    const config = repos.eventConfigurations.getLatest({ eventId }) || repos.eventConfigurations.activate({ eventId,
      confirmationId: confirmed.confirmation.confirmationId, artifacts: current.derivedArtifacts, actor: delegate,
      reason: AUTHORIZATION, activatedAt: now() });
    let games = repos.eventGames.list({ eventId });
    if (!games.length) {
      repos.eventGames.create({ eventId, configurationId: config.event_configuration_id, roundNumber: 1, gameNumber: 1,
        scoreKind: 'damage', tournamentPhase: 'pilot', startsAt: before.event.startsAt,
        endsAt: new Date(Date.parse(before.event.startsAt) + 20 * 60 * 1000).toISOString(),
        mapName: 'Estuary', battleMode: 'Standard Battle', actor: delegate, reason: AUTHORIZATION, createdAt: now() });
      games = repos.eventGames.list({ eventId });
    }
    if (before.event.status === 'draft') repos.events.transitionStatus({ eventId, nextStatus: 'scheduled', actor: delegate, reason: AUTHORIZATION, occurredAt: now() });
    const event = repos.events.getEventDetails({ eventId })?.event;
    if (event.status === 'scheduled') repos.events.transitionStatus({ eventId, nextStatus: 'active', actor: delegate, reason: AUTHORIZATION, occurredAt: now() });
    if (games[0].status === 'planned') repos.eventGames.transition({ gameId: games[0].game_id, nextStatus: 'open', actor: delegate,
      reason: 'Owner-authorized first-match intake opened. Scheduled battle time is unchanged; no played result is asserted.', occurredAt: now() });
    db.prepare('UPDATE pilot_starter_preparations SET started_at=? WHERE starter_id=?').run(now(), STARTER_ID);
    return read(actor);
  }
  return Object.freeze({ prepare: ({ actor }) => serialize(() => prepareCore(actor)),
    complete: ({ actor }) => serialize(() => completeCore(actor)), getStatus: ({ actor }) => read(actor) });
}
