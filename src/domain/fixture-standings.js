function checkedPoints(value) {
  if (!Number.isSafeInteger(value)) throw new Error('A completed fixture needs an integer point value within the supported range.');
  return value;
}

function sum(values) {
  return values.reduce((total, value) => checkedPoints(total + value), 0);
}

// Rank by exact fractions. In particular, different opponent schedules can produce
// equal win percentages without producing equal floating point sums.
function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}
function opponentWinFraction(games, records) {
  if (!games.length) return null;
  let numerator = 0n, denominator = 1n;
  for (const game of games) {
    const opponent = records.get(game.opponent);
    const played = BigInt(opponent.wins + opponent.losses + opponent.draws);
    numerator = numerator * played + BigInt(opponent.wins) * denominator;
    denominator *= played;
    const divisor = gcd(numerator, denominator);
    numerator /= divisor;
    denominator /= divisor;
  }
  return [numerator, denominator * BigInt(games.length)];
}

function compareValue(left, right) {
  if (typeof left === 'number') return Math.sign(left - right);
  const difference = left[0] * right[1] - right[0] * left[1];
  return difference === 0n ? 0 : difference > 0n ? 1 : -1;
}

function tieValues(group, rule, records, policy) {
  const members = new Set(group.map(row => row.id));
  let encountersPerPair;
  return group.map(row => {
    if (FIXED_METRIC_TIEBREAKS.includes(rule)) {
      const counted = row.components.filter(game => game.counted && game.result !== 'bye');
      const values = counted.map(game => game.metrics?.[rule]);
      return values.length && values.every(value => Number.isSafeInteger(value) && value >= 0)
        ? sum(values) : null;
    }
    const games = row.components.filter(game => game.opponent !== null);
    if (rule === 'buchholz') return sum(games.map(game => records.get(game.opponent).points));
    if (rule === 'omw') return opponentWinFraction(games, records);
    if (rule === 'differential') {
      return !games.length || games.some(game => game.pointsFor === null || game.pointsAgainst === null)
        ? null : sum(games.map(game => game.pointsFor - game.pointsAgainst));
    }
    if (rule !== 'head_to_head' && rule !== 'tied_record') throw new Error('Unsupported published tie-break.');
    if (rule === 'head_to_head' && group.length !== 2) return null;
    const mutual = games.filter(game => members.has(game.opponent));
    const meetings = new Map();
    for (const game of mutual) meetings.set(game.opponent, (meetings.get(game.opponent) ?? 0) + 1);
    if (meetings.size !== group.length - 1) return null;
    encountersPerPair ??= meetings.values().next().value;
    if ([...meetings.values()].some(count => count !== encountersPerPair)) return null;
    return sum(mutual.map(game => policy[game.result]));
  });
}

// Check the actual counted subset before accepting a mutation, including
// metrics not yet needed for a tie. Known values are nonnegative; an unsafe
// known subtotal cannot be made representable by a later missing value.
function assertCountedMetricRanges(counted, rules) {
  for (const rule of rules) {
    if (!FIXED_METRIC_TIEBREAKS.includes(rule)) continue;
    let total = 0n;
    for (const component of counted) {
      if (component.result === 'bye') continue;
      const value = component.metrics?.[rule];
      if (!Number.isSafeInteger(value) || value < 0) continue;
      total += BigInt(value);
      if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw Object.assign(new Error('Counted fixture tiebreaker exceeds the supported integer range.'),
          {code:'fixture_metric_overflow',status:409});
      }
    }
  }
}

