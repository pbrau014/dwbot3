import { currentWindowsIdentity } from './lib/installed-paths.mjs';
import { installedModuleUrl } from './lib/installed-paths.mjs';
// Authorized synthetic timeline exercise; never opens the production profile.
import fs from 'node:fs/promises';
const {openDatabase} = await import(installedModuleUrl('persistence/database.js'));
const {createRoundCalculationService} = await import(installedModuleUrl('application/round-calculation.js'));
const opened=openDatabase({dataDir:'../../../synthetic-participant-attachment-profile'});
try {
 const eventId='3cb5ad43-d806-45b5-9c08-06bd92a5719b';
 const event=opened.repositories.events.getEventDetails({eventId})?.event;
 if(!JSON.stringify(event).includes('SYNTHETIC'))throw Error('Synthetic event guard failed');
 const result=await createRoundCalculationService({opened,now:()=>new Date('2026-11-22T12:00:00.000Z')}).calculate({eventId,roundNumber:1,actor:{identity:currentWindowsIdentity(),role:'administrator'}});
 await fs.writeFile('docs/evidence/runs/isolated-attachment-score.json',JSON.stringify({synthetic:true,simulatedCalculationTime:true,actualRunAt:new Date().toISOString(),result},null,2));
 console.log(JSON.stringify(result));
}finally{opened.close();}
