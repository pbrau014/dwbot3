import test from 'node:test';
import assert from 'node:assert/strict';
import { extractBattleMeasurements, extractScoreFromLog } from '../src/participant-viewer/log-score-extract.js';

const line = (battle, kills) =>
  `[SysMessagesFactory] Got message: {'type': 'BattleResults', 'data': {'arenaUniqueID': ${battle}L, 'account': 'private', 'machine': {'damage': 999}, 'damage': 123, 'shipsKilled': ${kills}}}\n`;

test('one local stream returns only supported battle measurements and rejects conflicts', async () => {
  let reads = 0;
  const file = new File([line(99, 2), line(42, 0)], 'python.log');
  const source = { name: file.name, size: file.size, stream() { reads++; return file.stream(); } };
  assert.equal(await extractScoreFromLog(source, ['damage'], '42'), null);
  assert.equal(await extractBattleMeasurements(source, ['42']), null);
  assert.equal(reads, 0);
  assert.deepEqual(await extractBattleMeasurements(source, '42'), { damage: 123, kills: 0 });
  assert.equal(reads, 1);
  await assert.rejects(extractBattleMeasurements(new File([file, line(42, 1)], 'python.log'), '42'),
    /conflicting scores/);
});

import { inspectLog } from '../src/replay/post-match-watcher.js';

test('watcher keeps only typed battle values and ignores player identifiers', () => {
  const sample = name => inspectLog(Buffer.from([
    '2026-01-01 12:00:00.000: [BattleReplay] current battle arena info: ' +
      JSON.stringify({dateTime:'01.01.2026 12:00:00',mapName:'Polar',clientVersionFromExe:'1',playerVehicle:'ship',playerName:name,playerID:name}),
    "2026-01-01 12:00:01.000: [SysMessagesFactory] Got message: {'typeId': 5, 'data': {'arenaUniqueID': 42, 'damage': 123, 'shipsKilled': 0, 'account': '" + name + "'}}, builder: game.BattleResultsMessageBuilder;",
    ''
  ].join('\n')));
  const parsed = sample('private');
  assert.equal(parsed.matches.size,1);
  assert.deepEqual(parsed,sample('different'));
  assert.deepEqual([...parsed.arenas.get('42').measurements].map(s => JSON.parse(s)),[{damage:123},{kills:0}]);
});

test('replay JSON extraction requires matching typed battle results', async () => {
  const block = Buffer.from(JSON.stringify({type:'BattleResults',data:{arenaUniqueID:42,damage:123,shipsKilled:0,account:'private'}}));
  const header = Buffer.from('123234110100000000000000','hex');
  header.writeUInt32LE(block.length,8);
  const file = new File([header,block],'battle.wowsreplay');
  assert.deepEqual(await extractBattleMeasurements(file,'42'),{damage:123,kills:0});
  assert.equal(await extractBattleMeasurements(file,'43'),null);
  assert.equal(await extractBattleMeasurements(new File([header],'battle.wowsreplay'),'42'),null);
});

test('economic preview is battle scoped, distinct from Base XP and excluded from score submission', async () => {
  const items = [
    {subtype:'credits',amount:0},{subtype:'exp',amount:45},{subtype:'freeXP',amount:3},
    {subtype:'baseXP',amount:88},{subtype:'private',amount:789}
  ];
  const file = entries => new File(['[SysMessagesFactory] Got message: '+JSON.stringify({
    type:'BattleResults',data:{arenaUniqueID:42,damage:10,economicCurrency:entries,
      account:{economicCurrency:[{subtype:'credits',amount:9000}]}}
  })],'python_1.log');
  assert.deepEqual(await extractBattleMeasurements(file(items),'42'),{damage:10,credits:0,ship_xp:45,free_xp:3});
  assert.deepEqual(await extractBattleMeasurements(file([...items,items[0]]),'42'),{damage:10,ship_xp:45,free_xp:3});
  assert.equal(await extractBattleMeasurements(file(items),'41'),null);
  assert.deepEqual(await extractScoreFromLog(file(items),'damage','42'),{damage:10});
});
