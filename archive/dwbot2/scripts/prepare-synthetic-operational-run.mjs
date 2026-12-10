import fs from 'node:fs/promises';
import path from 'node:path';
import {openDatabase} from '../src/persistence/database.js';
const workspace=path.resolve('../../..');
const source=path.join(workspace,'synthetic-approved-pilot-final-profile');
const target=path.join(workspace,'synthetic-operational-20261117-profile');
if(await fs.stat(target).catch(()=>null))throw Error('Operational copy already exists; inspect before repeating.');
await fs.cp(source,target,{recursive:true,errorOnExist:true,force:false});
const opened=openDatabase({dataDir:target});
try{
 const event=opened.repositories.events.getEventDetails({eventId:'3cb5ad43-d806-45b5-9c08-06bd92a5719b'}).event;
 if(event.status!=='archived'||!event.name.includes('SYNTHETIC'))throw Error('Unexpected synthetic source.');
 opened.db.exec('BEGIN IMMEDIATE');
 opened.db.prepare('DELETE FROM score_results WHERE event_id=? AND round_number=1').run(event.eventId);
 opened.db.prepare("UPDATE events SET status='active',closed_at=NULL,appeal_deadline_at=NULL,archived_at=NULL WHERE event_id=?").run(event.eventId);
 opened.db.prepare("UPDATE event_schedule_items SET status='active' WHERE event_id=?").run(event.eventId);
 opened.db.exec('COMMIT');
}finally{opened.close();}
let runner=await fs.readFile('scripts/complete-synthetic-approved-pilot.mjs','utf8');
runner=runner.replace(/^import\s+(\{[^\n]+\})\s+from\s+'\.\.\/src\/([^']+)';/gm,(_match,bindings,relativePath)=>`const ${bindings} = await loadInstalledModule(${JSON.stringify(relativePath)});`)
 .replace("'synthetic-approved-pilot-final-profile'","'synthetic-operational-20261117-profile'")
 .replace("'synthetic-approved-pilot-2026-11-16'","'synthetic-operational-2026-11-17'");
runner=`import { installedModuleUrl } from './lib/installed-paths.mjs';\nconst loadInstalledModule=relativePath=>import(installedModuleUrl(relativePath));\n${runner}`;
await fs.writeFile('scripts/run-synthetic-installed-operational.mjs',runner,{flag:'wx'});
console.log('Prepared preserved-profile derivative; installed application modules; existing labeled synthetic Discord publication.');
