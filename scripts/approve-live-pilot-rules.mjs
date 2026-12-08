import fs from 'node:fs/promises';
import {openDatabase} from '../src/persistence/database.js';
import {createOrganizerSetupDraftService} from '../src/application/organizer-setup-drafts.js';
import {createLocalOwnerActorResolver} from '../src/runtime/first-run-local-actor.js';
const opened=openDatabase();
try {
 const actor=await createLocalOwnerActorResolver()({operation:'review-organizer-setup'});
 const service=createOrganizerSetupDraftService({repository:opened.repositories.organizerSetupDrafts,writeQueue:opened.writeQueue,authorize:async a=>a.identity===actor.identity&&a.role==='administrator'});
 const current=await service.getCurrentDraft({actor});
 const preview=JSON.parse(await fs.readFile('../../../scratch/live-pilot-20261116/resolved-rule-preview.json','utf8'));
 if(current.draft.revision!==11||current.reviewState.artifactSha256!==preview.reviewState.artifactSha256)throw Error('Reviewed preview changed; review again.');
 const reviewed=await service.reviewDraft({draftId:current.draft.draftId,expectedRevision:11,registryVersion:current.draft.registryVersion,sourceRuleCatalogVersion:current.reviewState.sourceRuleCatalogVersion,artifactSha256:current.reviewState.artifactSha256,decision:'approved_for_prerequisites',acknowledgeReview:true,actor});
 await fs.writeFile('../../../scratch/live-pilot-20261116/rules-approval.json',JSON.stringify(reviewed.reviewState,null,2));
 console.log(JSON.stringify(reviewed.reviewState));
} finally {opened.close();}
