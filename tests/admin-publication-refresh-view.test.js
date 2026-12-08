import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPublicationRefreshPreview, renderPublicProjectionPreview } from '../src/ui/admin-publication-refresh-view.js';

function target() {
  return { children: [], replaceChildren(...children) { this.children = children; } };
}
function element(tag) { return { tag, textContent: '' }; }

test('publication preview renders only safe destination state as inert text', () => {
  const node = target();
  const count = renderPublicationRefreshPreview(node, {
    eventId: 'event-1',
    feedEndpoint: 'https://secret.example/path',
    feed: { enabled: true, status: 'pending', sourceVersion: 4, publishedVersion: 3, lastPublishedAt: null,
      queue: { queueDepth: 2, queued: 1, retry: 1, processing: 0, nextRetryAt: '2026-11-09T12:05:00.000Z', staleAgeSeconds: 3600 } },
    connectorStatus: { feed: 'configured_not_checked', discord: 'configured_not_checked' },
    discord: [{ channelId: '333333333333333333', purpose: 'participant_hub', visibility: 'public', enabled: true,
      status: 'published', sourceVersion: 4, publishedVersion: 4, lastPublishedAt: '2026-11-09T12:00:00.000Z',
      queue: { queueDepth: 0, queued: 0, retry: 0, processing: 0, nextRetryAt: null, staleAgeSeconds: null } }],
  }, element);

  assert.ok(count > 8);
  assert.equal(node.children[0].textContent, 'Feed destination');
  assert.equal(node.children[1].textContent, 'Waiting to publish');
  const visibleRows = new Map();
  for (let index = 0; index < node.children.length; index += 2) visibleRows.set(node.children[index].textContent, node.children[index + 1].textContent);
  assert.equal(visibleRows.get('Discord participant hub · public'), 'Published');
  const visibleText = node.children.map((child) => child.textContent).join(' ');
  assert.match(visibleText, /queue depth 2/);
  assert.match(visibleText, /Configured · not checked/);
  assert.match(visibleText, /stale age 1 hour/);
  assert.equal(visibleText.includes('secret.example'), false);
  assert.equal(visibleText.includes('333333333333333333'), false);
  assert.equal(visibleText.includes('<img'), false);
});

test('publication preview rejects a missing or malformed status payload', () => {
  assert.throws(() => renderPublicationRefreshPreview(target(), null, element));
  assert.throws(() => renderPublicationRefreshPreview(target(), { discord: 'not-an-array' }, element));
});

test('public projection preview renders participant fields and Discord text as inert content', () => {
  const node = target();
  const result = renderPublicProjectionPreview(node, {
    snapshot: { schemaVersion: 2, view: { pageIds: ['event_overview', 'standings', 'event_schedule'], publicFieldIds: ['event_name', 'overall_standing', 'player_display_name', 'total_score', 'scheduled_at', 'phase_name'] },
      event: { eventCode: 'SYN1', name: '<img src=x>', format: null, timezone: null, status: null, startsAt: null, endsAt: null },
      sourceVersion: 1, dataAsOf: '2026-11-09T12:00:00.000Z', publishedAt: '2026-11-09T12:00:00.000Z',
      standings: [{ rank: 1, displayName: 'Pilot One', team: null,
        scoreTotalMicrounits: 1000000, battleScores: [] }],
      schedule: [{ title: 'Round 1', description: null, startsAt: '2026-11-10T12:00:00.000Z', endsAt: null, timezone: null, status: null }] },
    discordMessage: 'Standings for <img src=x>',
  }, element);
  assert.equal(result.standingCount, 1);
  assert.equal(result.scheduleCount, 1);
  assert.ok(node.children.every((child) => typeof child.textContent === 'string'));
  assert.equal(node.children.map((child) => child.textContent).join(' ').includes('<img src=x>'), true);
  assert.equal(node.children.some((child) => child.innerHTML), false);
});

test('public projection preview shows only sanitized host-approved award text',()=>{
 const node=target();
 const result=renderPublicProjectionPreview(node,{snapshot:{schemaVersion:6,view:{pageIds:['awards'],publicFieldIds:['public_award_details'],evidenceRequirements:null},
  event:{eventCode:'SYN1',name:null,format:null,timezone:null,status:null,startsAt:null,endsAt:null},sourceVersion:3,dataAsOf:'2026-11-13T12:00:00.000Z',publishedAt:'2026-11-13T12:00:00.000Z',
  standings:[],schedule:[],awards:[{awardName:'Support award',description:'<img src=x> was a great teammate',scope:'event_night',phase:'pilot',scoringNight:'2026-11-13',status:null}]},discordMessage:'Public award: Support award'},element);
 assert.equal(result.awardCount,1);assert.ok(node.children.every(child=>typeof child.textContent==='string'));
 const visible=node.children.map(child=>child.textContent).join(' ');assert.match(visible,/Support award/);assert.match(visible,/<img src=x>/);assert.equal(node.children.some(child=>child.innerHTML),false);
});
