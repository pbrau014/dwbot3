import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { scoreWorkbookEvent, SCORING_PARITY_SOURCE_SHA256 } from '../src/scoring/workbook-scorer.js';
import { mapRoundScoringInputs } from '../src/scoring/round-input-mapping.js';

// Static OOXML expression parity only: no Excel engine, formula caches, or VBA execution.
const WORKBOOK_SHA256 = 'd3322510600d0fceeda28172eb54a56702e9ae437706a2da2930a4f5b518ec70';
const INVENTORY_SHA256 = '49b576e2090e68b403993145d5dc9b8544774871e7dfd280b6d630dec794059b';
const inventoryBytes = fs.readFileSync(new URL('../docs/sources/CORRECTED-WORKBOOK-FORMULA-INVENTORY.json', import.meta.url));
const inventory = JSON.parse(inventoryBytes);
const sheets = { damage: 'Event1-Damage', kills: 'Event2-Kills', race: 'Event3-Race', grand: 'Event4-GrandYolo' };
const classNames = { DD: 'Destroyer', CA: 'Cruiser', BB: 'Battleship' };
const finalClassWeights = { Destroyer: 4, Cruiser: 3, Battleship: 2 };
const configuredClassWeights = { Destroyer: 7.5, Cruiser: 2.25, Battleship: 1.1 };
const cellKey = (sheet, cell) => `${sheet}!${cell}`;
const column = index => {
  let result = '';
  for (; index; index = Math.floor((index - 1) / 26)) result = String.fromCharCode(65 + (index - 1) % 26) + result;
  return result;
};
const columnIndex = name => [...name].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0);

// Deliberately limited to the operators/functions used by the selected event formulas.
// Parse every token; reject unsupported syntax rather than evaluating JavaScript.
function parseFormula(formula) {
  const lexeme = /\s*(?:(('(?:[^']|'')+'!)?\$?[A-Z]+\$?[1-9]\d*)|("(?:[^"]|"")*")|(\d+(?:\.\d*)?(?:[Ee][+-]?\d+)?)|([A-Z][A-Z_]*)|(<>|<=|>=|[+*/^=<>(),:\-]))/y;
  const tokens = [];
  let offset = 0;
  while (offset < formula.length) {
    lexeme.lastIndex = offset;
    const match = lexeme.exec(formula);
    if (!match) {
      if (!formula.slice(offset).trim()) break;
      throw new Error(`Unsupported formula syntax at ${formula.slice(offset)}`);
    }
    tokens.push({ text: match[0].trim(), type: match[1] ? 'ref' : match[3] ? 'string' : match[4] ? 'number' : match[5] ? 'name' : 'operator' });
    offset = lexeme.lastIndex;
  }
  let position = 0;
  const take = text => { if (tokens[position]?.text !== text) throw new Error(`Expected ${text}`); position++; };
  const precedence = { '=': 1, '<>': 1, '>': 1, '<': 1, '>=': 1, '<=': 1, '+': 2, '-': 2, '*': 3, '/': 3, '^': 4 };
  const functionArity = { IF: [3, 3], OR: [1, Infinity], AND: [1, Infinity], SUM: [1, Infinity], COUNTIF: [2, 2], COUNTIFS: [2, Infinity] };
  function primary() {
    const token = tokens[position++];
    if (!token) throw new Error('Unexpected end of formula');
    if (token.type === 'number') return { type: 'literal', value: Number(token.text) };
    if (token.type === 'string') return { type: 'literal', value: token.text.slice(1, -1).replaceAll('""', '"') };
    if (token.type === 'ref') {
      const reference = { type: 'ref', value: token.text };
      if (tokens[position]?.text !== ':') return reference;
      position++;
      const end = tokens[position++];
      if (end?.type !== 'ref') throw new Error('A range must end in a cell reference');
      return { type: 'range', start: token.text, end: end.text };
    }
    if (token.text === '(') { const expression = binary(1); take(')'); return expression; }
    if (token.text === '+' || token.text === '-') return { type: 'unary', operator: token.text, argument: primary() };
    if (token.type !== 'name' || !Object.hasOwn(functionArity, token.text)) throw new Error(`Unsupported formula function: ${token.text}`);
    take('(');
    const args = [];
    if (tokens[position]?.text !== ')') {
      do { args.push(binary(1)); if (tokens[position]?.text !== ',') break; position++; } while (true);
    }
    take(')');
    const [minimum, maximum] = functionArity[token.text];
    if (args.length < minimum || args.length > maximum || (token.text === 'COUNTIFS' && args.length % 2)) throw new Error('Unsupported function arity');
    return { type: 'call', name: token.text, args };
  }
  function binary(minimum) {
    let left = primary();
    while ((precedence[tokens[position]?.text] ?? 0) >= minimum) {
      const operator = tokens[position++].text;
      const right = binary(precedence[operator] + 1);
      left = { type: 'binary', operator, left, right };
    }
    return left;
  }
  const expression = binary(1);
  if (position !== tokens.length) throw new Error(`Unsupported trailing formula syntax: ${tokens[position].text}`);
  return expression;
}

function parseReference(reference, sheet, delta = { row: 0, column: 0 }) {
  const match = /^(?:'((?:[^']|'')+)'!)?(\$?)([A-Z]+)(\$?)([1-9]\d*)$/.exec(reference);
  if (!match) throw new Error(`Unsupported reference: ${reference}`);
  const result = { sheet: match[1]?.replaceAll("''", "'") ?? sheet, column: columnIndex(match[3]) + (match[2] ? 0 : delta.column), row: Number(match[5]) + (match[4] ? 0 : delta.row) };
  if (result.column < 1 || result.row < 1) throw new Error('Shared formula moved outside worksheet');
  return { ...result, cell: column(result.column) + result.row };
}

