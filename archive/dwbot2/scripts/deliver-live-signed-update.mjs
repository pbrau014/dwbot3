import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createWindowsCredentialStore} from '../src/runtime/windows-credential-store.js';
const root='../../../scratch/live-pilot-20261116';
try {await fs.stat(root+'/signed-delivery.json');throw Error('Delivery already recorded; inspect before sending again.');}catch(e){if(e.code!=='ENOENT')throw e;}
const channelId='1571772428395483187';
const bytes=await fs.readFile(root+'/live-signed-update.json');
const text=await fs.readFile(root+'/live-signed-update.txt','utf8');
if(text.length>1800)throw Error('Signed text does not fit the selected Discord delivery limit.');
let token=await createWindowsCredentialStore().get('discord-bot-token');
async function request(route,options={}){const r=await fetch('https://discord.com/api/v10'+route,{...options,headers:{authorization:'Bot '+token,...options.headers},redirect:'error',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('Signed delivery HTTP '+r.status);return r.json();}
try {
 const channel=await request('/channels/'+channelId);
 if(channel.guild_id!=='1559037347939749960'||channel.name!=='tournament-information')throw Error('Unexpected live destination.');
 const form=new FormData();
 form.set('payload_json',JSON.stringify({content:'LIVE VERIFICATION ONLY — no prizes or battle results. Signed participant update: download the JSON attachment and load it in the updated DWBOT reader. The next message offers the same signed update as copyable text. Older readers need the updated package for DWBOT2 text.',allowed_mentions:{parse:[]},nonce:'dwbot-live-signed-file-1',enforce_nonce:true,attachments:[{id:0,filename:'dwbot-update-LIVE_PILOT_20261116.json'}]}));
 form.set('files[0]',new Blob([bytes],{type:'application/json'}),'dwbot-update-LIVE_PILOT_20261116.json');
 const file=await request('/channels/'+channelId+'/messages',{method:'POST',body:form});
 const message=await request('/channels/'+channelId+'/messages',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({content:'Copy only the DWBOT2 line into the reader’s signed update text box:\n'+text,allowed_mentions:{parse:[]},nonce:'dwbot-live-signed-text-1',enforce_nonce:true})});
 const readback=await request('/channels/'+channelId+'/messages/'+message.id);
 if(!readback.content.endsWith(text))throw Error('Signed text readback mismatch.');
 const attachment=file.attachments?.[0];if(!attachment)throw Error('Attachment absent from delivered message.');
 const downloaded=await fetch(attachment.url,{redirect:'error',signal:AbortSignal.timeout(15000)});
 if(!downloaded.ok)throw Error('Delivered attachment readback failed.');
 const recovered=Buffer.from(await downloaded.arrayBuffer());
 if(!recovered.equals(bytes))throw Error('Delivered attachment bytes differ.');
 const evidence={deliveredAt:new Date().toISOString(),channelId,fileMessageId:file.id,textMessageId:message.id,attachmentFilename:attachment.filename,sha256:createHash('sha256').update(recovered).digest('hex'),textCharacters:text.length,fileReadback:true,textReadback:true};
 await fs.writeFile(root+'/signed-delivery.json',JSON.stringify(evidence,null,2),{flag:'wx'});console.log(JSON.stringify(evidence));
}finally{token=null;}
