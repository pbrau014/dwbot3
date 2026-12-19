import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { openGameFileLocations } from '../src/participant-viewer/game-files.js';
import { startParticipantViewer } from '../src/participant-viewer/server.js';

test('Reader opens only existing local game folders and provides independent fallbacks',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-game-folders-'));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const env={DWBOT_WOWS_GAME_DIR:root};
  const calls=[];
  const open=()=>openGameFileLocations({env,openFolder:async folder=>calls.push(path.basename(folder))});
  assert.deepEqual(await open(),{replays:false,profile:false});
  await fs.mkdir(path.join(root,'profile'));
  assert.deepEqual(await open(),{replays:false,profile:true});
  await fs.mkdir(path.join(root,'replays'));
  assert.deepEqual(await open(),{replays:true,profile:true});
  await fs.rename(path.join(root,'profile'),path.join(root,'other'));
  await fs.symlink(path.join(root,'other'),path.join(root,'profile'),process.platform==='win32'?'junction':'dir');
  assert.deepEqual(await open(),{replays:true,profile:false});
  assert.deepEqual(calls,['profile','replays','profile','replays']);
});

test('local folder command requires an explicit same-origin launch and never accepts or returns paths',async t=>{
  let calls=0;
  const reader=await startParticipantViewer({gatewayUrl:'https://reader.invalid',eventCode:'SYNTHETIC',
    openGameFolders:async()=>{calls++;return {replays:true,profile:false,path:'never-send'};}});
  t.after(()=>reader.close());
  const launch=new URLSearchParams(new URL(reader.launchUrl).hash.slice(1)).get('launch');
  const post=(body,origin=reader.origin,token=launch)=>fetch(reader.origin+'/api/open-game-file-locations',{
    method:'POST',headers:{origin,'content-type':'application/json','x-dwbot-viewer-launch-token':token},body:JSON.stringify(body)});
  assert.equal((await post({confirmed:true},'https://reader.invalid')).status,421);
  assert.equal((await post({confirmed:true},reader.origin,'invalid')).status,403);
  assert.equal((await post({confirmed:true,path:'private'})).status,400);
  assert.equal((await post({confirmed:false})).status,400);
  assert.equal(calls,0);
  const valid=await post({confirmed:true});
  assert.equal(valid.status,200);
  assert.deepEqual(await valid.json(),{replays:true,profile:false});
  assert.equal(calls,1);
});
