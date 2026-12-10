const WINDOWS_MS = Object.freeze({ '1_hour': 60 * 60 * 1000, '24_hours': 24 * 60 * 60 * 1000, '48_hours': 48 * 60 * 60 * 1000, '7_days': 7 * 24 * 60 * 60 * 1000, '14_days': 14 * 24 * 60 * 60 * 1000 });
const UTC_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function normalizedUtc(value, label) {
  if (typeof value !== 'string' || !UTC_MILLIS.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error(label + ' must be normalized UTC.');
  }
  return value;
}

/** Derive a case deadline from the selected host policy and its defined clock anchor. */
export function calculateAppealDeadline({ choiceId, resultPostedAt, lastGameEndedAt } = {}) {
  if (choiceId === 'no_fixed_window') return null;
  if (choiceId === 'one_hour_after_last_game') {
    const endedAt = normalizedUtc(lastGameEndedAt, 'The last game end time');
    return new Date(Date.parse(endedAt) + 60 * 60 * 1000).toISOString();
  }
  const duration = WINDOWS_MS[choiceId];
  if (!duration) throw new Error('A supported host-selected appeal window is required.');
  const postedAt = normalizedUtc(resultPostedAt, 'The result publication time');
  const deadline = new Date(Date.parse(postedAt) + duration);
  if (!Number.isFinite(deadline.getTime())) throw new Error('The appeal deadline is outside the supported time range.');
  return deadline.toISOString();
}

/** Extend a published cutoff by each Gateway outage that spans the current cutoff. */
export function applyGatewayOutageDeadlineGrace({ deadlineAt, outages = [], asOf } = {}) {
  const deadline = normalizedUtc(deadlineAt, 'The appeal deadline');
  const reference = normalizedUtc(asOf, 'The outage evaluation time');
  if (!Array.isArray(outages) || outages.length > 1000) throw new Error('Gateway outage history is invalid.');
  const referenceMs = Date.parse(reference);
  const intervals = outages.map((outage) => {
    if (!outage || typeof outage !== 'object' || Array.isArray(outage) ||
        Object.keys(outage).some((key) => !['outageId','guildId','startedAt','endedAt'].includes(key))) {
      throw new Error('Gateway outage history is invalid.');
    }
    if (typeof outage.outageId !== 'string' || !/^dgo_[a-f0-9]{32}$/.test(outage.outageId) ||
        typeof outage.guildId !== 'string' || !/^\d{17,24}$/.test(outage.guildId) ||
        !(outage.endedAt === null || typeof outage.endedAt === 'string')) throw new Error('Gateway outage history is invalid.');
    const start = Date.parse(normalizedUtc(outage.startedAt, 'Gateway outage start time'));
    const recordedEnd = outage.endedAt === null ? referenceMs : Date.parse(normalizedUtc(outage.endedAt, 'Gateway outage end time'));
    if (recordedEnd < start) throw new Error('Gateway outage history is invalid.');
    if (start > referenceMs) return null;
    const end = Math.min(recordedEnd, referenceMs);
    return { start, end, outageId: outage.outageId };
  }).filter((interval) => interval && interval.end > interval.start).sort((a, b) => a.start - b.start || a.end - b.end);
  if (new Set(intervals.map((item) => item.outageId)).size !== intervals.length) throw new Error('Gateway outage history is invalid.');

  const merged = [];
  for (const interval of intervals) {
    const previous = merged.at(-1);
    if (!previous || interval.start >= previous.end) merged.push({ ...interval, outageIds: [interval.outageId] });
    else {
      previous.end = Math.max(previous.end, interval.end);
      previous.outageIds.push(interval.outageId);
    }
  }

  let effectiveDeadlineMs = Date.parse(deadline);
  let graceAppliedMs = 0;
  const outageIdsApplied = [];
  for (const interval of merged) {
    if (interval.start <= effectiveDeadlineMs && interval.end >= effectiveDeadlineMs) {
      const duration = interval.end - interval.start;
      effectiveDeadlineMs += duration;
      graceAppliedMs += duration;
      outageIdsApplied.push(...interval.outageIds);
    }
  }
  if (!Number.isFinite(effectiveDeadlineMs) || !Number.isFinite(new Date(effectiveDeadlineMs).getTime())) throw new Error('The adjusted appeal deadline is outside the supported time range.');
  return Object.freeze({ deadlineAt: new Date(effectiveDeadlineMs).toISOString(), originalDeadlineAt: deadline, graceAppliedMs,
    outagesApplied: outageIdsApplied.length, outageIdsApplied: Object.freeze(outageIdsApplied) });
}
