import { installedModuleUrl } from './lib/installed-paths.mjs';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const {openDatabase} = await import(installedModuleUrl('persistence/database.js'));
const {createReplaySubmissionService} = await import(installedModuleUrl('application/replay-submissions.js'));
const {createPythonLogCandidateParser} = await import(installedModuleUrl('replay/python-log-candidate-parser.js'));
const opened=openDatabase({dataDir:'../../../synthetic-participant-attachment-profile'});
try {
 const original=opened.db.prepare('SELECT * FROM submissions WHERE submission_id=?').get('e21300e1-7007-43c4-94cb-8620941d269d');
 assert.equal(original.event_id,'3cb5ad43-d806-45b5-9c08-06bd92a5719b');
 opened.db.prepare('UPDATE participants SET discord_user_id=? WHERE participant_id=?').run('1341228307336921198','SYN_ADMIN');
 const service=createReplaySubmissionService({opened,battleLogParser:createPythonLogCandidateParser()});
 const result=await service.submitScoreCollection({eventId:original.event_id,participantId:original.participant_id,idempotencyKey:original.idempotency_key,
 intakeSource:'discord',battleLog:{filename:'python.log',bytes:await fs.readFile('../../../synthetic-participant-attachment-profile/python.log'),sourcePath:'python.log',sourceLastModified:0}});
 assert.equal(result.submissionId,original.submission_id);
 assert.equal(result.status,'review_required');assert.equal(result.pythonLogCandidatesStored,true);
 const duplicate=await service.submitScoreCollection({eventId:original.event_id,participantId:original.participant_id,idempotencyKey:original.idempotency_key,intakeSource:'discord',battleLog:{filename:'python.log',bytes:await fs.readFile('../../../synthetic-participant-attachment-profile/python.log'),sourcePath:'python.log',sourceLastModified:0}});
 assert.equal(duplicate.duplicate,true);
 await fs.writeFile('docs/evidence/runs/participant-log-recovery-20261117.json',JSON.stringify({checkedAt:new Date().toISOString(),result,duplicate,originalDiscordInteraction:original.idempotency_key},null,2));
 console.log(JSON.stringify({recovered:result,duplicateReused:duplicate.duplicate}));
}finally{opened.close();}
