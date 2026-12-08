import { METRIC_CATALOG } from '../scoring/metric-catalog.js';

const DEFINITIONS = new Map(METRIC_CATALOG.filter((metric) => metric.sourceType === 'participant_manual')
  .map((metric) => [metric.id, metric]));

// Damage and Kills normally come from python.log. These claim definitions are
// only the participant fallback when a host-authorized record is missing or
// needs correction; they remain distinct from the automatic log candidates.
const CORE_FALLBACKS = new Map([
  ['damage', Object.freeze({ id: 'damage', unit: 'damage', valueShape: 'integer' })],
  ['kills', Object.freeze({ id: 'kills', unit: 'kills', valueShape: 'integer' })],
]);

function definitionFor(id) { return DEFINITIONS.get(id) || CORE_FALLBACKS.get(id); }

function checkedMetricList(value, label) {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || !definitionFor(id)) || new Set(value).size !== value.length) {
    throw new Error('Manual metric ' + label + ' list is invalid.');
  }
  return value;
}

function checkedValue(metric, value) {
  if (metric.valueShape === 'pair') {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).sort().join(',') !== 'earned,total' ||
        !Number.isSafeInteger(value.earned) || value.earned < 0 ||
        !Number.isSafeInteger(value.total) || value.total < value.earned) {
      throw new Error('Manual metric value is invalid: ' + metric.id);
    }
    return Object.freeze({ earned: value.earned, total: value.total });
  }
  if (metric.valueShape === 'integer' && (!Number.isSafeInteger(value) || value < 0)) {
    throw new Error('Manual metric value is invalid: ' + metric.id);
  }
  if (metric.valueShape === 'signed_integer' && (!Number.isSafeInteger(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)) {
    throw new Error('Manual metric value is invalid: ' + metric.id);
  }
  if (metric.valueShape === 'decimal' && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100_000)) {
    throw new Error('Manual metric value is invalid: ' + metric.id);
  }
  return value;
}

/** Validate host-authorized, participant-entered screenshot metrics without making them score inputs. */
export function normalizeManualMetricValues({ values, allowedMetrics, requiredMetrics } = {}) {
  const allowed = checkedMetricList(allowedMetrics, 'allowed');
  const required = checkedMetricList(requiredMetrics, 'required');
  if (required.some((id) => !allowed.includes(id))) throw new Error('Required manual metrics must be allowed.');
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Manual metric values are invalid.');
  const entries = Object.entries(values);
  if (entries.length === 0 || entries.some(([id]) => !allowed.includes(id))) throw new Error('Manual metric values are invalid or not allowed.');
  for (const id of required) if (!Object.hasOwn(values, id)) throw new Error('A required manual metric value is missing: ' + id);
  const order = new Map(METRIC_CATALOG.map((metric, index) => [metric.id, index]));
  return Object.freeze(entries.map(([id, value]) => {
    const metric = definitionFor(id);
    if (!metric) throw new Error('Manual metric is not supported: ' + id);
    return Object.freeze({ metricCode: id, value: checkedValue(metric, value), unit: metric.unit });
  }).sort((left, right) => order.get(left.metricCode) - order.get(right.metricCode)));
}