function makeWorkbook(overrides = new Map(), source = inventory) {
  const tables = new Map(source.sheets.map(sheet => [sheet.name, new Map(sheet.cells.map(cell => [cell.cell, cell]))]));
  const cache = new Map(), expressions = new Map();
  const formulaCells = new Set();
  const numeric = value => { if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('A finite numeric formula operand is required'); return value; };
  const criterion = (value, text) => {
    if (text === '<>') return value !== '';
    if (text === '>0') return typeof value === 'number' && value > 0;
    throw new Error(`Unsupported COUNTIF criterion: ${text}`);
  };
  function read(sheet, address) {
    const key = cellKey(sheet, address);
    if (overrides.has(key)) return overrides.get(key);
    if (cache.has(key)) return cache.get(key);
    const table = tables.get(sheet), cell = table?.get(address);
    if (!cell) throw new Error(`Unmapped source cell: ${key}`);
    let value;
    if (cell.formulaAttributes !== null || cell.formula !== null) {
      let anchor = cell;
      if (!anchor.formula) {
        if (cell.formulaAttributes?.t !== 'shared') throw new Error(`Missing source formula: ${key}`);
        const anchors = [...table.values()].filter(candidate => candidate.formula && candidate.formulaAttributes?.t === 'shared' && candidate.formulaAttributes.si === cell.formulaAttributes.si);
        if (anchors.length !== 1) throw new Error(`Ambiguous shared formula anchor: ${key}`);
        anchor = anchors[0];
        const [start, end] = anchor.formulaAttributes.ref.split(':').map(ref => parseReference(ref, sheet));
        const target = parseReference(address, sheet);
        if (target.row < start.row || target.row > end.row || target.column < start.column || target.column > end.column) throw new Error('Shared follower is outside anchor range');
      }
      const from = parseReference(anchor.cell, sheet), to = parseReference(address, sheet);
      const delta = { row: to.row - from.row, column: to.column - from.column };
      const anchorKey = cellKey(sheet, anchor.cell);
      if (!expressions.has(anchorKey)) expressions.set(anchorKey, parseFormula(anchor.formula));
      formulaCells.add(key);
      value = evaluate(expressions.get(anchorKey), sheet, delta);
    } else if (cell.type === 's' || cell.type === 'str') value = cell.valueOrCachedResult ?? '';
    else value = cell.valueOrCachedResult === null ? '' : numeric(Number(cell.valueOrCachedResult));
    cache.set(key, value);
    return value;
  }
  function evaluate(node, sheet, delta) {
    const visit = expression => evaluate(expression, sheet, delta);
    if (node.type === 'literal') return node.value;
    if (node.type === 'ref') { const ref = parseReference(node.value, sheet, delta); return read(ref.sheet, ref.cell); }
    if (node.type === 'range') {
      const start = parseReference(node.start, sheet, delta), end = parseReference(node.end, start.sheet, delta);
      if (start.sheet !== end.sheet || end.column < start.column || end.row < start.row) throw new Error('Unsupported source range');
      const values = [];
      for (let row = start.row; row <= end.row; row++) for (let col = start.column; col <= end.column; col++) values.push(read(start.sheet, column(col) + row));
      return values;
    }
    if (node.type === 'unary') return (node.operator === '-' ? -1 : 1) * numeric(visit(node.argument));
    if (node.type === 'binary') {
      const left = visit(node.left), right = visit(node.right);
      switch (node.operator) {
        case '=': return left === right;
        case '<>': return left !== right;
        case '>': return numeric(left) > numeric(right);
        case '<': return numeric(left) < numeric(right);
        case '>=': return numeric(left) >= numeric(right);
        case '<=': return numeric(left) <= numeric(right);
        case '+': return numeric(left) + numeric(right);
        case '-': return numeric(left) - numeric(right);
        case '*': return numeric(left) * numeric(right);
        case '/': return numeric(left) / numeric(right);
        case '^': return numeric(left) ** numeric(right);
        default: throw new Error('Unsupported formula operator');
      }
    }
    if (node.type !== 'call') throw new Error('Unsupported expression node');
    if (node.name === 'IF') return visit(node.args[0]) ? visit(node.args[1]) : visit(node.args[2]);
    const args = node.args.map(visit);
    if (node.name === 'AND') return args.every(Boolean);
    if (node.name === 'OR') return args.some(Boolean);
    if (node.name === 'SUM') return args.flat().reduce((sum, value) => sum + numeric(value), 0);
    if (node.name === 'COUNTIF' || node.name === 'COUNTIFS') {
      if (!args.every((arg, i) => i % 2 || Array.isArray(arg)) || args.some((arg, i) => i % 2 === 0 && arg.length !== args[0].length)) throw new Error('Invalid COUNTIF source ranges');
      return args[0].reduce((count, _, row) => count + Number(args.every((arg, i) => i % 2 || criterion(arg[row], args[i + 1]))), 0);
    }
    throw new Error(`Unsupported formula function: ${node.name}`);
  }
  return { read, formulaCells, expression: (sheet, formula) => evaluate(parseFormula(formula), sheet, { row: 0, column: 0 }) };
}

