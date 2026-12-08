import {openDatabase} from '../src/persistence/database.js';
import {createOrganizerSetupDraftService} from '../src/application/organizer-setup-drafts.js';
import {createLocalOwnerActorResolver} from '../src/runtime/first-run-local-actor.js';
const opened=openDatabase();
try {
  const actor=await createLocalOwnerActorResolver()({operation:'manage-organizer-setup'});
  const service=createOrganizerSetupDraftService({repository:opened.repositories.organizerSetupDrafts,writeQueue:opened.writeQueue,authorize:async a=>a.identity===actor.identity&&a.role==='administrator'});
  const current=await service.getCurrentDraft({actor});
  console.log(JSON.stringify({actor,draftId:current.draft.draftId,revision:current.draft.revision,blockers:current.derivedArtifacts.rulePackage.blockers,review:current.reviewState,workspaces:opened.repositories.discordWorkspaces.listWorkspaces(),events:opened.repositories.events.listEvents({limit:100}),answers:Object.fromEntries(['series_format','ban_categories','lineup_visibility','general_rule_set','unresolved_items','event_dates'].map(k=>[k,current.draft.answers[k]]))},null,2));
}finally{opened.close();}
