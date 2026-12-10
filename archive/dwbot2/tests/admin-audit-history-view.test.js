import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderAdminAuditHistory, renderAdminRecentLogs } from '../src/ui/admin-audit-history-view.js';

function createElement(tagName) {
  return {
    tagName, children: [],
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    set textContent(value) { this._textContent = value; },
    get textContent() { return this._textContent; },
  };
}

function allText(node) {
  return [node.textContent || '', ...(node.children || []).map(allText)].join(' ');
}

test('renders audit entries as inert text and omits Discord snowflakes and secret detail values', () => {
  const target = createElement('ul');
  const result = renderAdminAuditHistory(target, {
    items: [{
      auditEventId: 'audit-1', traceId: 'trace-example-1', actorIdentity: 'discord:22345678901234568', actorRole: 'administrator', action: 'publication.configure',
      targetType: 'discord_publication', targetId: '22345678901234568', occurredAt: '2026-11-09T12:00:00.000Z',
      redactedBefore: { channelId: '22345678901234568', enabled: false },
      redactedAfter: { enabled: true, webhookSecret: 'must not appear', localPath: 'C:\\private\\replay.wowsreplay', note: '<script>bad()</script>' },
      secretPayload: 'not part of the audited projection',
    }],
    hasMore: false,
  }, createElement);
  assert.equal(result.displayedCount, 1);
  assert.equal(result.hasMore, false);
  const rendered = allText(target);
  assert.match(rendered, /publication\.configure/);
  assert.match(rendered, /Trace trace-example-1/);
  assert.match(rendered, /enabled/);
  assert.match(rendered, /\[REDACTED\]/);
  assert.doesNotMatch(rendered, /22345678901234568|must not appear|private|replay\.wowsreplay|not part of the audited projection/);
  assert.match(rendered, /\[REDACTED\]/);
  assert.ok(target.children[0].children[2].children.some((child) => child.tagName === 'pre'));
  assert.equal(target.children[0].children[0].innerHTML, undefined);
});

test('caps audit history rendering and returns a cursor only when more items exist', () => {
  const target = createElement('ul');
  const items = Array.from({ length: 60 }, (_, index) => ({
    auditEventId: 'event-' + index, actorIdentity: 'windows:host', actorRole: 'administrator',
    action: 'event.update', targetType: 'event', targetId: 'event-1', occurredAt: '2026-11-09T12:00:00.000Z',
    redactedBefore: null, redactedAfter: null,
  }));
  const result = renderAdminAuditHistory(target, {
    items, hasMore: true, nextCursor: { occurredAt: '2026-11-09T12:00:00.000Z', auditEventId: 'event-10' },
  }, createElement);
  assert.equal(result.displayedCount, 50);
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.nextCursor, { occurredAt: '2026-11-09T12:00:00.000Z', auditEventId: 'event-10' });
  assert.equal(target.children.length, 50);
});

test('owner control page exposes only explicit refresh and paging controls for audit history', async () => {
  const html = await readFile(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="admin-audit-history-form"/);
  assert.match(html, /id="admin-audit-history-refresh"/);
  assert.match(html, /id="admin-audit-history-load-older"/);
  assert.match(app, /admin-audit-history-form'\)\.addEventListener\('submit'/);
  assert.match(app, /admin-audit-history-load-older'\)\.addEventListener\('click'/);
  assert.match(app, /requestJson\('\/api\/admin\/audit-history\?/);
  assert.doesNotMatch(app, /setInterval\([^\n]*loadAdminAuditHistory/);
});

test('recent diagnostics show warning severity and only structured, bounded fields', () => {
  const target = createElement('ul');
  const items = Array.from({ length: 55 }, (_, index) => ({
    timestamp: '2026-11-09T12:00:00.000Z', level: index ? 'info' : 'warn',
    event: index ? 'SESSION_START' : 'BACKUP_COPY_FAILED', traceId: 'trace-1',
    summary: 'secret token and private path must never be shown',
  }));
  const result = renderAdminRecentLogs(target, { items }, createElement);
  assert.deepEqual(result, { displayedCount: 50, truncated: true });
  assert.equal(target.children.length, 50);
  assert.match(allText(target.children[0]), /warning · BACKUP COPY FAILED · Trace trace-1/);
  assert.doesNotMatch(allText(target), /secret token|private path/);
  assert.equal(target.children[0].innerHTML, undefined);
});

test('recent diagnostics clear to an empty state and reject malformed responses', () => {
  const target = createElement('ul');
  target.append(createElement('li'));
  assert.deepEqual(renderAdminRecentLogs(target, { items: [] }, createElement), { displayedCount: 0, truncated: false });
  assert.equal(target.children.length, 0);
  assert.throws(() => renderAdminRecentLogs(target, { items: null }, createElement), /diagnostics response/);
});
