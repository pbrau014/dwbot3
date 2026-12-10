import { currentWindowsIdentity } from './lib/installed-paths.mjs';
import {openDatabase} from '../src/persistence/database.js';
import {createWindowsCredentialStore} from '../src/runtime/windows-credential-store.js';
import {createDiscordBotTokenValidator} from '../src/runtime/discord-bot-token-validator.js';
import {createOrganizerSetupDraftService} from '../src/application/organizer-setup-drafts.js';
const store=createWindowsCredentialStore();
const token=await store.get('discord-bot-token');
if(!token) throw Error('Protected Discord token is absent.');
const identity=await createDiscordBotTokenValidator()(token);
console.log(JSON.stringify({discordVerified:true,botId:identity.botId}));
const opened=openDatabase();
try {
 const actor={identity:currentWindowsIdentity(),role:'administrator'};
 const service=createOrganizerSetupDraftService({repository:opened.repositories.organizerSetupDrafts,writeQueue:opened.writeQueue,authorize:async a=>a.identity===actor.identity&&a.role===actor.role});
 let current=await service.getCurrentDraft({actor});
 console.log(JSON.stringify({revision:current.draft.revision,flags:current.evaluation.reviewFlags,blockers:current.derivedArtifacts.rulePackage.blockers,workspaceCount:opened.repositories.discordWorkspaces.listWorkspaces().length}));
 if(current.derivedArtifacts.rulePackage.blockers.length) throw Error('Unresolved source blockers remain; approval withheld.');
 if(current.reviewState.status!=='approved_for_prerequisites') {
  if(current.reviewState.status==='stale') current=await service.saveDraft({draftId:current.draft.draftId,expectedRevision:current.draft.revision,registryVersion:current.draft.registryVersion,answers:current.draft.answers,actor});
  current=await service.reviewDraft({draftId:current.draft.draftId,expectedRevision:current.draft.revision,registryVersion:current.draft.registryVersion,sourceRuleCatalogVersion:current.reviewState.sourceRuleCatalogVersion,artifactSha256:current.reviewState.artifactSha256,decision:'approved_for_prerequisites',acknowledgeReview:true,actor});
 }
 console.log(JSON.stringify({review:current.reviewState.status,revision:current.draft.revision}));
} finally {opened.close();}
