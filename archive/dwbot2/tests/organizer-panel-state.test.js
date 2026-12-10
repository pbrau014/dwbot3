import test from 'node:test';
import assert from 'node:assert/strict';
import { readOrganizerPanelState, writeOrganizerPanelState } from '../src/ui/organizer-panel-state.js';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    values,
  };
}

test('organizer panels persist across launches and ignore unknown stored sections', () => {
  const localStorage = memoryStorage({ 'dwbot-single-night-organizer-sections': '["schedule","unknown","teams","teams"]' });
  const sections = readOrganizerPanelState('dwbot-single-night-organizer-sections', ['schedule', 'teams'], { localStorage, sessionStorage: null });
  assert.deepEqual([...sections], ['schedule', 'teams']);
  sections.add('review');
  assert.equal(writeOrganizerPanelState('dwbot-single-night-organizer-sections', sections, { localStorage, sessionStorage: null }), true);
  assert.deepEqual(JSON.parse(localStorage.values.get('dwbot-single-night-organizer-sections')), ['schedule', 'teams', 'review']);
});

test('organizer panel persistence migrates session state and falls back when persistent storage is blocked', () => {
  const sessionStorage = memoryStorage({ 'dwbot-four-night-organizer-sections': '["discord"]' });
  const blockedStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const sections = readOrganizerPanelState('dwbot-four-night-organizer-sections', ['discord'], { localStorage: blockedStorage, sessionStorage });
  assert.deepEqual([...sections], ['discord']);
  assert.equal(writeOrganizerPanelState('dwbot-four-night-organizer-sections', new Set(['review']), { localStorage: blockedStorage, sessionStorage }), true);
  assert.equal(sessionStorage.values.get('dwbot-four-night-organizer-sections'), '["review"]');
});

test('organizer panel state rejects malformed storage keys, oversized state, and invalid section names', () => {
  const localStorage = memoryStorage();
  assert.deepEqual([...readOrganizerPanelState('../bad', ['schedule'], { localStorage })], []);
  assert.equal(writeOrganizerPanelState('dwbot-panel-sections', new Set(['valid', '../escape']), { localStorage }), true);
  assert.equal(localStorage.values.get('dwbot-panel-sections'), '["valid"]');
  assert.equal(writeOrganizerPanelState('dwbot-panel-sections', new Set(['valid']), { localStorage: null, sessionStorage: null }), false);
});
