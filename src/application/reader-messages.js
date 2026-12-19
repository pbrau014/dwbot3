import {createHash} from 'node:crypto';
import {createReaderAppeal} from './participant-tournament-chat.js';

function containsLog(value){
  return /\[SysMessagesFactory\]|\[BattleReplay\]|['"]arenaUniqueID['"]\s*:|['"]type['"]\s*:\s*['"]BattleResults['"]/i.test(value);
}
function clean(value) {
  if(typeof value!=='string'||!value.trim()||containsLog(value)||value.length>1200||/[\x00-\x08\x0b-\x1f]/.test(value)) throw new Error('Invalid message');
  return value.trim();
}

import { participantEvidenceRequests } from './replay-disputes.js';
export function createReaderMessages(opened, discordFor = () => null) {
  const {db,writeQueue}=opened;
  const appeal=createReaderAppeal(opened);
  const latest=db.prepare(`SELECT m.message_id AS id,m.kind,m.content,m.created_at AS createdAt,m.reply,
    p.display_name AS author FROM reader_messages m JOIN participants p USING(participant_id)
    WHERE m.event_id=? AND (m.kind='chat' OR m.participant_id=?) AND message_id < ? ORDER BY message_id DESC LIMIT 51`);
  function snapshotHash(snapshot){
    return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  }
  function currentPublication(eventId,projection){
    const receipt=db.prepare('SELECT snapshot_sha256,snapshot_at FROM reader_result_posts WHERE event_id=?').get(eventId);
    if(!receipt?.snapshot_sha256||!receipt.snapshot_at)return null;
    const snapshot=projection.buildPreview({eventId,requireCoherentRoundRevision:true});
    return snapshotHash(snapshot)===receipt.snapshot_sha256?{last_published_at:receipt.snapshot_at}:null;
  }
  function published(eventId,snapshot,signed=false){
    if(!snapshot.standings?.some(row=>Number.isSafeInteger(row.scoreTotalMicrounits)))return;
    const hash=createHash('sha256').update(JSON.stringify(snapshot.standings.map(row=>[row.rank,row.displayName,row.team,row.scoreTotalMicrounits]))).digest('hex');
    const at=new Date().toISOString();
    const digest=signed?snapshotHash(snapshot):null;
    db.prepare(`INSERT INTO reader_result_posts(event_id,result_hash,posted_at,snapshot_sha256,snapshot_at)
      VALUES(?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET
      posted_at=CASE WHEN result_hash<>excluded.result_hash THEN excluded.posted_at ELSE posted_at END,
      result_hash=excluded.result_hash,snapshot_sha256=excluded.snapshot_sha256,snapshot_at=excluded.snapshot_at
      WHERE result_hash<>excluded.result_hash OR snapshot_sha256 IS NOT excluded.snapshot_sha256`)
      .run(eventId,hash,at,digest,signed?at:null);
  }
  async function participant({eventId,participantId,eventCode},body){
    const keys=Object.keys(body).sort().join(',');
    if(keys==='eventCode'||keys==='before,eventCode'){
      const cursor=body.before ?? [Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER];
      if((keys!=='eventCode' && body.before==null)||!Array.isArray(cursor)||cursor.length!==2||
        !cursor.every(n=>Number.isSafeInteger(n)&&n>=0))throw new Error('Invalid page');
      const messages=latest.all(eventId,participantId,cursor[0]);
      const appeals=db.prepare(`SELECT rowid AS position,appeal_id AS id,status,reference,decision_reason AS decision
        FROM participant_appeal_cases WHERE event_id=? AND participant_id=? AND rowid < ? ORDER BY rowid DESC LIMIT 21`)
        .all(eventId,participantId,cursor[1]);
      const next=[messages.length>50?messages[49].id:0,appeals.length>20?appeals[19].position:0];
      const requests=body.before ? [] : participantEvidenceRequests(opened,eventId,participantId);
      return {...(requests.length?{requests}:{}),...(discordFor(eventId,participantId)?{discordChat:true}:{}),messages:messages.slice(0,50),appeals:appeals.slice(0,20).map(({position,...row})=>row),
        ...(next.some(Boolean)?{before:next}:{})};
    }
    const {kind,retryKey,reference}=body;
    if(Object.keys(body).sort().join(',')!==(kind==='appeal'?'content,eventCode,kind,reference,retryKey':'content,eventCode,kind,retryKey')||
      typeof retryKey!=='string'||!/^[a-zA-Z0-9_-]{16,80}$/.test(retryKey))throw new Error('Invalid request');
    const content=clean(body.content);
    if(kind==='appeal' && (typeof reference!=='string'||containsLog(reference)))throw new Error('Invalid reference');
    if(kind==='appeal')return appeal({eventCode,participantId,reference,message:content,retryKey});
    if(kind==='discord'){
      const service=discordFor(eventId,participantId);
      if(!service||content.length>500)throw new Error('Discord chat unavailable');
      const digest=createHash('sha256').update(JSON.stringify([eventId,participantId,retryKey])).digest('hex');
      const createdAt=Date.now();
      const result=await service.dispatch({operationId:'send-tournament-chat',schemaVersion:1,eventCode,participantId,
        requestId:'act_'+digest.slice(0,32),idempotencyKey:'reader_chat_'+digest,attempt:1,createdAt,expiresAt:createdAt+120000,
        payload:{message:content}});
      if(result.status!=='completed')return {declined:result.result.reasonCode};
      const row=db.prepare('SELECT message_id AS id FROM reader_messages WHERE event_id=? AND participant_id=? AND retry_key=?')
        .get(eventId,participantId,'discord:'+result.result.messageId);
      if(!row)throw new Error('Missing chat receipt');
      return {id:row.id};
    }
    if(!['chat','support'].includes(kind))throw new Error('Invalid channel');
    return writeQueue.run(()=>{
      const args=[eventId,participantId,retryKey];
      const existing=db.prepare('SELECT message_id AS id,kind,content FROM reader_messages WHERE event_id=? AND participant_id=? AND retry_key=?').get(...args);
      if(existing){
        if(existing.kind!==kind||existing.content!==content)throw new Error('Changed retry');
        return {id:existing.id};
      }
      const saved=db.prepare('INSERT INTO reader_messages(event_id,participant_id,retry_key,kind,content,created_at) VALUES(?,?,?,?,?,?)')
        .run(...args,kind,content,new Date().toISOString());
      return {id:saved.lastInsertRowid};
    });
  }
  function inboxPage(before){
    if(before!=null && (!/^[01]-[1-9][0-9]{0,15}$/.test(before)||!Number.isSafeInteger(Number(before.slice(2)))))throw new Error('Invalid inbox page');
    const [priority,id]=before?before.split('-').map(Number):[1,Number.MAX_SAFE_INTEGER];
    const rows=db.prepare(`SELECT m.message_id AS id,e.event_code AS eventCode,p.display_name AS author,
      m.kind,m.content,m.created_at AS createdAt,m.reply FROM reader_messages m
      JOIN events e USING(event_id) JOIN participants p USING(participant_id)
      WHERE ((m.kind='support' AND m.reply IS NULL),m.message_id)<(?,?)
      ORDER BY (m.kind='support' AND m.reply IS NULL) DESC,m.message_id DESC LIMIT 101`).all(priority,id);
    const last=rows[99];
    return {messages:rows.slice(0,100),...(rows.length>100?{before:Number(last.kind==='support'&&!last.reply)+'-'+last.id}:{})};
  }
  function reply(actor,{id,content}){
    if(actor.role!=='administrator'||!Number.isSafeInteger(id))throw new Error('Unauthorized');
    return writeQueue.run(()=>{
      const changed=db.prepare('UPDATE reader_messages SET reply=?,replied_by=?,replied_at=? WHERE message_id=? AND reply IS NULL')
        .run(clean(content),actor.identity,new Date().toISOString(),id);
      if(!changed.changes)throw new Error('Message already answered or missing');
      return {id};
    });
  }
  return {participant,inboxPage,inbox:()=>inboxPage().messages,reply,published,currentPublication};
}
