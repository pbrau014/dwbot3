// Explicit synthetic fixture preparation. Never opens the real owner database.
import fs from 'node:fs/promises';
import path from 'node:path';
import {openDatabase} from '../src/persistence/database.js';
const target=path.resolve('../../../synthetic-participant-attachment-profile');
if(await fs.stat(target).catch(()=>null))throw Error('Profile already exists; inspect rather than overwrite.');
await fs.cp(path.resolve('../../../synthetic-operational-20261117-profile'),target,{recursive:true,errorOnExist:true,force:false});
const opened=openDatabase({dataDir:target});
try {
 const e=opened.db.prepare('SELECT * FROM events WHERE event_code=?').get('SYN_PILOT_20261120');
 if(!e?.name.includes('SYNTHETIC'))throw Error('Unexpected fixture');
 opened.db.exec('BEGIN IMMEDIATE');
 opened.db.prepare("UPDATE events SET status='active',closed_at=NULL,archived_at=NULL,appeal_deadline_at=NULL WHERE event_id=?").run(e.event_id);
 opened.db.prepare("UPDATE event_games SET status='open',closed_at=NULL WHERE game_id=?").run('f12236fd-c15b-4bbd-a9a2-36032ece1407');
 opened.db.prepare('UPDATE participants SET discord_user_id=?,display_name=? WHERE participant_id=?').run('1549182377098739844','waves_00111100_00110011 — SYNTHETIC TEST','SYN_PARTICIPANT_001');
 opened.db.exec('COMMIT');
 await fs.mkdir(path.join(target,'backups'),{recursive:true});
 const fixture="SYNTHETIC DWBOT ATTACHMENT TEST — NOT ACTUAL GAMEPLAY\nINFO: [Script] [SysMessagesFactory] Got message: {u'data': {u'arenaUniqueID': 99171117001, u'damage': 123456, u'shipsKilled': 2, u'economicCurrency': ({u'subtype': u'credits', u'amount': 0}, {u'subtype': u'exp', u'amount': 0}, {u'subtype': u'freeXP', u'amount': 0})}, u'typeId': 7}, builder: BattleResults\n";
 await fs.writeFile(path.join(target,'SYNTHETIC-python.log'),fixture,{flag:'wx'});
 await fs.writeFile(path.join(target,'fixture-provenance.json'),JSON.stringify({synthetic:true,sourceProfile:'synthetic-operational-20261117-profile',eventCode:e.event_code,gameId:'f12236fd-c15b-4bbd-a9a2-36032ece1407',participantId:'SYN_PARTICIPANT_001',createdAt:new Date().toISOString(),purpose:'Actual participant Discord attachment, review and signed reader acceptance'},null,2));
 console.log(JSON.stringify({profile:target,fixture:path.join(target,'SYNTHETIC-python.log'),eventCode:e.event_code}));
}finally{opened.close();}
