import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createDiscordRestClient } from './discord-rest-client.js';
import { resolveReplayPythonExecutable } from '../replay/runtime-path.js';

export async function renderScoreboard(input,pythonExecutable) {
  const script = fileURLToPath(new URL('../replay/python/discord_scoreboard_embed.py', import.meta.url));
  return new Promise((resolve,reject) => {
    const child = execFile(pythonExecutable ?? resolveReplayPythonExecutable(),['-I','-B',script],
      { windowsHide:true,timeout:5000,encoding:'utf8' },(error,out)=>{
        if(error) reject(error); else { try {resolve(JSON.parse(out));} catch(err){reject(err);} }
      });
    child.stdin.on('error',()=>{});
    child.stdin.end(input);
  });
}

export function createPostMatchPublication({ opened, channelId, baseUrl, credentialStore, fetchImpl, pythonExecutable }) {
  if (!/^\d{17,24}$/.test(channelId)) throw new Error('Invalid tournament report channel ID.');
  return async () => {
    const rows = opened.db.prepare(`SELECT a.*, p.message_id, p.fingerprint,
      (SELECT group_concat(diagnostic) FROM post_match_replays m WHERE m.arena_id=a.arena_id) AS notes
      FROM post_match_arena_results a LEFT JOIN post_match_report_publications p ON p.arena_id=a.arena_id AND p.channel_id=?
      WHERE a.final_json IS NOT NULL OR a.partial_json IS NOT NULL OR a.toolkit_json IS NOT NULL ORDER BY a.observed_at DESC`).iterate(channelId);
    let pending;
    for (const row of rows) {
      const record = JSON.parse(row.final_json ?? row.toolkit_json ?? '{}');
      record.arena_id = row.arena_id;
      record.notes = row.notes ? [row.notes] : [];
      if (!record.complete && row.partial_json) record.notes.push('Personal log results available for review.');
      const url = baseUrl ? new URL('?arena='+row.arena_id,baseUrl).href : null;
      const input = JSON.stringify({ record, url });
      const hash = createHash('sha256').update(input).digest('hex');
      if (hash !== row.fingerprint) { pending = {row,input,hash}; break; }
    }
    if (!pending) return;
    const token = await credentialStore?.get('discord-bot-token');
    if (!token) return;
    const {row,input,hash} = pending;
    const scoreboard = await renderScoreboard(input,pythonExecutable);
    const client = createDiscordRestClient({ botToken:token,fetchImpl });
    try {
      const sent = await client.publishMessage({channelId,messageId:row.message_id,content:'Tournament match '+row.arena_id,
        idempotencyKey:'scoreboard/'+channelId+'/'+row.arena_id,scoreboard});
      await opened.writeQueue.run(()=>opened.db.prepare('INSERT OR REPLACE INTO post_match_report_publications VALUES(?,?,?,?)')
        .run(row.arena_id,channelId,sent.messageId,hash));
    } finally { client.clear(); }
  };
}
