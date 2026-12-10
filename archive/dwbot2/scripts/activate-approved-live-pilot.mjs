import fs from 'node:fs/promises';
import {openDatabase} from '../src/persistence/database.js';
import {createLocalOwnerActorResolver} from '../src/runtime/first-run-local-actor.js';
const opened=openDatabase();
try {
 const ready=JSON.parse(await fs.readFile('../../../scratch/live-pilot-20261116/setup-confirmed.json','utf8'));
 const preview=JSON.parse(await fs.readFile('../../../scratch/live-pilot-20261116/resolved-rule-preview.json','utf8'));
 if(ready.eventReady!==true||ready.draftRevision!==preview.draft.revision)throw Error('Exact confirmed setup is required.');
 const actor=await createLocalOwnerActorResolver()({operation:'manage-organizer-setup'});
 const eventId='8209d6c6-f895-4118-b416-72a5f066f3ba';
 if(opened.repositories.eventConfigurations.getLatest({eventId}))throw Error('Pilot configuration already exists; inspect it.');
 const configuration=opened.repositories.eventConfigurations.activate({eventId,confirmationId:ready.confirmation.confirmationId,artifacts:preview.derivedArtifacts,actor,reason:'User authorized resolution of live pilot setup and publication. This configuration has no asserted battle results and no prizes.'});
 console.log(JSON.stringify({eventId,configurationId:configuration.event_configuration_id,version:configuration.configuration_version,hash:configuration.configuration_sha256}));
}finally{opened.close();}