function playersFromSource(book, kind) {
  return Array.from({ length: 9 }, (_, player) => ({ id: `row-${player + 15}`, games: Array.from({ length: 7 }, (_, game) => {
    const first = 4 + game * (kind === 'grand' ? 6 : 4), row = player + 15;
    const get = offset => book.read(sheets[kind], column(first + offset) + row);
    return kind === 'grand' ? { classWeight: get(0), tier: get(1), damage: get(2), kills: get(3), time: get(4) } : { classWeight: get(0), tier: get(1), metric: get(2) };
  }) }));
}
function settingsFromSource(book, kind) {
  const get = cell => book.read(sheets[kind], cell);
  // Workbook tiers are legacy raw exponents; the DWBOT neutral coefficient
  // adds one so its (coefficient - 1) exponent reproduces the scenario value.
  return kind === 'grand' ? { multiplier: get('C10'), tierWeight: get('G10'), damageWeight: get('AJ10'), killsWeight: get('AJ11'), timeWeight: get('AJ12') } : { multiplier: get('C10'), pool: get('F8'), tierPower: get('G10') + 1 };
}
function workbookWithEffectiveScoreInputs(kind, book) {
  const sheet = sheets[kind], overrides = new Map();
  const settings = kind === 'grand' ? ['C10', 'G10', 'AJ10', 'AJ11', 'AJ12'] : ['C10', 'F8', 'G10'];
  for (const cell of settings) overrides.set(cellKey(sheet, cell), book.read(sheet, cell));
  for (let player = 0; player < 9; player++) for (let game = 0; game < 7; game++) {
    const first = 4 + game * (kind === 'grand' ? 6 : 4), row = player + 15;
    const width = kind === 'grand' ? 5 : 4;
    for (let offset = 0; offset < width; offset++) {
      const cell = column(first + offset) + row, value = book.read(sheet, cell);
      const isScoreInput = kind === 'grand' ? [2, 3, 4].includes(offset) : kind === 'race' ? false : offset === 2;
      // The current DWBOT scoring-input policy projects numeric zero to one,
      // while leaving the source workbook and its formulas unchanged.
      overrides.set(cellKey(sheet, cell), isScoreInput && value === 0 ? 1 : value);
    }
  }
  return makeWorkbook(overrides);
}
function mixedSource(kind, classWeights) {
  const values = new Map(), sheet = sheets[kind];
  const put = (cell, value) => values.set(cellKey(sheet, cell), value);
  put('C10', 1.7); put('F8', 2500); put('G10', kind === 'grand' ? 0.8 : 1.2);
  if (kind === 'grand') { put('AJ10', 1.3); put('AJ11', 2.1); put('AJ12', 0.4); }
  for (let player = 0; player < 9; player++) for (let game = 0; game < 7; game++) {
    const first = 3 + game * (kind === 'grand' ? 6 : 4), row = player + 15;
    const code = ['DD', 'CA', 'BB'][(player + game) % 3];
    put(column(first) + row, code);
    put(column(first + 1) + row, classWeights[classNames[code]]);
    put(column(first + 2) + row, 4 + (player + game) % 7);
    if (kind === 'grand') {
      put(column(first + 3) + row, 1000 * (player + 1) + 500 * game);
      put(column(first + 4) + row, (player + game) % 4);
      put(column(first + 5) + row, 60 + player * 15 + game * 3);
    } else put(column(first + 3) + row, kind === 'race' ? 30 + player * 10 + game : (player + 1) * (game + 1));
  }
  return makeWorkbook(values);
}
function assertNear(actual, expected, label) {
  assert.ok(Number.isFinite(actual) && Number.isFinite(expected), `${label}: non-finite score`);
  assert.ok(Math.abs(actual - expected) <= Math.max(1, Math.abs(expected)) * 1e-12, `${label}: ${actual} differs from source expression ${expected}`);
}
function assertOutputCells(kind, book, players = null) {
  const sheet = sheets[kind], effectiveBook = workbookWithEffectiveScoreInputs(kind, book);
  const result = scoreWorkbookEvent({ kind, players: players || playersFromSource(effectiveBook, kind), settings: settingsFromSource(effectiveBook, kind) });
  const outputColumn = kind === 'grand' ? 'AT' : 'AF';
  assert.equal(result.results.length, 9);
  for (let player = 0; player < 9; player++) {
    const cell = outputColumn + (player + 15);
    assert.equal(result.results[player].participantId, `row-${player + 15}`);
    assertNear(result.results[player].score, effectiveBook.read(sheet, cell), cellKey(sheet, cell));
    assert.ok(effectiveBook.formulaCells.has(cellKey(sheet, cell)));
  }
  assertNear(result.denominator, effectiveBook.read(sheet, kind === 'grand' ? 'AS24' : kind === 'race' ? 'AG24' : 'AE24'), `${kind} denominator`);
  return result;
}
function roundEvidence(book, kind) {
  const games = Array.from({ length: 7 }, (_, game) => ({ game_id: `game-${game + 1}`, game_number: game + 1, status: 'closed', score_kind: kind, event_configuration_id: 'source-parity-profile' }));
  const participants = Array.from({ length: 9 }, (_, player) => ({ participant_id: `row-${player + 15}` }));
  const assignments = participants.flatMap((participant, player) => games.map((game, index) => {
    const first = 3 + index * 4, row = player + 15, id = `${participant.participant_id}-${game.game_id}`;
    return { game_id: game.game_id, participant_id: participant.participant_id, submission_id: `submission-${id}`, record_id: `record-${id}`, replayMetadata: { ship: { status: 'mapped', shipClass: classNames[book.read(sheets[kind], column(first) + row)], tier: book.read(sheets[kind], column(first + 2) + row), provenance: { manifestSha256: 'synthetic-source-parity' } } }, fields: [{ field_name: kind, selected_value_json: JSON.stringify(book.read(sheets[kind], column(first + 3) + row)), review_state: 'populated' }] };
  }));
  // Repository evidence need not arrive in player/game order.
  return { games: games.toReversed(), participants, assignments: assignments.toReversed() };
}

