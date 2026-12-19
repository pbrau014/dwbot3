import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAdminPublicationTargets, publicationTargetStatus, renderPublicationRecovery } from '../src/ui/admin-publication-targets-view.js';

function createNode(tag) {
  return { tag, textContent: '', type: '', dataset: {}, children: [], append(...children) { this.children.push(...children); } };
}
function target() {
  return { children: [], replaceChildren(...children) { this.children = children; } };
}

test('only a confirmed receipt check can be sent from the delivery panel and a stale response never resends',async()=>{
  const root=target(),elements=[],calls=[];
  const create=tag=>{const node={...createNode(tag),isConnected:true,value:'',setAttribute(){}};
    elements.push(node);return node;};
  const status={discord:[{enabled:true,purpose:'standings',status:'failed',issue:'discord_permission_denied'}],
    reconciliationHolds:[{purpose:'standings',outboxId:'outbox-id',sourceVersion:4,sha256:'a'.repeat(64),canRequest:true}]};
  renderPublicationRecovery(root,status,async body=>{calls.push(body);throw Error('unavailable');},create);
  assert.match(root.children[0].textContent,/channel access/);
  const [reason,confirm]=elements.filter(el=>el.tag==='input'),button=elements.find(el=>el.tag==='button');
  assert.equal(button.disabled,true);
  reason.value='  Check the saved receipt. ';reason.oninput();
  await button.onclick();assert.equal(calls.length,0);
  confirm.checked=true;confirm.onchange();
  await button.onclick();await button.onclick();
  assert.deepEqual(calls,[{outboxId:'outbox-id',expectedSha256:'a'.repeat(64),reason:'Check the saved receipt.',confirmation:true}]);
  assert.match(elements.at(-1).textContent,/Refresh delivery history/);
  renderPublicationRecovery(root,{discord:[],reconciliationHolds:[]},()=>{},create);
  assert.equal(root.hidden,true);assert.deepEqual(root.children,[]);
});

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

