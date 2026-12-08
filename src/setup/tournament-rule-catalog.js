import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultCatalogPath = path.resolve(moduleDirectory, '../../config/general-tournament-rule-catalog.v1.json');

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function validateRuleCatalog(catalog) {
  if (!catalog || typeof catalog !== 'object' || catalog.schemaVersion !== 1 ||
      typeof catalog.catalogVersion !== 'string' || !catalog.catalogVersion.trim() ||
      !catalog.generalRuleSet || typeof catalog.generalRuleSet.documentId !== 'string' ||
      !Array.isArray(catalog.clauses) || !Array.isArray(catalog.sourceRecords)) {
    throw new Error('Tournament rule catalog has an invalid schema or missing provenance.');
  }
  const ids = new Set();
  for (const clause of catalog.clauses) {
    if (!clause || typeof clause.id !== 'string' || !clause.id.trim() || ids.has(clause.id) ||
        typeof clause.title !== 'string' || !clause.title.trim() || typeof clause.text !== 'string' || !clause.text.trim() ||
        !Array.isArray(clause.audience) || clause.audience.some((item) => !['participant', 'administrator'].includes(item)) ||
        typeof clause.sourceFile !== 'string' || !Number.isInteger(clause.sourceLineStart) || !Number.isInteger(clause.sourceLineEnd)) {
      throw new Error('Tournament rule catalog contains an invalid or duplicate clause.');
    }
    ids.add(clause.id);
  }
  for (const id of catalog.generalRuleSet.clauseIds || []) if (!ids.has(id)) throw new Error(`General rule set references unknown clause ${id}.`);
  for (const source of catalog.sourceRecords) {
    if (!source || typeof source.id !== 'string' || !source.id.trim() || typeof source.name !== 'string' || !source.name.trim() ||
        typeof source.status !== 'string' || !source.status.trim()) throw new Error('Tournament rule catalog contains invalid source provenance.');
  }
  return true;
}

function loadCatalog(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const catalog = JSON.parse(text);
  validateRuleCatalog(catalog);
  return deepFreeze(catalog);
}

export const TOURNAMENT_RULE_CATALOG = loadCatalog(defaultCatalogPath);
const clausesById = new Map(TOURNAMENT_RULE_CATALOG.clauses.map((clause) => [clause.id, clause]));

export function hasRuleClause(id) {
  return clausesById.has(id);
}

export function getRuleClause(id) {
  return clausesById.get(id) || null;
}

export function getRuleClauseReference(id, audience) {
  const clause = getRuleClause(id);
  if (!clause || (audience && !clause.audience.includes(audience))) return null;
  return Object.freeze({
    id: clause.id, title: clause.title, audience: clause.audience, status: clause.status,
    sourceFile: clause.sourceFile, sourceLineStart: clause.sourceLineStart, sourceLineEnd: clause.sourceLineEnd,
  });
}
