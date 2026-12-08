import {createWindowsCredentialStore} from '../src/runtime/windows-credential-store.js';
const token=await createWindowsCredentialStore().get('discord-bot-token');
const guild='1559037347939749960';
for(const route of ['/users/@me',`/guilds/${guild}`,`/guilds/${guild}/channels`,`/applications/1562281004998201455/guilds/${guild}/commands`]) {
 const response=await fetch('https://discord.com/api/v10'+route,{headers:{Authorization:'Bot '+token},signal:AbortSignal.timeout(10000)});
 const body=await response.json();
 console.log(JSON.stringify({route,status:response.status,...(Array.isArray(body)?{items:body.map(x=>({id:x.id,name:x.name,type:x.type}))}:{id:body.id,name:body.name,username:body.username})}));
}
