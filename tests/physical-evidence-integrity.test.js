import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {verifyPhysicalEvidence,inspectRequiredReplay} from '../src/persistence/physical-evidence-integrity.js';

test('retained evidence is verified from actual bounded bytes, not metadata',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dwbot-physical-evidence-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const key='replays/ab/ab123.wowsreplay',target=path.join(root,...key.split('/'));
 fs.mkdirSync(path.dirname(target),{recursive:true});
 const bytes=Buffer.from('synthetic evidence');
 fs.writeFileSync(target,bytes);
 const input={artifactsPath:root,storageKey:key,sha256:createHash('sha256').update(bytes).digest('hex'),byteLength:bytes.length,deletionState:'present'};
 assert.equal(verifyPhysicalEvidence(input),true);
 for(const changed of [{deletionState:'deleted'},{byteLength:1},{sha256:'f'.repeat(64)},{storageKey:'../outside.dat'},{storageKey:'replays\\ab\\ab123.wowsreplay'},{maxBytes:1}])
  assert.equal(verifyPhysicalEvidence({...input,...changed}),false);
 fs.writeFileSync(target,Buffer.alloc(bytes.length,1));
 assert.equal(verifyPhysicalEvidence(input),false);
 fs.rmSync(target);
 assert.equal(verifyPhysicalEvidence(input),false);
});

test('required replay cannot be satisfied by missing, deleted or ambiguous artifact records',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dwbot-replay-integrity-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const key='replays/ab/ab123.wowsreplay',target=path.join(root,...key.split('/'));
 fs.mkdirSync(path.dirname(target),{recursive:true});
 const bytes=Buffer.from('synthetic replay');
 fs.writeFileSync(target,bytes);
 const row={replay_artifact_id:'ab123',storage_key:key,sha256:createHash('sha256').update(bytes).digest('hex'),byte_length:bytes.length,deletion_state:'present'};
 let rows=[row];
 const db={prepare:()=>({all:()=>rows})};
 const input={db,artifactsPath:root,submissionId:'s1'};
 assert.equal(inspectRequiredReplay(input).sha256,row.sha256);
 rows=[row,row];assert.equal(inspectRequiredReplay(input),null);
 rows=[{...row,deletion_state:'deleted'}];assert.equal(inspectRequiredReplay(input),null);
 rows=[row];fs.rmSync(target);assert.equal(inspectRequiredReplay(input),null);
});
