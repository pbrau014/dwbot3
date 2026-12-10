import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAdminPublicationTargets, publicationTargetStatus } from '../src/ui/admin-publication-targets-view.js';

function createNode(tag) {
  return { tag, textContent: '', type: '', dataset: {}, children: [], append(...children) { this.children.push(...children); } };
}
function target() {
  return { children: [], replaceChildren(...children) { this.children = children; } };
}

test('renders safe publication destination labels and enable/disable controls without raw destination data', () => {
  const container = target();
  const count = renderAdminPublicationTargets(container, { targets: [
    { targetKey: 'feed', destination: 'participant_feed', purpose: null, visibility: null, enabled: true, status: 'published', sourceVersion: 2, publishedVersion: 2 },
    { targetKey: 'pub_internal_1', destination: 'discord', purpose: 'participant_hub', visibility: 'public', enabled: false, status: 'disabled', sourceVersion: 3, publishedVersion: 2 },
  ] }, createNode);
  assert.equal(count, 1);
  const discord = container.children[0];
  assert.equal(discord.children.length, 1);
  assert.match(discord.children[0].textContent, /participant hub.*public.*disabled.*Disabled.*version 3\/2/);
  const visible = JSON.stringify(container.children.map((item) => item.children.map((child) => child.textContent)));
  assert.equal(visible.includes('333333333333333333'), false);
  assert.equal(visible.includes('feed.example'), false);
});

test('rejects malformed publication target lists before rendering', () => {
  assert.throws(() => renderAdminPublicationTargets(target(), null, createNode));
  assert.throws(() => renderAdminPublicationTargets(target(), { targets: [{ destination: 'unknown' }] }, createNode));
});

test('summarizes the saved publication state instead of showing a stale disabled label', () => {
  assert.equal(publicationTargetStatus({ targets: [
    { destination: 'discord', enabled: true },
    { destination: 'participant_feed', enabled: true },
  ] }), 'Outbound Discord publication is enabled for 1 destination.');
  assert.equal(publicationTargetStatus({ targets: [
    { destination: 'discord', enabled: false },
  ] }), 'No outbound Discord publication destinations are enabled.');
  assert.equal(publicationTargetStatus({ targets: [] }), 'No outbound Discord publication destinations are enabled.');
});

