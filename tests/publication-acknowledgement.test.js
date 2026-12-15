import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assertPreparedPublicationAcknowledgement as ack } from '../src/persistence/publication-payload.js';
function sample(dest){const bytes=dest==='feed'?'{}':'Synthetic';const sha=createHash('sha256').update(bytes).digest('hex');return {row:{payload_bytes:bytes,payload_sha256:sha,payload_identity:'synthetic',payload_retired_at:null,payload_expires_at:dest==='feed'?2000:null,delivery_uncertain:1,delivery_message_id:null},sha}};
const message='444444444444444444';
for(const dest of ['feed','discord']){
 test(dest+' valid prepared receipt',()=>{const {row,sha}=sample(dest);assert.doesNotThrow(()=>ack(dest,row,sha,message));});
 for(const [name,change] of [['unprepared',r=>{r.payload_bytes=null;r.payload_sha256=null;}],['corrupt bytes',r=>{r.payload_bytes='changed';}],['missing identity',r=>{r.payload_identity=null;}],['retired',r=>{r.payload_retired_at='now';}],['invalid expiry',r=>{r.payload_expires_at='bad';}],['oversized',r=>{r.payload_bytes='x'.repeat(300000);r.payload_sha256=createHash('sha256').update(r.payload_bytes).digest('hex');}]])test(dest+' '+name+' rejected',()=>{const {row,sha}=sample(dest);change(row);assert.throws(()=>ack(dest,row,sha,message),{code:'publication_acknowledgement_unprepared'});});
 test(dest+' digest mismatch rejected',()=>{const {row}=sample(dest);assert.throws(()=>ack(dest,row,'a'.repeat(64),message),{code:'publication_acknowledgement_hash_mismatch'});});
}
for(const [name,mutate,receipt] of [['missing intent',r=>{r.delivery_uncertain=0;},message],['missing message',()=>{},null],['different message',r=>{r.delivery_message_id='555555555555555555';},message],['malformed message',()=>{},'not-a-message']])test('discord '+name+' rejected',()=>{const {row,sha}=sample('discord');mutate(row);assert.throws(()=>ack('discord',row,sha,receipt),{code:'discord_publication_receipt_unconfirmed'});});
test('discord edit receipt binds exact intended message',()=>{const {row,sha}=sample('discord');row.delivery_message_id=message;assert.doesNotThrow(()=>ack('discord',row,sha,message));});
