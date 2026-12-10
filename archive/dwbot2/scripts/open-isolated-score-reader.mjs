import { installedModuleUrl } from './lib/installed-paths.mjs';
import fs from 'node:fs/promises';
const {startParticipantViewer} = await import(installedModuleUrl('participant-viewer/server.js'));
const {openDefaultBrowser} = await import(installedModuleUrl('runtime/launcher.js'));
const key=JSON.parse(await fs.readFile('../../../scratch/score-update-public-key.json','utf8'));
const app=await startParticipantViewer({eventCode:'SYN_PILOT_20261120',snapshotPublicKeyPem:key.publicKeyPem,snapshotKeyId:key.keyId});
await openDefaultBrowser(app.launchUrl);
console.log(JSON.stringify({url:app.url}));
process.on('SIGINT',async()=>{await app.close();process.exit(0);});
