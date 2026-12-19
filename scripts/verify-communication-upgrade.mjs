import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {existsSync,realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

// Only use standalone copies of stopped synthetic databases. Never print row contents.
function openSnapshot(path) {
  if(['-wal','-shm','-journal'].some(suffix=>existsSync(path+suffix)))throw Error('Use a closed, checkpointed snapshot');
  return new DatabaseSync(pathToFileURL(path).href+'?immutable=1',{readOnly:true});
}

// Compare every application table on the three same-version snapshots. The
// upgraded database has a different schema, so compare its stable records below.
function rollbackFingerprint(db) {
  const hash=createHash('sha256');
  const schema=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name").all();
  hash.update(JSON.stringify(schema));
  for(const entry of schema){
    if(entry.type!=='table')continue;
    const query=db.prepare('SELECT * FROM "'+entry.name.replaceAll('"','""')+'"');
    query.setReadBigInts(true);
    const rows=query.all().map(row=>createHash('sha256').update(JSON.stringify(row,
      (_,v)=>typeof v==='bigint'?{integer:String(v)}:v)).digest('hex')).sort();
    hash.update(JSON.stringify([entry.name,rows]));
  }
  return hash.digest('hex');
}

function inspect(path,version) {
  const db=openSnapshot(path);
  try{
    if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get())
      throw Error('SQLite integrity or foreign key failure');
    const ledger=db.prepare('SELECT * FROM schema_migrations ORDER BY migration_id').all();
    if(ledger.length!==version||ledger.some((row,i)=>row.migration_id!==String(i+1).padStart(4,'0')))
      throw Error('Unexpected migration ledger');
    const records={};
    const tables=['participants','event_participants','submissions','score_results','discord_publication_outbox'];
    if(version>=108)tables.push('reader_messages','reader_result_posts','communication_resume');
    if(version>=109)tables.push('screenshot_receipt_aliases');
    for(const table of tables){
      const fields=table==='reader_result_posts'?'event_id,result_hash,posted_at':'*';
      const rows=db.prepare('SELECT '+fields+' FROM '+table).all().map(row=>JSON.stringify(row)).sort();
      records[table]={count:rows.length,hash:createHash('sha256').update(JSON.stringify(rows)).digest('hex')};
      if(table==='communication_resume'){
        records[table].held=rows.length===1 && Boolean(db.prepare(
          'SELECT 1 FROM communication_resume WHERE singleton=1 AND approved_digest IS NULL AND approved_by IS NULL AND approved_at IS NULL'
        ).get());
      }
    }
    if(version>=110){
      const receipts=db.prepare('SELECT event_id,snapshot_sha256,snapshot_at FROM reader_result_posts ORDER BY event_id').all();
      records.signedReceipts={hash:createHash('sha256').update(JSON.stringify(receipts)).digest('hex')};
      if(receipts.some(row=>row.snapshot_sha256!==null||row.snapshot_at!==null))throw Error('Unexpected signed receipt during disconnected upgrade');
    }
    return {ledger,records,rollback:version<112?rollbackFingerprint(db):null};
  }finally{db.close();}
}

export function verifyUpgrade(paths){
  if(paths.length!==6)throw Error('Provide prior, backup, upgrade, restart, retained and restored snapshots');
  const files=paths.map(p=>realpathSync(p));
  if(new Set(files).size!==6)throw Error('Use six separate snapshots');
  const prior=openSnapshot(files[0]);
  let version;
  try{version=prior.prepare('SELECT count(*) n FROM schema_migrations').get().n;}finally{prior.close();}
  if(![107,109,110,111].includes(version))throw Error('Expected 0107, 0109, 0110 or 0111 source');
  const before=inspect(files[0],version);
  if(before.records.event_participants.count<2||['submissions','score_results','discord_publication_outbox'].some(t=>!before.records[t].count))
    throw Error('Use a populated acceptance fixture');
  let upgraded;
  for(const [i,file] of files.entries()){
    if(!i)continue;
    const migrated=i>=2&&i<=4;
    const current=inspect(file,migrated?112:version);
    if(!migrated && current.rollback!==before.rollback)
      throw Error('Backup or rollback differs from the original database at snapshot '+i);
    const expected=migrated&&upgraded?upgraded:before;
    if(JSON.stringify(current.ledger.slice(0,expected.ledger.length))!==JSON.stringify(expected.ledger))
      throw Error('Ledger changed at snapshot '+i);
    for(const [table,entry] of Object.entries(expected.records)){
      // First Offline startup initializes a hold. Every later copy must preserve it exactly.
      if(i===2 && table==='communication_resume' && entry.count===0 && current.records[table]?.held)continue;
      if(current.records[table]?.hash!==entry.hash)throw Error('Rows changed in '+table+' at snapshot '+i);
    }
    if(i===2)upgraded=current;
  }
  return {source:version,target:112,snapshots:6,integrity:true,preserved:true};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  console.log(JSON.stringify(verifyUpgrade(process.argv.slice(2))));
}
