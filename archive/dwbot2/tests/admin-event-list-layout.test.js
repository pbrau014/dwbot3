import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const css = await fs.readFile(new URL('../src/ui/app.css', import.meta.url), 'utf8');

test('saved event setup reason and action use a spaced responsive layout', () => {
  assert.match(css, /#event-list form\[data-activate-event-configuration\]\s*\{[^}]*display:\s*grid/s);
  assert.match(css, /#event-list form\[data-activate-event-configuration\]\s*>\s*label\s*\{[^}]*gap:\s*8px/s);
  assert.match(css, /@media\s*\(max-width:\s*760px\)\s*\{\s*#event-list form\[data-activate-event-configuration\]\s*>\s*label\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
});

test('evidence-retention confirmation sits above its action buttons without overlap', () => {
  assert.match(css, /#evidence-retention-results\s*\+\s*label\s*\{[^}]*display:\s*flex/s);
  assert.match(css, /#evidence-retention-results\s*\+\s*label\s*\{[^}]*gap:\s*8px/s);
  assert.match(css, /#apply-evidence-retention\s*,\s*#undo-evidence-retention\s*\{[^}]*margin:/s);
});

test('participant roster editor stacks full-width controls and keeps high-contrast colors', () => {
  assert.match(css, /#admin-roster-link-form:not\(\[hidden\]\)\s*\{[^}]*display:\s*grid/s);
  assert.match(css, /#admin-roster-link-form\s*>\s*input,\s*#admin-roster-link-form\s*>\s*select\s*\{[^}]*width:\s*100%/s);
  assert.match(css, /@media\s*\(forced-colors:\s*active\)[\s\S]*?#admin-roster-link-form\s*>\s*input/s);
});
