import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDatabase } from '../src/persistence/database.js';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '..');
const migrationDirectory = path.join(repositoryRoot, 'src', 'persistence', 'migrations');
const outputPath = path.join(repositoryRoot, 'docs', 'architecture', 'sqlite-schema-reference.md');

function quoteIdentifier(value) {
  return '"' + String(value).replaceAll('"', '""') + '"';
}

function markdownCell(value) {
  if (value === null || value === undefined) return '';
  return String(value).replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
}

function formatTable(rows, columns) {
  const header = '| ' + columns.join(' | ') + ' |';
  const separator = '| ' + columns.map(() => '---').join(' | ') + ' |';
  const body = rows.map((row) => '| ' + columns.map((column) => markdownCell(row[column])).join(' | ') + ' |');
  return [header, separator, ...body].join('\n');
}

function foreignKeyGroups(db, tableName) {
  const rows = db.prepare(`PRAGMA foreign_key_list(${quoteIdentifier(tableName)})`).all();
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.id)) groups.set(row.id, []);
    groups.get(row.id).push(row);
  }
  return Array.from(groups.values(), (group) => {
    group.sort((left, right) => left.seq - right.seq);
    const first = group[0];
    return {
      'Source column(s)': group.map((item) => item.from).join(', '),
      'Parent table': first.table,
      'Parent column(s)': group.map((item) => item.to).join(', '),
      'ON UPDATE': first.on_update,
      'ON DELETE': first.on_delete,
      'Match': first.match,
    };
  });
}

function indexInventory(db, tableName) {
  const rows = db.prepare(`PRAGMA index_list(${quoteIdentifier(tableName)})`).all();
  return rows.map((row) => ({
    Index: row.name,
    Unique: row.unique === 1 ? 'yes' : 'no',
    Origin: row.origin,
    Partial: row.partial === 1 ? 'yes' : 'no',
    Columns: db.prepare(`PRAGMA index_info(${quoteIdentifier(row.name)})`).all().map((column) => column.name ?? `expression#${column.seqno}`).join(', '),
    SQL: db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(row.name)?.sql ?? 'SQLite auto-index (constraint-backed)',
  }));
}

export function renderSchemaReference(db) {
  if (!db?.prepare) throw new Error('An open migrated SQLite database is required.');
  const sqliteVersion = db.prepare('SELECT sqlite_version() AS version').get().version;
  const migrationNames = fsSync.readdirSync(migrationDirectory)
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name))
    .sort();
  const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const lines = [
    '# Exact SQLite schema reference',
    '',
    `Generated from an empty migrated database using SQLite ${sqliteVersion}. This file describes schema definitions only; it contains no participant, event, image, OCR, or score records.`,
    '',
    'The generator creates a new temporary local database, applies the numbered migrations, reads SQLite schema metadata, and deletes the temporary database. The user data directory is not read.',
    '',
    '## Applied migration order',
    '',
    ...migrationNames.map((name) => `- ${name}`),
    '',
    '## Tables',
    '',
  ];

  for (const table of tables) {
    lines.push(`### \`${table.name}\``, '');
    const columns = db.prepare(`PRAGMA table_info(${quoteIdentifier(table.name)})`).all().map((row) => ({
      Name: row.name,
      'SQLite type': row.type,
      'Not null': row.notnull === 1 ? 'yes' : 'no',
      'Default value': row.dflt_value,
      'Primary key position': row.pk,
    }));
    lines.push('#### Columns', '', formatTable(columns, ['Name', 'SQLite type', 'Not null', 'Default value', 'Primary key position']), '',
      '#### Foreign keys', '');
    const foreignKeys = foreignKeyGroups(db, table.name);
    lines.push(foreignKeys.length
      ? formatTable(foreignKeys, ['Source column(s)', 'Parent table', 'Parent column(s)', 'ON UPDATE', 'ON DELETE', 'Match'])
      : 'None.', '', '#### Unique and ordinary indexes', '');
    const indexes = indexInventory(db, table.name);
    lines.push(indexes.length
      ? formatTable(indexes, ['Index', 'Unique', 'Origin', 'Partial', 'Columns', 'SQL'])
      : 'None.', '', '#### Table definition', '', '```sql', table.sql, '```', '');
  }

  lines.push('## Retention and access map', '',
    'Per-column personal/game-data classifications, intended access roles, retention classes, and deletion effects are documented in [`sqlite-data-access-retention.md`](sqlite-data-access-retention.md). Retention durations, final role mappings, and coordinated deletion behavior remain separate owner decisions or later implementation work.', '');
  return lines.join('\n');
}

export async function generateSchemaReference() {
  const temporaryDataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-schema-doc-'));
  let opened;
  try {
    opened = openDatabase({ dataDir: temporaryDataDirectory });
    const markdown = renderSchemaReference(opened.db);
    await fs.writeFile(outputPath, markdown + '\n', 'utf8');
    return { outputPath, schemaVersion: opened.schemaVersion };
  } finally {
    opened?.close();
    await fs.rm(temporaryDataDirectory, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const result = await generateSchemaReference();
  process.stdout.write(`Generated the SQLite schema reference through migration ${result.schemaVersion}.\n`);
}
