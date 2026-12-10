import { installedModuleUrl } from './lib/installed-paths.mjs';
import path from 'node:path';
const syntheticDataDir=process.env.DWBOT_SYNTHETIC_DATA_DIR;
const syntheticBackupDir=process.env.DWBOT_SYNTHETIC_BACKUP_DIR;
if(!syntheticDataDir||!path.isAbsolute(syntheticDataDir)||!syntheticBackupDir||!path.isAbsolute(syntheticBackupDir)) throw new Error('Set DWBOT_SYNTHETIC_DATA_DIR and DWBOT_SYNTHETIC_BACKUP_DIR to isolated absolute paths.');
// Operates the actual installed owner service through its normal loopback API.
// Credentials and launch/session secrets stay in memory and are never printed.
import fs from 'node:fs/promises';
import readline from 'node:readline';
const load=relative=>import(installedModuleUrl(relative));
const {startLocalServer}=await load('runtime/http-server.js');
const {createRuntimeCredentialStore}=await load('runtime/runtime-credential-store.js');
const {openDefaultBrowser}=await load('runtime/launcher.js');
const store=createRuntimeCredentialStore({env:process.env});
let app; let closed=false;
async function close(){if(closed)return;closed=true;await app?.close();process.exit(0);}
app=await startLocalServer({dataDir:syntheticDataDir,backupDestinationDirectory:syntheticBackupDir,publicationCredentialStore:store,credentialStore:store,openOwnerInterface:url=>openDefaultBrowser(url),requestOwnerShutdown:()=>{void close();}});
const response=await fetch(app.origin+'/api/session',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},body:JSON.stringify({launchToken:app.launchToken})});
if(response.status!==201)throw Error('Normal local session establishment failed.');
const {sessionToken}=await response.json();
console.log(JSON.stringify({ownerUrl:app.url,sessionReady:true,installedRuntime:true}));
await openDefaultBrowser(app.launchUrl);
const lines=readline.createInterface({input:process.stdin});
for await(const line of lines){
 try{
  const command=JSON.parse(line);
  if(command.close){await close();break;}
  const method=command.method||'GET';
  const result=await fetch(app.origin+command.path,{method,headers:{origin:app.origin,'x-dwbot-session-token':sessionToken,...(command.body?{'content-type':'application/json'}:{})},...(command.body?{body:JSON.stringify(command.body)}:{})});
  const bytes=Buffer.from(await result.arrayBuffer());
  let body;try{body=JSON.parse(bytes.toString());}catch{body={byteLength:bytes.length};}
  if(command.saveTo){await fs.writeFile(command.saveTo,bytes,{flag:'wx'});body={savedTo:command.saveTo,byteLength:bytes.length};}
  console.log(JSON.stringify({path:command.path,status:result.status,body}));
 }catch(error){console.log(JSON.stringify({error:error.message}));}
}
await close();


