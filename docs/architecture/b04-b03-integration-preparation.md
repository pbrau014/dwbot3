# B04 metric and B03 integration preparation

Baseline: 77c49d2658c0ebfc86c42d63a9f2883e688202f1; B04.01 is a separate pending candidate. This is preparation, not an acceptance receipt.

## Workbook-to-metric map

| Event | Per-game workbook inputs, rows 15–23 | Subtotal / denominator | Output | Runtime binding |
|---|---|---|---|---|
| Damage / generic standard | class D,H,L,P,T,X,AB; tier E,I,M,Q,U,Y,AC; metric F,J,N,R,V,Z,AD | AE15:AE23 / AE24 | AF15:AF23 | one selected eligible primary metric per night; damage-family formula |
| Kills | same columns as Damage | AE15:AE23 / AE24 | AF15:AF23 | kills primary; kills-family formula |
| Race | same class/tier/metric columns, metric is elapsed time | AG15:AG23 / AG24 | AF15:AF23 | inverse elapsed time; zero/missing receives no points |
| Grand | class D,J,P,V,AB,AH,AN; tier next; damage F,L,R,X,AD,AJ,AP; kills G,M,S,Y,AE,AK,AQ; time H,N,T,Z,AF,AL,AR | AS15:AS23 / AS24 (damage) | AT15:AT23 | fixed damage, kills, elapsed-time roles; no substitution |

Source parity tests read the pinned workbook inventory, evaluate expressions including shared formulas, compare nine outputs for each family, and cover mixed class weights; mapping tests cover damage and kills cohorts. Workbook is a scenario reference: current D-13 governance uses neutral coefficients at one. Existing formula evaluator adapts workbook tier exponent to runtime coefficient by adding one. Do not promote unmapped candidates from this map alone.

Catalog v4 comprises 58 IDs: 5 log candidates (damage and kills score-eligible; three supplemental), 25 manual fields (17 marked score-eligible), 28 contextual keys (not eligible). Existing log entries do not uniformly specify units/value shapes or mode/scope; evidence and definitions need individual verification. Policy requires exact catalog ID set and version. The fixture in this batch captures current defaults as a synthetic serialized policy, not an actual historical user policy. Adding IDs/version requires explicit migration or versioned reading and historical compatibility evidence.

## Independent boundary vectors to implement and verify

Use workbook-derived expressions or independently calculated arithmetic, never implementation-generated expected scores. Each vector must include cohort and all relevant settings, raw evidence and expected projection receipt:
- Standard: one positive metric, equal players, unequal players, observed zero, absent, negative, NaN/infinity, duplicate participant, incomplete seven-game roster, changed class/tier, large finite overflow.
- Kills: zero and missing separately; integer range and value-shape checks at log ingestion, class/tier weighting, saved selected metric.
- Race: positive unequal times and inverse ordering, zero/missing separate receipts and zero contribution, all no-time denominator blocked, negative/nonfinite rejection; no floor-to-one substitution.
- Grand: fixed damage/kills/time roles, zeros and missing projected to one with original evidence preserved, invalid negative inputs and mixed classes, no substituted metric.
- Compare denominators, per-player terms, outputs, rounding/display separately; arithmetic precision and actual native Excel recalculation remain separate gates.

## B03 preparations

1. Frozen admission: use existing opening snapshot and policy resolver at preflight, inside write transaction and association. Add migrated tests for event/game/participant mismatch, stale policy or fixture revision, changed membership, missing/tampered authority, exact historical retry and explicit legacy behavior. Assert no database mutation on denial and exercise independent connections.
2. Recovery: enumerate stages partial file, staged file, committed receipt/artifact, parsing, staged output, parsed output, acceptance, association. At each transition inject process exit; restart with two workers and fenced ownership; verify idempotence, no cap or duplicate consumption, preserve ambiguous commits, and never remove referenced, foreign, symlinked or uncertain files. Include SQLite busy, permissions and cleanup failures on both platforms. Filesystem and database are not globally atomic.
3. Discord: cover receipt owner and occurrence scope, retry after receipt/association/response boundaries, incomplete/unavailable history, retry exhaustion and explicit poison-message disposition. Assert no duplicate downloads, foreign disclosure, unauthorized terminal rewrite or cursor advance past unresolved work. Real Discord acceptance is separate.
4. Do not change tiebreaker code, UI, configuration or tests; owner deferred that scope.

## Integration acceptance checklist

- [x] B03.19 acceptance integrity: a2b09398ca83e5384d68636060f2712c13c52050, run 49790833875, five jobs passed (existing receipt).
- [x] Reader + B03 consolidated offline gate: 77c49d2658c0ebfc86c42d63a9f2883e688202f1, run 49871699251, five jobs passed (existing receipt).
- [ ] B04.01 run 49877055791: await owner notification, then inspect exact head, all jobs, test logs and skips; no inference from this preparation.
- [ ] Saved policy fixture and compatibility test: target Windows/Ubuntu Node run on exact integrated commit; migration/versioned-read behavior remains unimplemented.
- [ ] Workbook-to-metric inventory: source-backed mode/scope/unit/range for each intended metric; unknowns remain blocked.
- [ ] Independent scoring vectors and rounding: execute against reference and implementation; separate Race and Grand; native Excel acceptance if needed.
- [ ] Frozen admission, cross-connection authorization, restart ownership/fencing, Discord terminal delivery and downstream score/revision: full migrated integration tests and hosted results.
- [ ] Reader/Discord installed-host and external-device acceptance, and independent final audit: separate evidence required.
- [ ] Locked source hash audit, exact branch/tree and no unintended changes; preserve old configurations and current feature holds.
