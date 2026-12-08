import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/persistence/database.js';
import {createWindowsCredentialStore} from '../src/runtime/windows-credential-store.js';
import {createParticipantSnapshotSigningService} from '../src/application/participant-snapshot-signing.js';
const opened=openDatabase({dataDir:'../../../synthetic-participant-attachment-profile'});
try {
 const row=opened.db.prepare('SELECT * FROM discord_publications WHERE publication_id=?').get('SYNTH_PILOT_DISCORD_HUB');
 assert.equal(row.published_version,57);
 const store=createWindowsCredentialStore();
 const token=await store.get('discord-bot-token');
 const response=await fetch(`https://discord.com/api/v10/channels/${row.channel_id}/messages/${row.message_id}`,{headers:{authorization:'Bot '+token},signal:AbortSignal.timeout(15000)});
 assert.equal(response.status,200);
 const message=await response.json();
 assert.ok(message.content.includes('1,078.77')&&message.content.includes('921.23')&&message.content.includes('Projection 57.'));
 const preview=JSON.parse(await fs.readFile('../../../scratch/score-publication-preview.json','utf8'));
 const signer=createParticipantSnapshotSigningService({store});
 const signed=await signer.sign(preview.snapshot);
 await fs.writeFile('../../../scratch/score-update-57.json',JSON.stringify(signed));
 await fs.writeFile('../../../scratch/score-update-public-key.json',JSON.stringify(await signer.getPublicKey()));
 const evidence={checkedAt:new Date().toISOString(),synthetic:true,discordMessageId:message.id,channelId:row.channel_id,projection:57,discordContent:message.content,signedExport:true,readerImport:false};
 await fs.writeFile('docs/evidence/runs/isolated-discord-readback-57.json',JSON.stringify(evidence,null,2));
 console.log(JSON.stringify(evidence));
}finally{opened.close();}
