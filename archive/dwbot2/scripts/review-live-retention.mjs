import { currentWindowsIdentity } from './lib/installed-paths.mjs';
import fs from 'node:fs/promises';
import {openDatabase} from '../src/persistence/database.js';
import {createBackupScheduler} from '../src/runtime/backup-scheduler.js';
import {createEvidenceRetentionService} from '../src/application/evidence-retention.js';
const opened=openDatabase();
const scheduler=createBackupScheduler({opened});
try{
 await scheduler.start();
 const retention=createEvidenceRetentionService({opened,getBackupScheduler:()=>scheduler});
 const preview=await retention.preview({actor:{identity:currentWindowsIdentity(),role:'administrator'}});
 const result={reviewedAt:new Date().toISOString(),schemaVersion:opened.schemaVersion,retention:retention.getStatus(),backup:scheduler.getStatus(),counts:{reviewed:preview.rows.length,due:preview.rows.filter(r=>r.status==='due').length,held:preview.rows.filter(r=>r.status==='held').length,retained:preview.rows.filter(r=>r.status==='retained').length},previewFingerprint:preview.previewFingerprint,unindexedReplays:preview.unindexedReplays,deletionsAttempted:false,liveOwnerData:true};
 await fs.writeFile('../../../scratch/live-pilot-20261116/retention-review.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await scheduler.stop();opened.close();}
