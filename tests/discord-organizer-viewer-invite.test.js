import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiscordViewerInviteAdapter } from '../src/runtime/publication-credential-runtime.js';

test('Discord viewer invite only issues for a roster member in the workspace that publishes the event', async () => {
  let issued = 0;
  const fixture = {guildId:'guild',
    events:{findActiveEventByCode:({eventCode})=>eventCode==='EVENT'?{eventId:'event'}:null,
      getEventDetails:()=>({participants:[{participantId:'member',eventRole:'participant'}]})},
    workspaces:{getForGuild:({guildId})=>({participantCommandsEnabled:true,
      channels:{hub:{visibility:'public',channelId:guildId+'-hub'}}})},
    publicHubChannels:()=>[{channel_id:'guild-hub'}],
    issueInvite:async request=>{issued++;assert.equal(request.participantId,'member');return {code:'test-only'}},
  };
  const client=createDiscordViewerInviteAdapter(fixture);
  await assert.rejects(client.createViewerCode({eventCode:'EVENT',participantId:'stranger'}),/workspace/);
  await assert.rejects(client.createViewerCode({eventCode:'PAST',participantId:'member'}),/workspace/);
  await assert.rejects(createDiscordViewerInviteAdapter({...fixture,guildId:'other'}).createViewerCode({eventCode:'EVENT',participantId:'member'}),/workspace/);
  assert.deepEqual(await client.createViewerCode({eventCode:'EVENT',participantId:'member'}),{code:'test-only'});
  assert.equal(issued,1);
});
