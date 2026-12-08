import { createHash } from 'node:crypto';
import { createTraceId, getCurrentTraceId, runWithTraceId } from '../context/trace-context.js';
import { tournamentDate } from '../context/tournament-clock.js';
import { fourNightScoringRosterPredicate } from '../persistence/scoring-roster.js';
import { archiveChampionship } from '../persistence/championship-archive.js';
import { standingRanks } from './public-tournament-projection.js';

const failure = (status, code) => Object.assign(new Error(code), {status,code});
const stamp = time => new Date(time).toISOString();
const minute = 60_000;
const outstandingSql = `SELECT g.game_id AS gameId,g.round_number AS round,g.game_number AS game,g.ends_at AS deadline,
  p.participant_id AS participantId,p.display_name AS name,p.discord_user_id AS discordId
  FROM event_games g JOIN events e USING(event_id) JOIN event_participants ep USING(event_id) JOIN participants p USING(participant_id)
  WHERE g.event_id=? AND e.status='active' AND g.status='open' AND ep.event_role IN ('captain','participant') AND p.deletion_state='active'
  AND ep.first_eligible_round<=g.round_number AND (ep.withdrawn_from_round IS NULL OR ep.withdrawn_from_round>g.round_number)
  AND ${fourNightScoringRosterPredicate('ep','p')}
  AND NOT EXISTS (SELECT 1 FROM submission_game_assignments a JOIN submissions s USING(submission_id)
    WHERE a.game_id=g.game_id AND s.participant_id=p.participant_id AND s.status NOT IN ('cancelled','failed'))
  ORDER BY g.ends_at,g.game_number,p.display_name,p.participant_id`;

