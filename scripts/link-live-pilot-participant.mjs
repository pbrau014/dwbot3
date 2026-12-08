import { currentWindowsIdentity } from './lib/installed-paths.mjs';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createWindowsCredentialStore } from '../src/runtime/windows-credential-store.js';
import { createEventService } from '../src/application/events.js';
const guildId='1559037347939749960';
const username='waves_00111100_00110011';
const token=await createWindowsCredentialStore().get('discord-bot-token');
async function get(route){
  const response=await fetch('https://discord.com/api/v10'+route,{headers:{authorization:'Bot '+token},redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error('Relevant Discord member lookup failed: '+response.status);
  return response.json();
}
const members=await get('/guilds/'+guildId+'/members/search?query='+encodeURIComponent(username)+'&limit=10');
const matches=members.filter(member=>member.user?.username===username);
if(matches.length!==1)throw new Error('The supplied participant account was not uniquely established in the selected guild.');
const member=matches[0];
const permissions=await get('/guilds/'+guildId+'/permissions/member/'+member.user.id);
const guild=await get('/guilds/'+guildId);
const roles=await get('/guilds/'+guildId+'/roles');
const base=roles.filter(role=>role.id===guildId||member.roles.includes(role.id)).reduce((value,role)=>value|BigInt(role.permissions),0n);
if(member.user.id===guild.owner_id||(base&8n)!==0n)throw new Error('The supplied participant account has administrator authority; do not claim a non-administrator check.');
const opened=openDatabase();
try{
  const event=opened.repositories.events.listEvents({limit:100}).events.find(event=>event.eventCode==='LIVE_PILOT_20261116');
  if(!event||event.status!=='draft')throw new Error('Expected draft live verification pilot was not found.');
  const actor={identity:currentWindowsIdentity(),role:'administrator'};
  const service=createEventService({opened,authorizeAdmin:async input=>input?.identity===actor.identity&&input?.role==='administrator',authorizeDiscordIdentity:async()=>false,authorizeRead:async input=>input?.identity===actor.identity});
  const existing=opened.repositories.events.findParticipantByDiscordUserId({discordUserId:member.user.id});
  const roster=opened.repositories.events.getEventDetails({eventId:event.eventId}).participants;
  if(!existing||!roster.some(item=>item.participantId===existing.participantId))await service.createAndEnrollDiscordParticipant({eventId:event.eventId,discordUserId:member.user.id,displayName:username,eventRole:'participant',reason:'User supplied and authorized this non-administrator account for live pilot permission verification.',actor});
  const evidence={checkedAt:new Date().toISOString(),eventCode:event.eventCode,guildId,username,discordUserId:member.user.id,administrator:false,enrolled:true,liveMemberLookup:true,computedPermissionsReturned:Boolean(permissions),interactionStillRequired:true};
  await fs.writeFile('../../../scratch/live-pilot-20261116/participant-link.json',JSON.stringify(evidence,null,2));
  console.log(JSON.stringify(evidence));
}finally{opened.close();}
