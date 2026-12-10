import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const defaults = JSON.parse(await readFile(new URL('../config/defaults.example.json', import.meta.url), 'utf8'));

test('safe example configuration keeps network operations enabled but holds OCR and selects no primary provider', () => {
  assert.equal(defaults.onlineProvidersEnabled, true);
  assert.equal(defaults.ocrProcessingHold, 'indefinite_until_explicit_user_resumption');
  assert.equal(defaults.scoreFieldExtractionSource, 'python.log_only');
  assert.equal(defaults.primaryOnlineProvider, null);
  assert.equal(defaults.independentOnlineProvider, 'azure-document-intelligence');
  assert.deepEqual(Object.keys(defaults.providerAccounts).sort(), ['azure-document-intelligence', 'ocr-space']);

  const ocrSpace = defaults.providerAccounts['ocr-space'];
  assert.equal(ocrSpace.owner, 'UNSELECTED_BY_OWNER');
  assert.equal(ocrSpace.monthlyRequestLimit, null);
  assert.equal(ocrSpace.monthlyEngine3RequestLimit, null);
  assert.equal(ocrSpace.eventBudgetRequests, null);
  assert.equal(ocrSpace.spendCap.amountMinorUnits, null);
  assert.equal(ocrSpace.alertAtUsagePercent, null);

  const azure = defaults.providerAccounts['azure-document-intelligence'];
  assert.equal(azure.owner, 'UNSELECTED_BY_OWNER');
  assert.equal(azure.tier, 'UNSELECTED_BY_OWNER');
  assert.equal(azure.region, 'UNSELECTED_BY_OWNER');
  assert.equal(azure.monthlyPageLimit, null);
  assert.equal(azure.eventBudgetPages, null);
  assert.equal(azure.spendCap.amountMinorUnits, null);
  assert.equal(azure.alertAtUsagePercent, null);
});
