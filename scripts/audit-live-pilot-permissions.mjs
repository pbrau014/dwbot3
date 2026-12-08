import fs from 'node:fs/promises';
import path from 'node:path';
import {createWindowsCredentialStore} from '../src/runtime/windows-credential-store.js';
const guildId='1559037347939749960';const botId='1562281004998201455';
const token=await createWindowsCredentialStore().get('discord-bot-token');
async function get(route){const r=await fetch('https://discord.com/api/v10'+route,{headers:{authorization:'Bot '+token},redirect:'error',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('Discord permission lookup failed: '+r.status);return r.json();}
const [guild,roles,channels,bot]=await Promise.all([get('/guilds/'+guildId),get('/guilds/'+guildId+'/roles'),get('/guilds/'+guildId+'/channels'),get('/guilds/'+guildId+'/members/'+botId)]);
const relevant=channels.filter(c=>['tournament-information','tournament-chat','tournament-help','replay-intake','admin-operations'].includes(c.name));
const participantRoles=roles.filter(r=>/participant/i.test(r.name));
function base(ids){return roles.filter(r=>r.id===guildId||ids.includes(r.id)).reduce((n,r)=>n|BigInt(r.permissions),0n);}
function effective(channel,ids,userId=null){let p=base(ids);if(userId===guild.owner_id||(p&8n)!==0n)return null;const overwrites=channel.permission_overwrites||[];const everyone=overwrites.find(o=>o.id===guildId);if(everyone)p=(p&~BigInt(everyone.deny))|BigInt(everyone.allow);let allow=0n,deny=0n;for(const o of overwrites.filter(o=>o.type===0&&ids.includes(o.id))){allow|=BigInt(o.allow);deny|=BigInt(o.deny);}p=(p&~deny)|allow;const member=overwrites.find(o=>o.type===1&&o.id===userId);if(member)p=(p&~BigInt(member.deny))|BigInt(member.allow);return p;}
function capabilities(p){return {view:p===null||Boolean(p&1024n),send:p===null||Boolean(p&2048n),attach:p===null||Boolean(p&32768n),commands:p===null||Boolean(p&(1n<<31n))};}
const rows=relevant.map(c=>({name:c.name,channelId:c.id,everyone:capabilities(effective(c,[])),participantRoleSets:participantRoles.map(r=>({roleName:r.name,...capabilities(effective(c,[r.id]))})),bot:capabilities(effective(c,bot.roles,botId))}));
const evidence={checkedAt:new Date().toISOString(),guildId,liveApi:true,discordPermissionsSource:'https://docs.discord.com/developers/topics/permissions',participantRoleCount:participantRoles.length,channels:rows,limit:'Computed from live roles and overwrites. This does not impersonate another user or prove an interaction from a non-administrator account.'};
const root=path.resolve('../../../scratch/live-pilot-20261116');await fs.mkdir(root,{recursive:true});await fs.writeFile(path.join(root,'permissions.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
