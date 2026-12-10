const RECORD_ID = /^[A-Za-z0-9_-]{1,100}$/;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9]{0,39}$/;

export function adminCorrectionTargets(evidence) {
  if (evidence?.format !== 'dwbot-submission-evidence' || ![1, 2, 3].includes(evidence.formatVersion) || !Array.isArray(evidence.reconciliations)) return [];
  const targets = [];
  for (const record of evidence.reconciliations.slice(0, 20)) {
    if (!RECORD_ID.test(record?.recordId || '') || !Array.isArray(record.fields)) continue;
    for (const field of record.fields.slice(0, 80)) {
      if (!FIELD_NAME.test(field?.fieldName || '')) continue;
      const value = JSON.stringify(field.selectedValue);
      targets.push(Object.freeze({
        value: record.recordId + '|' + field.fieldName,
        label: record.recordId + ' · ' + field.fieldName + ' · current: ' + (value === undefined ? 'not recorded' : value.slice(0, 160)),
      }));
      if (targets.length === 160) return Object.freeze(targets);
    }
  }
  return Object.freeze(targets);
}
