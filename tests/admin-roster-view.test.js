import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAdminRoster } from '../src/ui/admin-roster-view.js';

function fakeElement(tagName = 'node') {
  return {
    tagName,
    children: [],
    dataset: {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    set textContent(value) { this._textContent = value; },
    get textContent() { return this._textContent; },
  };
}

test('renders authorized roster display values as text and omits Discord identifiers', () => {
  const target = fakeElement('ul');
  target.ownerDocument = { createElement: (tag) => fakeElement(tag) };
  const result = renderAdminRoster(target, { participants: [{
    participantId: 'participant-1', displayName: '<img src=x onerror=alert(1)>',
    discordUserId: 'private-discord-id', eventRole: 'captain', rosterAssignment: 'Blue', teamAssignment: 'North',
  }] });
  assert.deepEqual(result, { displayedCount: 1, totalCount: 1 });
  assert.equal(target.children.length, 1);
  const shownText = target.children[0].children.map((child) => child.textContent).join(' ');
  assert.match(shownText, /<img src=x onerror=alert\(1\)>/);
  assert.match(shownText, /captain · roster Blue · team North/);
  assert.doesNotMatch(shownText, /private-discord-id|participant-1/);
  assert.ok(target.children[0].children.every((child) => ['strong', 'small'].includes(child.tagName)));
  assert.deepEqual(renderAdminRoster(target, { participants: [] }), { displayedCount: 0, totalCount: 0 });
  assert.equal(target.children.length, 1);
  assert.match(target.children[0].textContent, /No participants enrolled.*Add participant/);
});

test('caps roster display at 100 entries and reports how many were omitted', () => {
  const target = fakeElement('ul');
  target.ownerDocument = { createElement: (tag) => fakeElement(tag) };
  const participants = Array.from({ length: 101 }, (_, index) => ({ displayName: `Pilot ${index + 1}` }));
  const result = renderAdminRoster(target, { participants });
  assert.deepEqual(result, { displayedCount: 100, totalCount: 101 });
  assert.equal(target.children.length, 101);
  assert.match(target.children.at(-1).textContent, /1 more roster entries are omitted/);
});

test('active and closed events offer one Reader invite to eligible participants only',()=>{
  for(const status of ['active','closed','archived']){
    const target=fakeElement('ul');
    target.ownerDocument={createElement:tag=>fakeElement(tag)};
    const participant={participantId:'participant-1',displayName:'Pilot One',eventRole:'participant'};
    renderAdminRoster(target,{event:{status},participants:[participant,{...participant,participantId:'p2',withdrawnFromRound:1}]},
      {eventId:'event-1',viewerInvitesEnabled:true});
    const invites=target.children.flatMap(row=>row.children).filter(node=>node.dataset.viewerInviteParticipant);
    assert.deepEqual(invites.map(node=>node.dataset.viewerInviteParticipant),status==='archived'?[]:['participant-1']);
  }
});

test('roster hides invite actions without a gateway capability', () => {
  const target = fakeElement('ul');
  target.ownerDocument = { createElement: (tag) => fakeElement(tag) };
  renderAdminRoster(target, { participants: [{
    participantId: 'participant-1', displayName: 'Pilot One', eventRole: 'participant',
  }] }, { eventId: 'event-1' });
  const actions = target.children[0].children.filter((child) => child.tagName === 'button');
  assert.equal(actions.length, 0);
});

test('stacks account-verification fields to prevent label and input overlap', () => {
  const target = fakeElement('ul');
  target.ownerDocument = { createElement: (tag) => fakeElement(tag) };
  renderAdminRoster(target, { participants: [{
    participantId: 'participant-1', displayName: 'Pilot One', eventRole: 'participant',
  }] }, { eventId: 'event-1' });
  const form = target.children[0].children.find((child) => child.tagName === 'form');
  assert.equal(form.className, 'form-stack roster-account-verification');
  const labels = form.children.filter((child) => child.tagName === 'label');
  assert.equal(labels.length, 4);
  assert.ok(labels.every((label) => label.children.length === 2 && label.children[0].tagName === 'span' && label.children[1].tagName === 'input'));
});
