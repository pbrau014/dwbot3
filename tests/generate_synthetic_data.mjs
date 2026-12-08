import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'synthetic_submissions');
const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'synthetic-discord', 'synthetic-result-screen.png');
await fs.rm(root, { recursive: true, force: true });
await fs.mkdir(root, { recursive: true });
const validPng = await fs.readFile(fixture);
const replayMagic = Buffer.from([0x12, 0x32, 0x34, 0x11]);
const cases = [];

async function save(id, kind, input, expected, options = {}) {
  const dataFile = `${id}.bin`;
  await fs.writeFile(path.join(root, dataFile), input ?? Buffer.alloc(0));
  cases.push({ id, kind, dataFile, expected, options });
}

await save('image-valid-png', 'image', validPng, 'accept', { filename: 'screen.png', declaredMediaType: 'image/png' });
await save('image-zero-byte', 'image', Buffer.alloc(0), 'reject', { filename: 'empty.png' });
await save('image-truncated-png', 'image', validPng.subarray(0, 40), 'reject', { filename: 'truncated.png' });
await save('image-encoding-mismatch', 'image', Buffer.from('not an image\u0000\u00ff', 'latin1'), 'reject', { filename: 'encoded.png' });
await save('image-mime-mismatch', 'image', validPng, 'reject', { filename: 'mismatch.png', declaredMediaType: 'image/jpeg' });
await save('image-size-boundary', 'image', validPng, 'reject', { filename: 'large.png', maxBytes: 1 });
await save('image-injection-name', 'image', validPng, 'accept', { filename: '<script>alert(1)</script>.png' });
await save('image-missing-bytes', 'image', null, 'reject', { filename: 'missing.png', omitData: true });

await save('replay-valid', 'replay', Buffer.concat([replayMagic, Buffer.from('synthetic replay payload')]), 'accept', { filename: 'synthetic.wowsreplay' });
await save('replay-zero-byte', 'replay', Buffer.alloc(0), 'reject', { filename: 'empty.wowsreplay' });
await save('replay-truncated', 'replay', replayMagic, 'reject', { filename: 'truncated.wowsreplay' });
await save('replay-wrong-signature', 'replay', Buffer.from('malformed replay'), 'reject', { filename: 'corrupt.wowsreplay' });
await save('replay-wrong-extension', 'replay', Buffer.concat([replayMagic, Buffer.from('payload')]), 'reject', { filename: 'replay.zip' });
await save('replay-path-traversal', 'replay', Buffer.concat([replayMagic, Buffer.from('payload')]), 'reject', { filename: '..\\..\\test.txt' });
await save('replay-missing-fields', 'replay', null, 'reject', { omitData: true });
await save('replay-injection-text', 'replay', Buffer.concat([replayMagic, Buffer.from('<@everyone> @here SQL: \' OR 1=1 --')]), 'accept', { filename: 'injection.wowsreplay' });

await fs.writeFile(path.join(root, 'manifest.json'), `${JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), cases }, null, 2)}\n`, 'utf8');
console.log(`Generated ${cases.length} synthetic submission cases in ${root}`);
