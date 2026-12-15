import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplayIntakeCatchup } from '../src/discord/replay-intake-catchup.js';
const applicationId='12345678901234567', guildId='22345678901234567', channelId='32345678901234567';
const start='42345678901234567', older='42345678901234568', newer='42345678901234569';
const message=id=>({id,guild_id:guildId,channel_id:channelId});
function fixture({history=[],failures=1,error=Error('synthetic transient failure')}={}) {
  let saved={messageId:start}, remaining=failures;
  const timers=[],processed=[],writes=[];
  const opened={repositories:{discordReplayIntakeCursors:{load:()=>saved,save:x=>{writes.push(x.messageId);saved={messageId:x.messageId};return saved;}}},writeQueue:{run:fn=>fn()}};
  const catchup=createReplayIntakeCatchup({applicationId,guildId,opened,
    replayIntakeHandler:{getChannelScope:()=>({guildId,channelId}),handleMessageCreate:async m=>{processed.push(m.id);if(m.id===older&&remaining-->0)throw error;}},
    restClient:{listChannelMessages:async q=>history.filter(m=>BigInt(m.id)>BigInt(q.after))},
    setTimeoutImpl:(fn,delay)=>{const timer={fn,delay,unref(){}};timers.push(timer);return timer;},clearTimeoutImpl:()=>{}});
  return {catchup,timers,processed,writes,saved:()=>saved.messageId};
}
test('history failure preserves its durable cursor and schedules bounded recovery',async()=>{
  const f=fixture({history:[message(older),message(newer)]});
  try{await f.catchup.enqueueCatchup();assert.equal(f.saved(),start);assert.equal(f.catchup.getStatus(),'blocked');assert.equal(f.timers.length,1);assert.equal(f.timers[0].delay,2000);assert.deepEqual(f.processed,[older]);}finally{await f.catchup.close();}
});
test('transient live failure schedules recovery without waiting for reconnect',async()=>{
  const f=fixture({history:[message(older)]});
  try{await f.catchup.enqueueMessage(message(older));assert.equal(f.saved(),start);assert.equal(f.catchup.getStatus(),'blocked');assert.equal(f.timers.length,1);assert.equal(f.timers[0].delay,2000);f.timers[0].fn();await f.catchup.enqueueCatchup();assert.equal(f.saved(),older);assert.equal(f.catchup.getStatus(),'ready');assert.deepEqual(f.processed,[older,older]);}finally{await f.catchup.close();}
});
test('queued history pass checkpoints successful retry before allowing newer live advancement',async()=>{
  const f=fixture({history:[message(older)]});
  try{await Promise.all([f.catchup.enqueueMessage(message(older)),f.catchup.enqueueCatchup()]);assert.deepEqual(f.processed,[older,older]);assert.equal(f.catchup.getStatus(),'ready');assert.equal(f.saved(),older);await f.catchup.enqueueMessage(message(newer));assert.deepEqual(f.writes,[older,newer]);assert.equal(f.saved(),newer);}finally{await f.catchup.close();}
});
test('nonretryable live failure remains blocked and does not schedule a retry',async()=>{
  const f=fixture({error:Object.assign(Error('synthetic denial'),{retryable:false})});
  try{await f.catchup.enqueueMessage(message(older));assert.equal(f.saved(),start);assert.equal(f.catchup.getStatus(),'blocked');assert.equal(f.timers.length,0);await f.catchup.enqueueMessage(message(newer));assert.equal(f.saved(),start);}finally{await f.catchup.close();}
});
test('recovery retries use increasing bounded delays and preserve older cursor until success',async()=>{
  const f=fixture({history:[message(older),message(newer)],failures:2});
  try{await f.catchup.enqueueMessage(message(older));assert.equal(f.timers[0]?.delay,2000);f.timers[0].fn();await f.catchup.enqueueCatchup();assert.equal(f.saved(),start);assert.equal(f.catchup.getStatus(),'blocked');assert.equal(f.timers[1]?.delay,4000);f.timers[1].fn();await f.catchup.enqueueCatchup();assert.equal(f.saved(),newer);assert.deepEqual(f.writes,[older,newer]);assert.equal(f.catchup.getStatus(),'ready');}finally{await f.catchup.close();}
});