function transact(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try { const value = work(); db.exec('COMMIT'); return value; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

function queueNotice(db, eventId, gameId, participantId, deadline, now) {
  const key = createHash('sha256').update(JSON.stringify([eventId,gameId,participantId,deadline])).digest('hex');
  return db.prepare(`INSERT INTO tournament_notices(notice_key,event_id,game_id,participant_id,deadline,due_at,state,trace_id)
    VALUES(?,?,?,?,?,?,'pending',?) ON CONFLICT(notice_key) DO UPDATE SET state='pending',due_at=excluded.due_at,
    attempts=0,trace_id=excluded.trace_id WHERE tournament_notices.state='expired' AND excluded.participant_id IS NULL`)
    .run(key,eventId,gameId,participantId,deadline,now,getCurrentTraceId() || createTraceId()).changes;
}

function recaps(rows, rounds) {
  const totals = new Map();
  const scores = new Map();
  for (const item of [...rows.battleScores,...rows.roundScores]) {
    if (!item.roundNumber) continue;
    const group = scores.get(item.roundNumber) || new Map();
    group.set(item.participantKey,(group.get(item.participantKey) || 0) + item.scoreMicrounits);
    scores.set(item.roundNumber,group);
  }
  let previous = new Map();
  return rounds.map(round => {
    const group = scores.get(round) || new Map();
    for (const [id,points] of group) totals.set(id,(totals.get(id) || 0) + points);
    const standings = rows.standings.filter(row=>!row.disqualified && totals.has(row.participantKey))
      .map(row=>({...row,scoreTotalMicrounits:totals.get(row.participantKey)}))
      .sort((a,b)=>b.scoreTotalMicrounits-a.scoreTotalMicrounits || (rows.fourNight ?
        a.registrationTime.localeCompare(b.registrationTime) || a.registrationSequence-b.registrationSequence : 0) ||
        a.displayName.localeCompare(b.displayName) || a.participantKey.localeCompare(b.participantKey));
    const ranks = standingRanks({standings,fourNight:rows.fourNight});
    const placements = standings.map((row,i)=>({name:row.displayName,rank:ranks[i],
      scoreMicrounits:group.get(row.participantKey) ?? null, totalMicrounits:row.scoreTotalMicrounits,
      movement:previous.has(row.participantKey) ? previous.get(row.participantKey)-ranks[i] : null}));
    previous = new Map(standings.map((row,i)=>[row.participantKey,ranks[i]]));
    return {round,placements};
  });
}

export function createTournamentCompletion(opened) {
  const {db} = opened;
  const missing = id => db.prepare(outstandingSql).all(id);
  const target = id => db.prepare("SELECT channel_id FROM discord_publications WHERE event_id=? AND purpose='announcement' AND visibility='public' AND enabled=1 ORDER BY publication_id LIMIT 1").get(id)?.channel_id;
  function formatArchive(archive, format) {
    const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    const csv=value=>'"'+String(value??'').replaceAll('"','""')+'"';
    const standings=archive.standings;
    if(format==='json') return JSON.stringify(archive,null,2);
    if(format==='csv') return '\uFEFF'+[['Rank','Participant','Score','Battles','Disqualified'],...standings.map(row=>[row.rank,row.name,row.scoreMicrounits,row.battles,row.disqualified])].map(row=>row.map(csv).join(',')).join('\r\n');
    if(format==='markdown') return '# '+archive.event.name+' standings\n\n| Place | Participant | Score | Battles |\n| ---: | --- | ---: | ---: |\n'+standings.map(row=>'| '+row.rank+' | '+String(row.name).replaceAll('|','\\|')+' | '+row.scoreMicrounits+' | '+row.battles+' |').join('\n')+'\n';
    if(format==='html') return '<!doctype html><html lang="en"><meta charset="utf-8"><title>'+escapeHtml(archive.event.name)+'</title><h1>'+escapeHtml(archive.event.name)+'</h1><p>Final standings · '+escapeHtml(archive.archivedAt)+'</p><table><thead><tr><th>Place</th><th>Participant</th><th>Score</th><th>Battles</th></tr></thead><tbody>'+standings.map(row=>'<tr><td>'+row.rank+'</td><td>'+escapeHtml(row.name)+'</td><td>'+escapeHtml(row.scoreMicrounits)+'</td><td>'+row.battles+'</td></tr>').join('')+'</tbody></table></html>';
    throw failure(400,'unsupported_archive_format');
  }
  function read(id, exportArchive = false, format = 'json') {
    return transact(db,()=>{
      const event = db.prepare('SELECT event_code AS code,name,status,archived_at AS archivedAt FROM events WHERE event_id=?').get(id);
      if (!event) throw failure(404,'event_not_found');
      if (exportArchive && event.status !== 'archived') throw failure(409,'archive_not_final');
      if (event.status==='archived' && !db.prepare('SELECT 1 FROM championship_archives WHERE event_id=?').get(id))
        archiveChampionship(db,id,event.archivedAt || tournamentDate().toISOString());
      const rounds = db.prepare(`SELECT round_number AS round FROM event_games WHERE event_id=? GROUP BY round_number
        HAVING count(*) FILTER (WHERE status NOT IN ('closed','void'))=0 AND count(*) FILTER (WHERE status='closed')>0 ORDER BY round_number`).all(id).map(row=>row.round);
      const rows = (rounds.length || exportArchive) && opened.repositories.publicTournamentProjection.getPublicProjectionRows({eventId:id});
      const summaries = rows ? recaps(rows,rounds) : [];
      if (exportArchive) {
        const archive = db.prepare('SELECT archived_at,results_json FROM championship_archives WHERE event_id=?').get(id);
        const ranks = standingRanks(rows);
        const result={event,archivedAt:archive.archived_at,games:JSON.parse(archive.results_json).games,
          standings:rows.standings.map((row,i)=>({rank:ranks[i],name:row.displayName,scoreMicrounits:row.scoreTotalMicrounits,battles:row.battleCount,disqualified:row.disqualified})),rounds:summaries};
        return {eventCode:event.code,format,content:formatArchive(result,format)};
      }
      return {event,leadMinutes:db.prepare('SELECT lead_minutes FROM tournament_reminder_settings WHERE event_id=?').get(id)?.lead_minutes || 0,
        announcementChannelConfigured:Boolean(target(id)), outstanding:missing(id).map(({discordId,...row})=>({...row,canNotify:/^\d{17,24}$/.test(discordId)})),
        notices:db.prepare('SELECT state,count(*) AS count FROM tournament_notices WHERE event_id=? GROUP BY state').all(id),rounds:summaries};
    });
  }
  function change(id,input,actor) {
    if (actor?.role!=='administrator') throw failure(403,'not_authorized');
    return transact(db,()=>{
      const event = db.prepare('SELECT status FROM events WHERE event_id=?').get(id);
      if (!event) throw failure(404,'event_not_found');
      if (event.status==='archived') throw failure(409,'event_archived');
      const time = tournamentDate().toISOString();
      if (input?.action==='schedule' && Number.isInteger(input.leadMinutes) && input.leadMinutes>=0 && input.leadMinutes<=10080) {
        if (input.leadMinutes && !target(id)) throw failure(409,'configure_announcement_channel');
        const prior=db.prepare('SELECT lead_minutes FROM tournament_reminder_settings WHERE event_id=?').get(id)?.lead_minutes || 0;
        if (prior===input.leadMinutes) return {queued:false};
        db.prepare('INSERT INTO tournament_reminder_settings VALUES(?,?) ON CONFLICT(event_id) DO UPDATE SET lead_minutes=excluded.lead_minutes').run(id,input.leadMinutes);
      } else if (input?.action==='notify') {
        const row = missing(id).find(item=>item.gameId===input.gameId && item.participantId===input.participantId);
        if (!row || !/^\d{17,24}$/.test(row.discordId)) throw failure(409,'no_outstanding_discord_participant');
        if (!queueNotice(db,id,row.gameId,row.participantId,row.deadline,time)) return {queued:false};
      } else throw failure(400,'invalid_completion_action');
      opened.repositories.adminAudit.insertInTransaction({actor,action:'tournament.'+input.action,targetType:'event',targetId:id,occurredAt:time,
        before:{},after:input.action==='schedule'?{leadMinutes:input.leadMinutes}:{gameId:input.gameId,participantId:input.participantId}});
      return {queued:input.action==='notify'};
    });
  }
  async function publishOne(client, now=tournamentDate()) {
    const at = stamp(now), ms = Date.parse(at);
    const job = await opened.writeQueue.run(()=>transact(db,()=>{
      for (const game of db.prepare(`SELECT g.* FROM tournament_reminder_settings s JOIN event_games g USING(event_id) JOIN events e USING(event_id)
        WHERE s.lead_minutes>0 AND e.status IN ('scheduled','active') AND g.status IN ('planned','open') AND g.ends_at>? AND
        EXISTS (SELECT 1 FROM discord_publications p WHERE p.event_id=e.event_id AND p.purpose='announcement' AND p.visibility='public' AND p.enabled=1) AND
        julianday(g.ends_at)<=julianday(?)+s.lead_minutes/1440.0`).all(at,at))
        queueNotice(db,game.event_id,game.game_id,null,game.ends_at,at);
      const next = db.prepare(`SELECT n.*,g.round_number,g.game_number,g.ends_at,g.status AS game_status,e.status AS event_status,e.event_code
        FROM tournament_notices n JOIN event_games g USING(game_id) JOIN events e ON e.event_id=n.event_id
        WHERE n.state IN ('pending','sending') AND n.due_at<=? ORDER BY n.due_at,n.notice_key LIMIT 1`).get(at);
      if (!next) return null;
      const recipient = next.participant_id && missing(next.event_id).find(r=>r.gameId===next.game_id && r.participantId===next.participant_id);
      const channelId = !next.participant_id && target(next.event_id);
      const lead = db.prepare('SELECT lead_minutes FROM tournament_reminder_settings WHERE event_id=?').get(next.event_id)?.lead_minutes;
      if (!next.participant_id && lead && Date.parse(next.deadline)-lead*minute>ms) {
        db.prepare("UPDATE tournament_notices SET state='pending',due_at=? WHERE notice_key=?").run(stamp(Date.parse(next.deadline)-lead*minute),next.notice_key);
        return {deferred:true};
      }
      if (next.deadline!==next.ends_at || (next.participant_id ? !recipient || !/^\d{17,24}$/.test(recipient.discordId) :
        !channelId || !lead || next.deadline<=at || !['active','scheduled'].includes(next.event_status) || !['open','planned'].includes(next.game_status))) {
        db.prepare("UPDATE tournament_notices SET state='expired' WHERE notice_key=?").run(next.notice_key);
        return {expired:true};
      }
      const last = db.prepare(`SELECT max(due_at) AS at FROM tournament_notices WHERE event_id=? AND participant_id IS ? AND state='sent'`).get(next.event_id,next.participant_id).at;
      if (last && Date.parse(last)+15*minute>ms) {
        db.prepare("UPDATE tournament_notices SET state='pending',due_at=? WHERE notice_key=?").run(stamp(Date.parse(last)+15*minute),next.notice_key);
        return {deferred:true};
      }
      db.prepare("UPDATE tournament_notices SET state='sending',attempts=attempts+1,due_at=? WHERE notice_key=?").run(stamp(ms+2*minute),next.notice_key);
      return {...next,discordId:recipient?.discordId,channelId};
    }));
    if (!job || job.expired || job.deferred) return Boolean(job);
    let state='sent', retryAt=at;
    try {
      await runWithTraceId(job.trace_id,async()=>{
        const channelId = job.channelId || await client.openDirectChannel(job.discordId);
        const content = job.participant_id ? 'Your submission is outstanding for' : 'Upcoming game deadline for';
        await client.publishMessage({channelId,content:`${content} ${job.event_code}, round ${job.round_number}, game ${job.game_number}. Scheduled end <t:${Math.floor(Date.parse(job.deadline)/1000)}:F>.`,idempotencyKey:job.notice_key});
      });
    } catch(error) {
      state=error.retryable===false || job.attempts>=7 ? 'failed' : 'pending';
      retryAt=stamp(ms+minute*2**job.attempts);
    }
    await opened.writeQueue.run(()=>db.prepare("UPDATE tournament_notices SET state=?,due_at=? WHERE notice_key=? AND state='sending' AND attempts=?")
      .run(state,retryAt,job.notice_key,job.attempts+1));
    return true;
  }
  return {read,change,publishOne};
}