test('source parity pins the selected workbook bytes and attributed formula inventory', () => {
  const workbook = fs.readFileSync(new URL('../data/reference/scoring/test27xlsm_race-corrected_2026-11-09.xlsm', import.meta.url));
  assert.equal(createHash('sha256').update(workbook).digest('hex'), WORKBOOK_SHA256);
  assert.equal(createHash('sha256').update(inventoryBytes).digest('hex'), INVENTORY_SHA256);
  assert.equal(inventory.sha256, WORKBOOK_SHA256);
  assert.equal(SCORING_PARITY_SOURCE_SHA256, WORKBOOK_SHA256);
});

test('source evaluator resolves shared formulas without trusting cached formula results and rejects unknown syntax', () => {
  const poisoned = structuredClone(inventory);
  for (const sheet of poisoned.sheets) for (const cell of sheet.cells) if (cell.formulaAttributes !== null) cell.valueOrCachedResult = '-999999999';
  const book = makeWorkbook(new Map(), poisoned);
  assert.equal(book.read(sheets.damage, 'AE23'), 700000);
  assert.equal(book.read(sheets.damage, 'AE24'), 3780000);
  for (const kind of Object.keys(sheets)) assertOutputCells(kind, book);
  for (const expression of ['1+process.exit()', 'HYPERLINK("x","y")', '1&2', '1 2', 'SUM(1,2);3']) assert.throws(() => book.expression(sheets.damage, expression), /Unsupported/);
});

