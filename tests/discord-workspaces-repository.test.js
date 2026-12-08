import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createDiscordWorkspacesRepository } from '../src/persistence/discord-workspaces-repository.js';

test('workspace repository lists persisted workspace settings without exposing secrets', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-discord-workspaces-'));
  const opened = openDatabase({ dataDir });
  try {
    const repository = createDiscordWorkspacesRepository({ db: opened.db, adminAudit: { insertInTransaction() {} } });
    repository.saveWorkspace({
      workspace: {
        workspaceId: 'dwspace_one', guildId: '123456789012345678', ownerDiscordUserId: '223456789012345678',
        categoryId: '323456789012345678', categoryName: 'Tournament', replayRelayEnabled: false, participantCommandsEnabled: true,
        channels: {
          'tournament-information': { channelId: '423456789012345678', name: 'information', visibility: 'public', created: true },
          'tournament-chat': { channelId: '523456789012345678', name: 'chat', visibility: 'public', created: true },
          'tournament-help': { channelId: '623456789012345678', name: 'help', visibility: 'public', created: true },
          'admin-operations': { channelId: '723456789012345678', name: 'admin-operations', visibility: 'private', created: true },
        },
        administratorRoleIds: ['823456789012345678'], participantRoleIds: ['923456789012345678'],
        setupVersion: 'DWBOT-WORKSPACE-V1', createdBy: 'windows:owner', createdAt: '2026-11-09T12:00:00.000Z',
        updatedBy: 'windows:owner', updatedAt: '2026-11-09T12:00:00.000Z',
      },
      audit: { actor: { identity: 'windows:owner', role: 'administrator' }, action: 'test', targetType: 'test', targetId: 'guild' },
    });

    const workspaces = repository.listWorkspaces();
    assert.equal(workspaces.length, 1);
    assert.equal(workspaces[0].guildId, '123456789012345678');
    assert.equal(workspaces[0].channels['admin-operations'].visibility, 'private');
    assert.equal(workspaces[0].participantCommandsEnabled, true);
    assert.equal(JSON.stringify(workspaces).includes('webhook'), false);
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
