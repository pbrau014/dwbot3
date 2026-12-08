import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { validateImageUpload, storeCanonicalOriginal } from '../src/domain/image-contract.js';
import { syntheticPng } from './helpers/synthetic-images.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-image-'));
  try { await fn(parent); } finally { await fs.rm(parent, { recursive: true, force: true }); }
}

test('accepts a PNG by detected bytes and records its exact hash and dimensions', () => {
  const bytes = syntheticPng();
  const upload = validateImageUpload({ bytes, filename: 'battle.png', declaredMediaType: 'image/png' });
  assert.equal(upload.mediaType, 'image/png');
  assert.equal(upload.width, 1280);
  assert.equal(upload.height, 720);
  assert.equal(upload.byteLength, bytes.length);
  assert.match(upload.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(upload.bytes, bytes);
});

test('rejects a declared image MIME type that disagrees with file bytes', () => {
  assert.throws(() => validateImageUpload({
    bytes: syntheticPng(),
    filename: 'battle.jpg',
    declaredMediaType: 'image/jpeg',
  }), /type|format/i);
});

test('enforces byte and pixel limits before storage', () => {
  assert.throws(() => validateImageUpload({ bytes: syntheticPng(49, 80), filename: 'tiny.png' }), /dimension/i);
  assert.throws(() => validateImageUpload({ bytes: syntheticPng(), filename: 'big.png', maxBytes: 20 }), /size/i);
  assert.throws(() => validateImageUpload({ bytes: syntheticPng(10001, 80), filename: 'wide.png' }), /dimension/i);
});

test('stores original bytes under an opaque local key and registers matching metadata', async () => {
  await withDataDir(async (parent) => {
    const opened = openDatabase({ dataDir: parent });
    try {
      const now = new Date().toISOString();
      opened.db.prepare("INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, deletion_state) VALUES ('p1', 'discord-p1', 'Synthetic Pilot', ?, ?, 'active')").run(now, now);
      opened.db.prepare("INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('r1', 'pending', 'pending', ?, 'draft')").run('a'.repeat(64));
      opened.db.prepare("INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic', 'pilot', 'UTC', 'draft', 'pending', 'r1', ?, ?)").run(now, now);
      opened.db.prepare("INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)").run(now);
      opened.db.prepare("INSERT INTO submissions (submission_id, event_id, participant_id, idempotency_key, status, received_at, event_metadata_json) VALUES ('s1', 'e1', 'p1', 'synthetic-1', 'received', ?, '{}')").run(now);

      const original = validateImageUpload({ bytes: syntheticPng(), filename: 'C:\\\\private\\\\battle.png', declaredMediaType: 'image/png' });
      const stored = await storeCanonicalOriginal({ opened, submissionId: 's1', original });
      const fileBytes = await fs.readFile(path.join(opened.artifactsPath, stored.storageKey));
      const row = opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ?').get(stored.artifactId);
      assert.deepEqual(fileBytes, original.bytes);
      assert.equal(row.sha256, original.sha256);
      assert.equal(row.source_filename, 'battle.png');
      assert.equal(row.artifact_kind, 'original_image');
      assert.equal(row.parent_artifact_id, null);
      assert.equal(row.width, 1280);
      assert.equal(stored.storageKey.includes('battle'), false);
    } finally { opened.close(); }
  });
});

