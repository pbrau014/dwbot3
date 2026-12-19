import {createHash} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';

// Build a disposable historical database from the real prefix of the migration
// ledger. A reverse edit of today's tables leaves future objects in the fixture.
export async function applyHistoricalSchema(db,through,at=new Date().toISOString()) {
  if (!/^\d{4}$/.test(through) || db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get()) {
    throw Error('A fresh test database and four-digit schema version are required.');
  }
  const directory=new URL('../../src/persistence/migrations/',import.meta.url);
  const names=(await readdir(directory)).filter(n=>/^\d{4}_[a-z0-9_]+\.sql$/i.test(n)&&n.slice(0,4)<=through).sort();
  if(!names.length || names.length!==Number(through) || names.some((n,i)=>Number(n.slice(0,4))!==i+1))
    throw Error('The historical schema prefix is incomplete.');
  db.exec('PRAGMA foreign_keys=ON');
  for(const name of names){
    const sql=(await readFile(new URL(name,directory),'utf8')).replace(/^\uFEFF/,'');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations(migration_id,checksum,applied_at,migration_tool_version) VALUES(?,?,?,?)')
        .run(name.slice(0,4),createHash('sha256').update(sql).digest('hex'),at,'0.1.0');
      db.exec('COMMIT');
    }catch(error){
      if(db.isTransaction)db.exec('ROLLBACK');
      throw error;
    }
  }
  if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)
    throw Error('The historical test database failed its integrity check.');
}
