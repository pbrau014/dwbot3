import test from 'node:test';
import assert from 'node:assert/strict';
import {createParticipantViewerGateway} from '../src/discord/participant-viewer-gateway.js';
test('appeal command explains its conditional reference requirement before dispatch',async()=>{
 const replies=[];let calls=0;
 const gateway=createParticipantViewerGateway({botToken:'synthetic-token-long-enough-for-the-test',applicationId:'12345678901234567',guildId:'22345678901234567',
  opened:{repositories:{events:{findParticipantByDiscordUserId:()=>({participantId:'p'})}}},
  restClient:{deferViewerInteraction:async()=>{},editViewerInteractionReply:async r=>replies.push(r.content)},
  participantOperationsService:{dispatch:async()=>{calls++;throw Error('Should validate before dispatch');}},
  WebSocketImpl:class {},fetchImpl:async()=>{throw Error('Unexpected network');}});
 await gateway.handleInteractionForDevelopment({id:'32345678901234567',token:'synthetic-interaction-token-long-enough',type:2,
 application_id:'12345678901234567',guild_id:'22345678901234567',member:{user:{id:'42345678901234567'}},
 data:{name:'support-request',options:[{name:'event_code',value:'YOLO'},{name:'category',value:'appeal'},{name:'details',value:'Review room instructions.'}]}});
 assert.equal(calls,0);assert.match(replies[0],/appeal.*reference|reference.*appeal/i);
});
