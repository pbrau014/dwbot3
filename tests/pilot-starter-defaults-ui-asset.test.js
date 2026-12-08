import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const appSource = await readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8');
const serverSource = await readFile(new URL('../src/runtime/http-server.js', import.meta.url), 'utf8');

test('serves the first-run defaults module required by the organizer browser', () => {
  assert.match(appSource, /from ['"]\.\.\/domain\/pilot-starter-defaults\.js['"]/);
  assert.match(serverSource, /['"]\/domain\/pilot-starter-defaults\.js['"]\s*,\s*\{\s*file:\s*['"]\.\.\/domain\/pilot-starter-defaults\.js['"]/);
});