for (const kind of Object.keys(sheets)) {
  test(`${kind}: all nine governing output cells match the stored full expressions and mixed-class scenarios`, () => {
    assertOutputCells(kind, makeWorkbook());
    assertOutputCells(kind, mixedSource(kind, finalClassWeights));
    assertOutputCells(kind, mixedSource(kind, configuredClassWeights));
  });
}

for (const kind of ['damage', 'kills']) {
  test(`${kind}: real round mapping preserves final class weights, game order, and the workbook denominator`, () => {
    for (const classWeights of [finalClassWeights, configuredClassWeights]) {
      const book = mixedSource(kind, classWeights);
      const evidence = roundEvidence(book, kind);
      const mapped = mapRoundScoringInputs({ evidence, classWeights });
      assert.equal(mapped.ready, true);
      assert.equal(mapped.configurationId, 'source-parity-profile');
      assert.equal(mapped.scoreKind, kind);
      for (let player = 0; player < 9; player++) for (let game = 0; game < 7; game++) {
        const assignment = evidence.assignments.find(item => item.participant_id === mapped.players[player].id && item.game_id === `game-${game + 1}`);
        const input = mapped.players[player].games[game];
        assert.equal(input.classWeight, classWeights[assignment.replayMetadata.ship.shipClass]);
        assert.equal(input.submissionId, assignment.submission_id);
        assert.equal(input.recordId, assignment.record_id);
        assert.deepEqual(input.shipProvenance, assignment.replayMetadata.ship.provenance);
      }
      assertOutputCells(kind, book, mapped.players);
    }
  });
}

test('omitting every assignment for a rostered participant blocks mapping instead of shrinking the denominator cohort', () => {
  const evidence = roundEvidence(mixedSource('damage', finalClassWeights), 'damage');
  evidence.assignments = evidence.assignments.filter(assignment => assignment.participant_id !== 'row-23');
  const result = mapRoundScoringInputs({ evidence, classWeights: finalClassWeights });
  assert.equal(result.ready, false);
  assert.deepEqual(result.players, []);
  assert.deepEqual(result.blockers.filter(blocker => blocker.code === 'missing_participant_game').map(blocker => blocker.participantId), Array(7).fill('row-23'));
});
