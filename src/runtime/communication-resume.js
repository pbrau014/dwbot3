import {createHash} from 'node:crypto';

export function communicationResume({opened,settings,publicOrigin,simulationMode}){
  const {db}=opened;
  const pending=()=>db.prepare('SELECT approved_digest FROM communication_resume WHERE singleton=1').get();
  function preview({revision,mode}){
    const targets=db.prepare(`SELECT e.event_code AS eventCode,d.purpose,d.channel_id AS destination,d.source_version AS revision,d.published_version AS published
      FROM discord_publications d JOIN events e USING(event_id) WHERE d.enabled=1 ORDER BY d.publication_id`).all();
    const feeds=db.prepare(`SELECT e.event_code AS eventCode,f.endpoint AS destination,f.source_version AS revision,f.published_version AS published
      FROM participant_feed_targets f JOIN events e USING(event_id) WHERE f.enabled=1 ORDER BY event_id`).all();
    const events=db.prepare(`SELECT event_code AS code,status,updated_at AS updated,
      (SELECT COUNT(*) FROM submissions s WHERE s.event_id=e.event_id) AS submissions,
      (SELECT COUNT(*) FROM score_results r WHERE r.event_id=e.event_id) AS scores,
      (SELECT COUNT(*) FROM human_corrections c JOIN reconciled_records r USING(record_id)
        JOIN submissions s USING(submission_id) WHERE s.event_id=e.event_id) AS corrections
      FROM events e WHERE status<>'archived' OR (? <> 'tunnel' AND (
        EXISTS (SELECT 1 FROM discord_publications d WHERE d.event_id=e.event_id AND d.enabled=1)
        OR EXISTS (SELECT 1 FROM participant_feed_targets f WHERE f.event_id=e.event_id AND f.enabled=1)
      )) ORDER BY event_id`).all(mode);
    const endpoint=mode==='discord'?null:publicOrigin;
    // Count-preserving updates must invalidate an organizer's earlier review.
    // Stream only local identifiers and state into the digest, never into the UI.
    const hash=createHash('sha256').update(JSON.stringify({revision,mode,endpoint,targets,feeds,events}));
    for(const query of [
      'SELECT event_id,submission_id,status FROM submissions ORDER BY submission_id',
      'SELECT event_id,score_result_id,inputs_sha256,score_total_microunits FROM score_results ORDER BY score_result_id',
      'SELECT event_id,message_id,reply IS NOT NULL AS answered FROM reader_messages ORDER BY message_id'
    ]){
      for(const row of db.prepare(query).iterate())hash.update(JSON.stringify(row));
    }
    const digest=hash.digest('hex');
    const safeOrigin=url=>{try{return new URL(url).origin;}catch{return 'Unconfigured';}};
    return {digest,events,origin:endpoint?safeOrigin(endpoint):null,targets:mode==='tunnel'?[]:
      [...targets,...feeds.map(row=>({...row,purpose:'feed',destination:safeOrigin(row.destination)}))]};
  }
  const configured=settings.active;
  let held=false;
  if(!simulationMode){
    if(configured.offline)db.prepare('INSERT OR REPLACE INTO communication_resume(singleton) VALUES(1)').run();
    else if(pending()){
      db.exec('BEGIN IMMEDIATE');
      try{
        held=pending()?.approved_digest!==preview(configured).digest;
        if(!held)db.exec('DELETE FROM communication_resume WHERE singleton=1');
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
    }
  }
  async function describe(){
    const current=await settings.read();
    if(simulationMode||current.mode==='offline'||!pending())return held?{...current,activeMode:'offline',restartRequired:false}:current;
    const review=preview(current);
    return {...current,activeMode:'offline',restartRequired:true,review:{...review,approved:pending().approved_digest===review.digest}};
  }
  async function approve(actor,digest){
    return opened.writeQueue.run(async()=>{
      const current=await settings.read();
      if(simulationMode||actor.role!=='administrator'||current.mode==='offline'||!pending()||preview(current).digest!==digest)
        throw Object.assign(new Error('Review changed'),{status:409});
      db.prepare('UPDATE communication_resume SET approved_digest=?,approved_by=?,approved_at=? WHERE singleton=1')
        .run(digest,actor.identity,new Date().toISOString());
      return describe();
    });
  }
  return {held,describe,approve};
}
