import fs from 'node:fs/promises';
import {backup} from 'node:sqlite';
import {openDatabase} from '../src/persistence/database.js';
import {createOrganizerSetupDraftService} from '../src/application/organizer-setup-drafts.js';
import {createLocalOwnerActorResolver} from '../src/runtime/first-run-local-actor.js';
const opened=openDatabase();
try {
  const actor=await createLocalOwnerActorResolver()({operation:'manage-organizer-setup'});
  const service=createOrganizerSetupDraftService({repository:opened.repositories.organizerSetupDrafts,writeQueue:opened.writeQueue,authorize:async a=>a.identity===actor.identity&&a.role==='administrator'});
  let current=await service.getCurrentDraft({actor});
  const root='../../../scratch/live-pilot-20261116';
  if(process.argv.includes('--resolve')) {
    if(current.draft.revision!==10) throw Error('Expected revision 10; review current state before modifying it.');
    await backup(opened.db,root+'/owner-before-rule-resolution.sqlite3');
    const answers={...current.draft.answers,
      series_format:{choiceId:'host_defined',detail:'Organizer decision for this verification pilot: one Training Room game, one round, one event night. No actual battle outcome is asserted.'},
      ban_categories:[{choiceId:'host_defined',detail:'Organizer decision: only released Tier VI researchable ships are eligible. Unreleased, special test and other ineligible ships are excluded. This confirms the pilot selection, not an approval of every historical rule example.'}],
      lineup_visibility:{choiceId:'host_defined',detail:'Organizer decision: publish the enrolled player lineup before the game; confirm sides before play. No private evidence or account data is public.'},
      unresolved_items:'Event rules are selected for the authorized live verification pilot. Actual game results are absent. Production verification remains incomplete until actual participant commands, signed reader import, lifecycle and evidence retention have been observed. This software coverage status does not assert an active game room.'};
    current=await service.saveDraft({draftId:current.draft.draftId,expectedRevision:10,registryVersion:current.draft.registryVersion,answers,actor});
  }
  await fs.writeFile(root+'/resolved-rule-preview.json',JSON.stringify(current,null,2));
  console.log(JSON.stringify({revision:current.draft.revision,evaluation:current.evaluation,review:current.reviewState,blockers:current.derivedArtifacts.rulePackage.blockers,sections:current.derivedArtifacts.rulePackage.administratorEdition?.sections || current.derivedArtifacts.rulePackage},null,2));
} finally {opened.close();}
