import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  allowsPairedReplayUpload,
  buildEvidencePolicyInstructions,
  evidenceChecklistEntries,
  evidenceItemsForOccurrence,
  hasScreenshotEvidenceChoice,
} from '../src/participant-viewer/evidence-policy.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const items = (replay, log, screenshot = 'not_collected') => [
  { id: 'replay', status: replay }, { id: 'python_log', status: log },
  { id: 'team_score', status: screenshot },
];

test('tournament-wide evidence policy separates replay evidence from score values', () => {
  const policy = { scope: 'tournament_wide', items: items('required', 'optional', 'required') };
  assert.deepEqual(evidenceItemsForOccurrence(policy, 'tournament_wide'), policy.items);
  assert.equal(allowsPairedReplayUpload(policy.items), true);
  assert.deepEqual(evidenceChecklistEntries(policy.items).map((item) => [item.label, item.status]), [
    ['.wowsreplay file', 'Required'], ['Score value from battle log', 'Optional'], ['Team Score screenshot (includes Base XP)', 'Required'],
  ]);
  assert.match(buildEvidencePolicyInstructions(policy, 'tournament_wide'), /Full battle logs are not accepted/);
});

test('per-occurrence policy never inherits another occurrence checklist or replay permission', () => {
  const policy = { scope: 'per_occurrence_override', occurrences: [
    { gameId: 'game-a', roundNumber: 1, gameNumber: 1, items: items('required', 'required', 'optional') },
    { gameId: 'game-b', roundNumber: 1, gameNumber: 2, items: items('optional', 'not_collected', 'not_collected') },
  ] };
  assert.equal(evidenceItemsForOccurrence(policy, ''), null);
  assert.equal(allowsPairedReplayUpload(evidenceItemsForOccurrence(policy, 'game-a')), true);
  assert.equal(allowsPairedReplayUpload(evidenceItemsForOccurrence(policy, 'game-b')), true);
  assert.equal(allowsPairedReplayUpload(evidenceItemsForOccurrence(policy, 'missing-game')), false);
  assert.match(buildEvidencePolicyInstructions(policy, ''), /Select the scheduled game occurrence/);
  assert.match(buildEvidencePolicyInstructions(policy, 'game-b'), /Score value from battle log: Not collected/);
  assert.equal(hasScreenshotEvidenceChoice(evidenceItemsForOccurrence(policy, 'game-a')), true);
  assert.equal(hasScreenshotEvidenceChoice(evidenceItemsForOccurrence(policy, 'game-b')), false);
});

test('only an allowed replay enables the battle evidence control', () => {
  assert.equal(allowsPairedReplayUpload(items('optional', 'not_collected')), true);
  assert.equal(allowsPairedReplayUpload(items('not_collected', 'required')), false);
  assert.equal(allowsPairedReplayUpload(items('not_collected', 'not_collected')), false);
  const instructions = buildEvidencePolicyInstructions({ scope: 'tournament_wide', items: items('not_collected', 'required') }, 'tournament_wide');
  assert.match(instructions, /Score value from battle log: Required/);
  assert.match(instructions, /Use the private score form/);
});

test('unknown evidence identifiers are omitted from the safe participant checklist', () => {
  const entries = evidenceChecklistEntries([{ id: 'private_internal_id', status: 'required' }, { id: 'replay', status: 'strange' }]);
  assert.deepEqual(entries, [{ id: 'replay', label: '.wowsreplay file', status: 'Not specified' }]);
});

test('unknown policy scopes cannot enable evidence controls', () => {
  const policy = { scope: 'unknown', items: items('required', 'required', 'required') };
  assert.equal(evidenceItemsForOccurrence(policy, 'tournament_wide'), null);
  assert.equal(allowsPairedReplayUpload(evidenceItemsForOccurrence(policy, 'tournament_wide')), false);
  assert.match(buildEvidencePolicyInstructions(policy), /No event-specific evidence checklist/);
});

test('participant viewer refreshes checklist and button policy when occurrence changes', async () => {
  const source = await fs.readFile(path.join(root, 'src/participant-viewer/viewer.js'), 'utf8');
  assert.match(source, /evidenceOccurrence\.addEventListener\('change',[\s\S]*?updateEvidencePolicyPresentation\(\)/);
  assert.match(source, /chooseReplayButton\.disabled = !replayUploadAvailable \|\| replayUploadInProgress \|\| !replayAllowed/);
  assert.match(source, /if\(!currentEvidencePolicy\|\|!\['tournament_wide','per_occurrence_override'\]\.includes\(currentEvidencePolicy\.scope\)\)/);
  assert.doesNotMatch(source, /occurrences\s*\|\|\s*\[\]\)\.some\(item=>Array\.isArray\(item\.items\).*replay/);
});
