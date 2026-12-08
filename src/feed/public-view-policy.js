import { PUBLIC_VIEW_FIELDS, PUBLIC_VIEW_PAGES } from '../domain/public-view-capabilities.js';

export { PUBLIC_VIEW_FIELDS, PUBLIC_VIEW_PAGES };

export function validateParticipantViewManifest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.enabled !== true ||
      !Array.isArray(value.pageIds) || !Array.isArray(value.publicFieldIds) ||
      value.pageIds.length > 20 || value.publicFieldIds.length > 40 ||
      value.pageIds.some((id) => typeof id !== 'string') || value.publicFieldIds.some((id) => typeof id !== 'string')) {
    throw new Error('An enabled participant view manifest is required.');
  }
  const pages = [...new Set(value.pageIds)].sort();
  const fields = [...new Set(value.publicFieldIds)].sort();
  if (pages.length !== value.pageIds.length || fields.length !== value.publicFieldIds.length) throw new Error('Participant view manifest contains duplicate selections.');
  const unsupportedPages = pages.filter((id) => !PUBLIC_VIEW_PAGES.includes(id));
  const unsupportedFields = fields.filter((id) => !PUBLIC_VIEW_FIELDS.includes(id));
  if (unsupportedPages.length || unsupportedFields.length) {
    const error = new Error('The selected participant view includes pages or fields that are not yet supported for safe publication.');
    error.code = 'participant_view_selection_unsupported';
    error.unsupportedPages = unsupportedPages;
    error.unsupportedFields = unsupportedFields;
    throw error;
  }
  const evidence = value.evidenceRequirements ?? null;
  if (evidence !== null) {
    const allowed = new Set(['personal_score', 'team_score', 'detailed_report', 'credits_xp', 'replay', 'python_log']);
    const statuses = new Set(['required', 'optional', 'not_collected']);
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) ||
        !['tournament_wide', 'per_occurrence_override'].includes(evidence.scope) || !Array.isArray(evidence.items) || evidence.items.length !== 6) {
      throw new Error('Participant evidence requirements are invalid.');
    }
    const seen = new Set();
    for (const item of evidence.items) {
      if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).sort().join(',') !== 'id,status' ||
          !allowed.has(item.id) || !statuses.has(item.status) || seen.has(item.id)) throw new Error('Participant evidence requirement is invalid.');
      seen.add(item.id);
    }
    if (seen.size !== allowed.size) throw new Error('Participant evidence requirements are incomplete.');
  }
  return Object.freeze({ pageIds: Object.freeze(pages), publicFieldIds: Object.freeze(fields),
    evidenceRequirements: evidence ? Object.freeze({ scope: evidence.scope,
      items: Object.freeze(evidence.items.map((item) => Object.freeze({ id: item.id, status: item.status }))) }) : null });
}
