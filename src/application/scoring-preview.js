import { scoreDWBOTEvent } from '../scoring/workbook-scorer.js';
export function previewWorkbookScores({ actor, kind, players, settings } = {}) {
  if (actor?.role !== 'administrator') throw new Error('Scoring previews require an administrator.');
  return Object.freeze({ preview: true, authoritative: false, calculation: scoreDWBOTEvent({ kind, players, settings }) });
}
