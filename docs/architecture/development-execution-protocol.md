# Development execution and evidence protocol

This operational supplement does not replace AGENTS.md, approved architecture, protocol schemas, workbook references, or the full owner-supplied workflow plan and continuation handoff. The owner authorized GitHub-based development on main in place of the inaccessible local Windows workspace, including commits and pushes. No other branch synchronization, history rewrite, host change, provider activation, release or publication is implied. Preserve the archive and all locked sources. Never publish private game fixtures or local configuration.

## Baseline and verification layers

- Anchor each batch to the exact current main commit and tree; re-read relevant instructions and permissions and inspect intervening changes. Prepare one coherent diff, update the ref only fast-forward with an expected parent, and independently fetch the resulting commit/files. Record changed paths and unchanged protected blobs. Never fabricate pipeline approval or advance a gate. The old verified_head_sha is a historical pipeline field, not a substitute for current HEAD.
- GitHub API: inspect current files, history, schemas and revisions; use commits for authorized changes, not a second local clone. Keep private uploads and owner-local untracked artifacts out of the public repository.
- GitHub Actions: execute the existing Windows/Ubuntu offline gates at the exact commit; preserve test coverage, immutable reference hashes, protocol contracts and runtime pins. Read job logs, distinguish collection/configuration defects from application failures, and record actual results including skips. An in-progress run is not a pass.
- Isolated computation: use for source-independent calculations, read-only workbook analysis, traceability and sanitized fixture analysis. Verify runtime first; a different runtime is not the target runtime. Use hosted Node 26.15.0 and Python 3.13 as already pinned by package and CI. AGENTS.md's older Node pin requires owner reconciliation; do not silently edit it. No second repository checkout.
- SQLite: use existing transaction and write queue boundaries with in-memory or explicitly isolated test DBs. Verify migrations, backup/recovery, concurrency, scoped writes and retry behavior on hosted runners, not the owner's live database.
- Excel: inspect formulas and cached values without executing macros; hash against the immutable workbook reference, compare intermediate and final outputs, fixed rounding, and race separately. Do not regenerate expected values from implementation. Macro-dependent or native Excel-only outputs require independent owner-supplied reference evidence or authorized external acceptance.
- Actual game inputs: only inspect authorized, privately provided sanitized data, never modify the game installation or commit raw replay/log files. Confirm source, arena, participant scope, mode and parser compatibility. Existing regression fixtures and synthetic contract tests support offline checks but cannot establish the full real scoreboard.
- Windows desktop and networking: verify portable logic and existing Windows runner checks first. Real File Explorer paths, installed game, local application, off-network device, Funnel and Discord acceptance remain distinct operator gates. Never run host-changing PowerShell or activate a provider from this workflow. Keep existing alternate routes preserved and gated.

## Traceability and dependency gates

Maintain a source-line crosswalk to the complete original 12-section plan and 22-section handoff, including their prerequisites, negative requirements, tests and later superseding decisions. Do not publish the private attachments. Each requirement has a source identifier, dependency batch, execution method, implementation path when known, evidence reference, status and specific remaining gate. Preserve the source hashes and exact line coverage in the owner-facing crosswalk. New discovered requirements are append-only; never silently remove one. Before closing a batch, trace upstream producers, persistence and downstream consumers; distinguish inspected implementation, historical evidence, current tests and live acceptance. Close only on verified evidence; leave unresolved requirements open and continue independent work. The final audit must account for every source requirement and check each implemented path, test and remaining gate.

| Batch | Required scope and gate |
|---|---|
| 1 | Verify HEAD, locks, runtime, pipeline, prior commit, all CI jobs and logs; resolve active test collection without touching archived DWBOT2. |
| 2 | Trace authoritative event/game/fixture/stage/revision/participant/team identity and accepted result transaction; evidence never becomes an official result on arena ID alone. |
| 3 | Integrate seven fixed tiebreakers with provenance, known zero vs unknown, no duplicate totals, manual correction compatibility and downstream standings/closeout; preserve ties. |
| 4 | Inventory all evidenced player metrics by source/mode/scope/type/unit/range and workbook formula slots, baseline and race parity; do not invent missing values. |
| 5 | Substitute raw values in workbook-defined slots, no extra scaling or invented aggregation; preserve old event policy. |
| 6 | Wire shared metric catalog, scoring/reporting/required-field distinctions, validation and all consumers. |
| 7 | Reuse questionnaire and existing fields, scoped settings, one-hour locks with server clock and stale revision checks, rulebook display independent of scoring. |
| 8 | Reader assignment, extraction, final acceptance, field-only payloads, offline receipt/idempotency, local file shortcuts, legacy compatibility and isolation. |
| 9 | Disputes, policy-prefilled evidence, accept or correct only, audit and recalculation, stale/concurrent decisions. |
| 10 | Live start, Activity source-derived state and context-specific links; no repeated prompts. |
| 11 | Manual eligible closeout and publication, consistent versioned snapshots, retain prior published revision until new revision is ready; correction and retry ordering. |
| 12 | Preserve gated alternative communications; offline Reader/Discord contract verification and authorized separate external device/Discord acceptance. |
| 13 | Full upstream/downstream and cross-platform regression, older and overlapping events, mode-specific fixtures, workbook parity, privacy, final owner acceptance. |

## Fail-closed receipts

For each batch record starting and ending full commit SHAs, exact changed paths, locked blob audit, actual commands/job IDs and results, design decisions, pending gates and next independent work. Do not treat historical approvals or results as new acceptance. The current recorded STATE_3 is authorized implementation, not a fresh STATE_5 acceptance. Report the mismatch if a locked baseline or test still expects a historical state; do not weaken assertions or silently alter approval records to make CI green.

## Initial corrective batch

At handoff commit 9434d706b32c32330e174f501a2f841b163c4e7a, both Python jobs in run 49353442645 failed during collection because archived and active modules have identical names. The archive is a frozen reference, not an active test target. The root pytest configuration excludes only archive/dwbot2 from default collection; the CI invocation and all active tests remain unchanged. Follow the new commit's actual run before calling this fixed. Source inspection also identified a historical STATE_5 assertion in the pipeline test and a date-only approval value against a date-time schema; check actual subsequent failures before remediation, preserve human approval provenance and do not unlock the schema or state record implicitly.

The prior commit implements rotated log acceptance and fixture tiebreakers; automatic ingestion is still pending. Existing replay matching considers configuration, time, map and mode, while the watcher stores evidence by arena and fixture service changes are revision-checked transactions. These are distinct identities. Before automatic writes, establish a durable scoped game-to-fixture relation and verify accepted submission, roster, revision and correction semantics; no automatic assignment from a personal log or watcher record alone.
