import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('SignPath candidate workflow pins every third-party action to a reviewed commit', async (t) => {
  let workflow;
  try {
    workflow = await readFile(new URL('../.github/workflows/release-signpath.yml', import.meta.url), 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    t.skip('SignPath release workflow is not included in DWBot3; signing is outside this offline regression scope.');
    return;
  }
  const actionReferences = [...workflow.matchAll(/^\s+uses:\s+([^\s]+)(?:\s+#.*)?\s*$/gm)].map((match) => match[1]);
  assert.equal(actionReferences.length, 4);
  for (const reference of actionReferences) {
    assert.match(reference, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[a-f0-9]{40}$/);
  }
  assert.match(workflow, /persist-credentials:\s*false/);
  assert.match(workflow, /Upload unsigned candidate for SignPath setup\/review/);
  assert.match(workflow, /No signing request is submitted by this preparatory workflow/);
});