export function fixtureStandings(entrantIds, rounds, policy, {validateMetricRanges=false}={}) {
  const records = new Map(entrantIds.map(id => [id, {
    id, points:0, wins:0, losses:0, draws:0, byes:0, components:[], tiebreaks:[],
  }]));
  if (records.size !== entrantIds.length) throw new Error('Duplicate fixture entrant.');
  for (const [index, fixtures] of rounds.entries()) {
    for (const match of fixtures) {
      if (!match.outcome && !match.bye) continue;
      const left = records.get(match.a), right = records.get(match.b);
      if (!left || (match.b !== null && (!right || left === right))) throw new Error('Unknown or repeated fixture entrant.');
      function add(row, opponent, result, points, pointsFor, pointsAgainst, metrics = null) {
        row.components.push({round:index + 1, opponent, result, points:checkedPoints(points),
          pointsFor:pointsFor ?? null, pointsAgainst:pointsAgainst ?? null, forfeit:match.forfeit === true, counted:false,
          ...(metrics ? { metrics } : {})});
      }
      if (match.bye) {
        if (match.b !== null) throw new Error('A bye cannot have an opponent.');
        left.byes++;
        add(left, null, 'bye', policy.byePoints, null, null);
      } else if (match.b === null) {
        add(left, null, 'individual', match.pointsA, match.pointsA, null, match.metricsA);
      } else {
        if (!['a','b','draw'].includes(match.outcome)) throw new Error('Unknown fixture outcome.');
        for (const [side, row, opponent, scored, conceded] of [
          ['a',left,right,match.pointsA,match.pointsB], ['b',right,left,match.pointsB,match.pointsA],
        ]) {
          const result = match.outcome === 'draw' ? 'draw' : match.outcome === side ? 'win' : 'loss';
          row[{win:'wins', draw:'draws', loss:'losses'}[result]]++;
          add(row, opponent.id, result, policy.scoring === 'points' ? scored : policy[result],
            scored == null ? null : checkedPoints(scored), conceded == null ? null : checkedPoints(conceded),
            side === 'a' ? match.metricsA : match.metricsB);
        }
      }
    }
  }
  const rows = [...records.values()];
  for (const row of rows) {
    const ordered = [...row.components].sort((a,b) => b.points - a.points);
    const counted = ordered.slice(0, policy.bestN ?? ordered.length);
    for (const component of counted) component.counted = true;
    if (validateMetricRanges) assertCountedMetricRanges(counted, policy.tiebreaks);
    row.points = sum(counted.map(component => component.points));
  }

  function groupsByValue(bucket, values) {
    const ordered = bucket.map((row, i) => ({row,value:values[i]})).sort((a,b) => compareValue(b.value,a.value));
    const groups = [];
    for (const [i, item] of ordered.entries()) {
      if (!i || compareValue(item.value, ordered[i-1].value)) groups.push([]);
      groups.at(-1).push(item.row);
    }
    return groups;
  }
  let groups = groupsByValue(rows, rows.map(row => row.points));
  for (const rule of policy.tiebreaks) {
    groups = groups.flatMap(group => {
      if (group.length < 2) return [group];
      if (group.some(row => row.pendingTiebreak)) return [group];
      const values = tieValues(group,rule,records,policy);
      const applicable = values.every(value => value !== null);
      const separated = applicable && values.some(value => compareValue(value, values[0]) !== 0);
      for (const [i,row] of group.entries()) {
        const value = values[i];
        row.tiebreaks.push({rule, applicable, value:Array.isArray(value) ? Number(value[0]) / Number(value[1]) : value,
          ...(separated && FIXED_METRIC_TIEBREAKS.includes(rule) ? { separated: true } : {})});
        if (!applicable && FIXED_METRIC_TIEBREAKS.includes(rule)) row.pendingTiebreak = rule;
      }
      return applicable ? groupsByValue(group,values) : [group];
    });
  }
  let rank = 1;
  for (const group of groups) {
    for (const row of group) row.rank = rank;
    rank += group.length;
  }
  return groups.flat();
}
export const FIXED_METRIC_TIEBREAKS = Object.freeze([
  'damage', 'kills', 'potential_damage', 'spotting_damage', 'citadel_hits', 'torpedo_hits', 'fires',
]);
