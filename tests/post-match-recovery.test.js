import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdir,mkdtemp,readFile,rename,rm,writeFile,appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWriteQueue } from '../src/persistence/write-queue.js';
import { createPostMatchWatcher } from '../src/replay/post-match-watcher.js';

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'dwbot-post-match-'));
  const db=new DatabaseSync(':memory:');
  const diagnostics=[];
  const opened={db,writeQueue:createWriteQueue(),dataDir:dir,artifactsPath:join(dir,'artifacts')};
  let watcher;
  t.after(async()=>{await watcher?.close();db.close();await rm(dir,{recursive:true,force:true});});
  for(const name of ['0095_post_match_replays','0096_post_match_audit']) {
    db.exec(await readFile(new URL('../src/persistence/migrations/'+name+'.sql',import.meta.url),'utf8'));
  }
  const profile=join(dir,'profile');
  const replay=join(dir,'replays','one.wowsreplay');
  const log=join(profile,'python.log');
  await mkdir(profile);
  await mkdir(join(dir,'replays'));
  const metadata={dateTime:'01.01.2026 12:00:00',mapName:'Polar',clientVersionFromExe:'1',playerVehicle:'ship'};
  const contents=Buffer.from(JSON.stringify(metadata));
  const header=Buffer.from('123234110100000000000000','hex');
  header.writeUInt32LE(contents.length,8);
  await writeFile(log,'2026-01-01 12:00:00.000: [BattleReplay] current battle arena info: '+JSON.stringify(metadata)+'\n'+
    '2026-01-01 12:01:00.000: [Avatar] onBattleEnd(): battleStarted 1\n');
  await writeFile(replay,Buffer.concat([header,contents]));
  const harness={attempts:0,complete:false,conflict:false};
  const toolkit={
    async parse(){
      harness.attempts++;
      return {arena_id:'42',complete:harness.complete,players:harness.complete?[{team_id:1},{team_id:2}]:[]};
    },
    async merge(primary,secondary){return harness.conflict?null:secondary;}
  };
  const boot=async()=>{
    await watcher?.close();
    watcher=createPostMatchWatcher({opened,gameDirectory:dir,toolkit,
      parser:{async parse(){throw new Error('No confirmed final result');}},report:value=>diagnostics.push(JSON.parse(value).event)});
  };
  await boot();
  return Object.assign(harness,{db,profile,log,replay,boot,diagnostics,
    list:()=>watcher.list(),
    poll:async()=>{await watcher.pollOnce();assert.ok(!diagnostics.includes('post_match_watch_failed'));},
    due:()=>db.exec("UPDATE post_match_replays SET retry_at='2025-01-01T00:00:00.000Z'")});
}

test('an ended match waits for stable replay bytes and a receipt alone cannot finalize results',async t=>{
  const f=await fixture(t);
  await f.poll();
  assert.equal(f.list()[0].status,'MATCH_ENDED');
  assert.equal(f.attempts,0);
  await appendFile(f.replay,'partial');
  await f.poll();
  assert.equal(f.attempts,0);
  await f.poll();
  assert.equal(f.attempts,1);
  await rename(f.log,join(f.profile,'python_1.log'));
  await writeFile(f.log,'2026-01-01 12:01:01.000: [Account] Battle results received. Arena ID: 42;\n');
  await f.poll();
  assert.equal(f.list()[0].logResultsReceived,true);
  assert.equal(f.list()[0].status,'MATCH_ENDED');
  assert.equal(f.list()[0].finalResults,null);
  f.complete=true;
  await appendFile(f.replay,'finished');
  await f.poll();
  assert.equal(f.attempts,1);
  await f.poll();
  assert.equal(f.list()[0].status,'FINAL_RESULTS_AVAILABLE');
  assert.equal(f.list()[0].archives.length,1);
  await f.boot();
  await f.poll();await f.poll();
  assert.equal(f.attempts,2);
  assert.equal(f.list().length,1);
});

test('pending reads are bounded across restarts and a late receipt permits a new bounded check',async t=>{
  const f=await fixture(t);
  await f.poll();
  for(let i=0;i<8;i++){f.due();await f.poll();}
  assert.equal(f.attempts,8);
  assert.match(f.list()[0].notes.join(' '),/still unavailable/);
  await f.boot();
  await f.poll();await f.poll();
  assert.equal(f.attempts,8);
  await appendFile(f.log,'2026-01-01 12:01:02.000: [Account] Battle results received. Arena ID: 42;\n');
  for(let i=0;i<6;i++){f.due();await f.poll();}
  assert.equal(f.attempts,12);
  f.complete=true;
  await appendFile(f.replay,'late result');
  await f.poll();await f.poll();
  assert.equal(f.list()[0].status,'FINAL_RESULTS_AVAILABLE');
  assert.deepEqual(f.list()[0].notes,[]);
  assert.equal(f.attempts,13);
});

test('a conflicting perspective cannot mark an incomplete match done or suppress a later successful merge',async t=>{
  const f=await fixture(t);
  await f.poll();await f.poll();
  f.complete=true;
  f.conflict=true;
  f.due();await f.poll();
  assert.ok(f.diagnostics.includes('post_match_perspective_conflict'));
  assert.equal(f.db.prepare('SELECT replay_done FROM post_match_replays').get().replay_done,0);
  assert.equal(f.list()[0].finalResults,null);
  f.conflict=false;
  f.due();await f.poll();
  assert.equal(f.list()[0].finalResults.complete,true);
});
