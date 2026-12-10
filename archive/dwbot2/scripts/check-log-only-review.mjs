import { installedApplicationRoot } from './lib/installed-paths.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/persistence/database.js';
import {createReplaySubmissionService} from '../src/application/replay-submissions.js';
import {createPythonLogCandidateParser} from '../src/replay/python-log-candidate-parser.js';
import {createPythonLogCandidateReconciliationService} from '../src/application/python-log-candidate-reconciliation.js';
import {createCorrectionService} from '../src/application/corrections.js';
import {createLogResultReviewService} from '../src/application/log-result-review.js';
const dir=await fs.mkdtemp(path.resolve('../../../scratch/log-only-regression-'));
await fs.cp(path.resolve('../../../synthetic-operational-20261117-profile/db'),path.join(dir,'db'),{recursive:true});
const opened=openDatabase({dataDir:dir});
try {
 opened.db.prepare("UPDATE events SET status='active' WHERE event_code='SYN_PILOT_20261120'").run();
 const service=createReplaySubmissionService({opened,battleLogParser:createPythonLogCandidateParser({pythonExecutable: process.env.DWBOT_REPLAY_PYTHON_EXECUTABLE || path.join(installedApplicationRoot(), 'python', 'python.exe')})});
 const bytes=await fs.readFile('../../../synthetic-participant-attachment-profile/python.log');
 const result=await service.submitScoreCollection({eventId:'3cb5ad43-d806-45b5-9c08-06bd92a5719b',participantId:'SYN_PARTICIPANT_001',idempotencyKey:'log-only-review-regression',battleLog:{filename:'python.log',bytes,sourcePath:'python.log',sourceLastModified:0}});
 assert.equal(result.status,'review_required');
 assert.equal(result.pythonLogCandidatesStored,true);
 const candidates=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:result.submissionId});
 assert.equal(candidates.find(c=>c.fieldCode==='damage').normalizedValue,123456);
 const record=opened.db.prepare('SELECT * FROM reconciled_records WHERE submission_id=?').get(result.submissionId);
 assert.equal(record.status,'review_required');
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM reconciled_fields WHERE record_id=? AND selected_value_json IS NOT NULL').get(record.record_id).n,0);
 const actor={identity:'windows:synthetic-owner',role:'administrator'};
 const selection={actor,candidateId:candidates.find(c=>c.fieldCode==='damage').candidateId,recordId:record.record_id,fieldName:'damage',reason:'Explicit synthetic source comparison',sourceComparisonReviewed:true};
 await assert.rejects(createPythonLogCandidateReconciliationService({opened}).reconcile(selection),/administrator/);
 const reconciler=createPythonLogCandidateReconciliationService({opened,authorizeLocalAdministrator:async input=>input===actor});
 await assert.rejects(reconciler.reconcile({...selection,sourceComparisonReviewed:false}),/confirm comparing/);
 assert.equal((await reconciler.reconcile(selection)).selectedValue,123456);
 const approval=createLogResultReviewService({opened,authorizeLocalAdministrator:async input=>input===actor});
 await assert.rejects(approval.approve({recordId:record.record_id,actor,reason:'Synthetic acceptance'}),/Required field/);
 const corrections=createCorrectionService({opened,reconciliationMethod:'record-specific',authorizeLocalAdministrator:async input=>input===actor});
 for(const [fieldName,correctedValue] of Object.entries({result:'win',player:'Synthetic Pilot',map:'Estuary',mode:'TrainingBattle',battleStart:'2026-11-20T23:00:00.000Z'})) {
  await corrections.applyCorrection({recordId:record.record_id,fieldName,correctedValue,reason:'Explicit synthetic context for isolated fixture',actor});
 }
 assert.equal((await approval.approve({recordId:record.record_id,actor,reason:'All synthetic context and source values compared'})).reused,false);
 assert.equal(opened.db.prepare('SELECT status FROM submissions WHERE submission_id=?').get(result.submissionId).status,'completed');
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM score_results WHERE record_id=?').get(record.record_id).n,0);
 console.log(JSON.stringify({passed:true,profile:dir,result,candidateCount:candidates.length,unapprovedValuesSelected:0}));
}finally{opened.close();}

