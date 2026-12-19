# DWBot3 | Completion and release plan

**Step 8 reconciliation.** Installed R11 completed on aecd3d6. See the Step 8 evidence reconciliation below for the final local scope and limitations. Saved workflow receipts for #144 (8fc0b2b) and #145 (0272533) each show five successful jobs. Windows and Ubuntu passed on both. [Workflow #146](https://github.com/pbrau014/dwbot3/actions/runs/50523830031) passed all five jobs for ec51b36 on codex/tunnel-communication-mode. Windows passed 1,987 Node tests with 41 skipped. Ubuntu passed 1,961 with 67 skipped. Each platform passed 12 protocol tests and 51 Python tests with 16 subtests. All six Windows Pester diagnostics passed. [Workflow #147](https://github.com/pbrau014/dwbot3/actions/runs/50526580051) passed all five jobs for d5cd57d. [protocol-contracts (windows-latest)](https://github.com/pbrau014/dwbot3/actions/runs/50526580051/job/155903466034) passed. [python-regression (windows-latest)](https://github.com/pbrau014/dwbot3/actions/runs/50526580051/job/155903466266) passed. [protocol-contracts (ubuntu-latest)](https://github.com/pbrau014/dwbot3/actions/runs/50526580051/job/155903466280) passed. [python-regression (ubuntu-latest)](https://github.com/pbrau014/dwbot3/actions/runs/50526580051/job/155903466307) passed. [windows-read-only-diagnostics](https://github.com/pbrau014/dwbot3/actions/runs/50526580051/job/155903466324) passed. Earlier results apply only to their original checkpoints.

### Step 8 local reconnect rehearsal on the working tree above ec51b36

- R11 reproduced an omission in the synchronization review. An archived event with a queued destination had no event summary. The review now shows archived events with enabled outbound targets in Discord and Hybrid modes. Approved destinations stay visible until restart. A lost settings save can be checked again without issuing a second write.
- In tests/pilot-setup-lifecycle.test.js a synthetic offline event progressed through reviewed inputs, calculation, signed distribution, lost confirmation response, close, appeal deadline and archive. One delivery audit record survived retry. Four loopback server starts reopened the same SQLite database. A destination change after approval blocked startup delivery. The obsolete approval returned HTTP 409. After fresh approval, the publication worker issued one POST to the new channel and zero to the previous one across two starts. The stored published revision matched the source.
- This used a simulated clock and intercepted Discord REST responses. It covers the local lifecycle and restart boundary. Repeat on final installed artifacts with a real network transition and live delivery before release. Keep the historical 8fc0b2b evidence separate.
- Both Readers now explain when changing folder preferences stops monitoring. The browser Reader locks the battle selection during a measurement send. The organizer and Reader tab titles are covered by serving and browser tests.

- Local results in build/receipts/Step8-ec51b36-local/verification-receipt.json include 401 Node passes, another 141 with Edge selected (overlapping suites), and 37 Python passes plus 16 subtests. These working-tree results exclude GitHub verification.

### Local checks after ec51b36

1. Both Readers can reuse a read-only folder handle by consent within a session. Arm each battle separately, review the preview and confirm before sending. No broad disk search or restart permission assumption. Clear completed inputs and retain manual selection when the picker is unavailable.
2. Rechecked the earlier aggregate sample of 306 rows across 29 battles in three modes. Nine of 13 replay candidates have complete values. HE/AP hits and damage have gaps. Keep raw XP semantics and distance units pending independent comparison. No scoring source promotion. Only extracted game measurements may leave the log reader.
3. All 19 Discord commands have definition, registration and dispatch references, including both watcher commands. Keep channel-specific permissions and prerequisites. The browser Reader now displays selected signed schedule fields in UTC. This check does not establish live delivery.
4. Local recovery tests cover retries, interrupted delivery, duplicates and session changes. Discard late folder permission results after session changes. Simulated interruption does not establish physical power-loss recovery.
5. Reviewed organizer and both Reader pages. Static checks found no duplicate IDs, unresolved references or unlabelled controls among 224, 127 and 48 controls respectively. Updated all three tab titles. Automated browser checks retain the accepted substitute scope.
6. At ec51b36 all 121 required paths exist and 112 migration scripts are tracked. Node 26.15.0 matches the runtime lock hash. Synthetic databases and settings for 0107, 0109, 0110 and 0111 match their manifests. Rebuild and verify both distributions against the final selected revision before release.
7. Local verification passed 250 selected Node tests plus 37 Python tests and 16 subtests. Evidence in build/receipts/local-ec51b36/. Verify the final revision on both platforms and retain the existing installer, live acceptance, rollback, signing and release gates. No consolidation authorized by this check.

### Ordered local follow-up and traceability

Numbers in parentheses map the 20 conversation findings. Letters identify additional observations. For every change trace input, validation, persistence, review, scoring, delivery and recovery where applicable (7). Preserve historical policies and unrelated edits, keep policy commits separate (9), reserve CI for authorized checkpoints (10), retain the 26.15.0 release exception (16) and accepted substitutes, Tailscale preference, custom HTTPS support and provider holds (2,18).

1. Preserve administrator choices for ties without installing a default metric chain (1).
2. Retire original-log actions. Check extraction, rotated logs, relay, retries, diagnostics, exports, backup and restore. Permit necessary replays and images (3,4).
3. Recover pending registrations without weakening organizer approval or confusing suggested names with identity. Check helper consent and restart recovery (5,6,E).
4. Map all 19 commands, permissions, prerequisites and Direct/Offline equivalents. Separate positive scoring from screenshot rejection and clarify references (12,13,A,B).
5. Classify 58 metrics by real source, mode, units, availability, boundaries, correction and publication. Distinguish modified workbook copies (17,C).
6. Classify all questionnaire exceptions and trace settings beyond compilation into their consumers (20).
7. Align setup, navigation, permissions and recovery text with actual modes (14).
8. Resolve or explicitly classify every original inventory entry (11).
9. Maintain one current status with evidence and remaining criteria. Preserve all 95 requirement identifiers and flag unavailable source material (8,15).
10. Preserve sanitized, reproducible evidence by candidate. Separate installed UI, isolated services, live interactions, simulations, approved substitutes and subsequent recovery from initial failures (19,D,F,G,H).

#### Command and channel coverage (P12.2)

The following is a routing inventory, not a live pass list. Discord requires a configured guild and the listed service. Participant data requires an eligible linked player where applicable. Direct uses the enrolled participant session. Offline operations are local or deferred until approved synchronization. A dash means no exact equivalent established.

| Discord command | Gate or purpose | Direct Reader | Offline organizer |
|---|---|---|---|
| /dwbot-health | Admin with database | — | Setup diagnostics |
| /dwbot-view | Viewer codes | Request approval or private invite | Defer enrollment |
| /reader-update | Signed updates | Refresh signed view | Export signed update |
| /my-score | Score status | Score history | Local results |
| /status | Live status | Current event view | Local event |
| /receipt | Latest submission | Receipt lookup | Local review |
| /my-submissions | Submission history | History pages | Submission records |
| /my-appeals | Appeal history | Appeal messages | Case review |
| /my-events | Linked events | Event-specific enrollment, no proven combined listing | Event list |
| /report-values | Participant operations | Manual report | Organizer entry |
| /correct-result | Participant operations | Review request, exact replacement parity unverified | Audited correction |
| /support-request | Participant operations | Message or appeal | Local case |
| /submit-result | Score collection | Battle report | Evidence review |
| /submit-replay | Ready watcher | Confirmed replay upload | Local intake |
| /match-status | Ready watcher | Receipt, no guaranteed watcher diagnostics | Watcher status |
| /submit-screenshot | Private evidence handler | Required image only | Evidence review |
| /standings | Published standings | Signed rankings | Local standings |
| /event-status | Event status service | Event snapshot | Event controls |
| /schedule | Schedule service | Published schedule | Schedule editor |

#### Local disposition and evidence limits

This table supplements the original trace rows. All local changes are based on 8fc0b2b, Windows, Node 26.15.0. Source tests exercise the current checkout. They do not qualify newly built binaries.

| Priority and IDs | Local evidence and disposition | Remaining acceptance boundary |
|---|---|---|
| 1 · P3.2 | tournament-policy.js preserves validated organizer rules including an empty list. Explicit historical metric policies remain readable. local-reconciliation.test.js checks both policy inputs. | No new tie mechanism. No rewriting stored results. |
| 2 · P6.2–6.6, P8.1 | Historical review is informational. Backup excludes log archives as well as original logs. reader-log-privacy and backup-plaintext tests exercise filtering, confirmation and restore. | No exhaustive claim across all diagnostics, retry, export or legacy database copies. |
| 3 · P5.1, R05 | The SQLite session store retains pending requests for the original 30-minute window. Approval and decline remove them. Names and realms suggest candidates only. The gateway tests cover re-opening, deduplication, expiry and participant denial. | No invitations stored. Native folder denial and regrant were previously exercised on c584fdd. Long-running installed permission recovery remains separate. |
| 4 · P12.2 | Private screenshot prompts identify the schedule and submission references. Missing submission ID with a game stops before the download handler. See participant-viewer-gateway-score.test.js and channel table. | No new external messages. Require a valid positive screenshot case before claiming that path. |
| 5 · P3.3, V03 | local-reconciliation.test.js checks 58 IDs against saved policy, typed claims and automatic input. 2 automatic primaries (damage, kills), 17 manual primaries after review, 8 manual non-primary, 3 supplemental, 28 restricted/context. | Per-mode real evidence, units, correction and workbook comparisons remain partial. Preserve unavailable values, never substitute zero. |
| 6 · V02, P4.1–6 | organizer-option-coverage.test.js covers 296 cases across 104 questions, 237 options and 31 screens. 246 save/reload/compile, 233 show an artifact difference, 90 visible questions reject invalid answers. Check timezone, published pages, public fields and training review flags explicitly. | No universal runtime claim. Of 27 unavailable choices, 11 discovery, 1 prizes, 13 public-view capabilities and 2 router choices. Two streaming choices hidden. Inactive cases include 3 season, 5 advancement, 7 side prizes, 5 Grand coefficients and 1 streaming. |
| 7 · R04, V04 | Organizer publication and setup text distinguishes private submissions from read-only standings, offline delivery and optional Discord. ui-serving.test.js checks the served HTML. | Browser and installer walkthroughs remain distinct. |
| 8 · R01 | INCOMPLETE_WORK.md records each category. Reward arithmetic is test-only with no score eligibility. Parser and workbook assets require external provisioning. | Preserve redistribution restrictions and exact-build provenance. |
| 9 · R01, R15 | 86 requirement rows and 9 explicit historical batch labels. Preserve all previous source IDs. This section supersedes stale planning statuses, not historical results. | A missing original handoff cannot be reconstructed from IDs alone. |
| 10 · R11, V06 | Use the sanitized record below and local test receipt. | Retest changed packaged surfaces before transferring acceptance to a later installer. |

#### Reproduction record for the local follow-up

Use Windows with normal unsynced temporary storage. A first run under OneDrive was correctly refused. The questionnaire check initially missed the public-view capability filter. It now checks both availability layers. All results below use the corrected checks. Suites overlap.

- Node 26.15.0 primary selection, 527 passed, 10 skipped, zero failed. The skips cover six retired encrypted backups, one superseded review API and three season cases.
- Additional diagnostics, support bundle, recovery, screenshot and role selection, 25 passed with zero failures.
- Python 3.15.2 project virtual environment, 27 passed with zero failures. The receipt in build/receipts/verification-receipt-local-reconciliation-8fc0b2b.json holds SHA-256 file hashes. No external tests or packaging in this follow-up.

```powershell
node --test --test-concurrency=4 --test-reporter=spec tests/local-reconciliation.test.js tests/organizer-option-coverage.test.js tests/*questionnaire*.test.js tests/settings-deadline.test.js tests/*metric*.test.js tests/reader-log-privacy.test.js tests/*scoring*bound*.test.js tests/participant-viewer-gateway-score.test.js tests/participant-viewer-command-registration.test.js tests/discord-rest-client.test.js tests/discord-submissions.test.js tests/participant-read-only-gateway.test.js tests/backup*.test.js tests/evidence-retention*.test.js tests/ui-serving.test.js tests/participant-screenshot-evidence.test.js tests/*fixture*.test.js tests/*organizer-setup*.test.js tests/*communication*.test.js tests/*reader-match*.test.js tests/*pilot-setup*.test.js tests/*watcher*.test.js tests/*discord*intake*.test.js tests/*publication-credential*.test.js tests/*synchronization*.test.js tests/*reconciliation*.test.js tests/*reader*recovery*.test.js
node --test --test-reporter=spec tests/participant-*diagnostic*.test.js tests/support-bundle.test.js tests/*offline*.test.js tests/*reader*confirmation*.test.js tests/*cross-channel*.test.js tests/*screenshot*.test.js tests/*role-access*.test.js
python -B -m pytest -q --tb=short -p no:cacheprovider tests/contracts/python tests/python/test_replay_measurement_inventory.py tests/python/test_battle_log_candidates.py
```

#### Preserved Step 8 evidence for 8fc0b2b

- Installed Windows VM checks used an isolated offline profile. The later mixed event used isolated services, two enrolled captains over Wi-Fi and cellular Funnel, and eight synthetic players. Thirty Reader reports and ten organizer timing inputs covered four nights. Do not infer that every step used a packaged GUI.
- Excel 14 recalculated separate copies extended from nine rows to ten. All 40 original and 40 corrected scores matched to the microunit. The unmodified workbook was not tested for ten-player capacity. Both Readers matched both signed revisions. Live /my-score returned 19151.253505. /standings matched all ten totals, led by Fixture Blue 1 at 19210.230211.
- Live /submit-screenshot rejected missing references. One related private attachment reached review and was deliberately rejected as unrelated evidence. It supplied no score. Earlier /receipt, /submit-replay and /match-status evidence remains attached to c584fdd.
- The initial stale close failed correctly after review changed the source. Refresh, republication, close and archive succeeded, source and publication both at 141 with zero queued. The appeal deadline was simulated. Preserve both the initial failure and recovery.
- Separate reconnect exercise used a simulated mode change with real database review and Discord delivery. Stale approval failed. Two worker passes sent once to the selected target and zero times to the excluded one. The test did not disconnect a physical cable. Retention, migration and delayed receipts were separate regressions. Lost-response retry returned one receipt but does not establish the cause of the earlier intermittent failure.
- The owner accepted emulation and an automated operator journey. These do not establish physical Android support or unaided novice usability. Local supporting records are under build/receipts/Step8-8fc0b2b, Step8-8fc0b2b-live and Step8-8fc0b2b-final. Keep raw evidence private. This summary survives without the local directories.

The organizer and participants should be able to run a single evening or four-night tournament across separate computers. Automate routine collection, validation, calculation and publication. Keep participant consent, disputed evidence, policy changes and offline publication under explicit human control.

Work in order and resume at the first unfinished task. Each step contains its own acceptance checks. For each result record status, revision or artifact hash, environment, evidence, exceptions and next action. Review means existing evidence still needs qualification. Credit verified work when the conditions match.

## 1. Main verification — passed

Use the canonical checkout and active working branch. Inspect git status, all branches, worktrees and the last 15 commits. Compare local and remote main, staged changes, the active workflow, pipeline permissions and recent acceptance records. Read the repository charter, execution and PowerShell rules and earlier batch closeouts. Preserve unrelated edits, locked files, credentials, game inputs and historical evidence. Keep archive/dwbot2 read-only. Avoid switching branches with pending edits or editing main directly. Continue authorized work through checkpoints, observing applicable approval gates.


[Workflow #142](https://github.com/pbrau014/dwbot3/actions/runs/50412511752) passed on main, attempt 1. The local receipt is .tmp-test-db/offline-closeout/workflow-142.json. The starting working branch was codex/tunnel-communication-mode. Its tracked edit enabled the local master plan in .gitignore. Existing untracked plans, reports, patches, engineering kit and build outputs were preserved. The pipeline header records an older branch and SHA. The active state is STATE_3.

- [x] Main advanced from 35d5a5e to 9f9fb95ac9e8eefa2debeb1dbd794349a9db493c. Branch run 141 passed five jobs.
- [x] All five jobs verified from logs at the same SHA. Windows Node passed 1,919 and skipped 43. Ubuntu Node passed 1,896 and skipped 66. Both had zero failures or cancellations. Python passed 46 tests and 16 subtests per platform. Windows diagnostics passed six. Keep platform, signing and installed-only skips in scope for artifact verification.

### Baseline and permissions

| ID | Acceptance task | Status |
|---|---|---|
| P1.1 | Verify the DWBot 3 checkout, main commit, working tree, and applicable pipeline permissions. Record tracked and unrelated local changes before editing. Preserve the untracked ingestion guide and engineering kit. | Passed · #142 and Git readback |
| P1.2 | Use DWBot 2 as a read-only comparison reference where needed. Preserve the World of Warships installation, including res_mods, replays, and logs. Read game inputs in place. Leave OCR outside this work. Store DWBot's own runtime data in its configured application data locations. | Preserved · read-only game and archive inputs |
| P1.3 | Distinguish existing behavior, proposed changes, and verified results. Existing Reader capabilities include enrollment, results views, separate replay upload and manual review flows, and reconnect code. A unified reviewed submission of extracted fields is planned. Preserve unrelated entry points and older saved events. | Local match confirmation verified through browser and installed-helper loopback. Live delivery and independent operation remain open. |
| P1.4 | Follow the current pipeline permission mode when work resumes. Keep settings changes, fixture use, live tests, and external publishing within the scope authorized for that phase. | Local changes authorized · separate publication gates |

## 2. Reconcile scope and evidence

Cover the organizer, Reader, helper and Discord in the same control inventory. Include /dwbot-health, /my-events, /my-submissions, /my-score, /my-appeals, /schedule, /status, /standings, /submit-result, /submit-replay, /submit-screenshot, /report-values, /correct-result, /reader-update and /support-request. Include /dwbot-view, /match-status, /receipt, /event-status and any other registered or conditional commands. Check handlers and advertised availability against configuration. Preserve the option to resume from the latest receipt. Correct related defects within scope, follow each effect upstream and downstream and add regression coverage.


For each control verify the handler, permissions, input, persistence and visible result in empty, loading, offline, error, retry and closed-event states. Preserve valid appeal windows.

- [ ] Reconcile the original phased requirements, communication features, functional inventory, audit results, owner decisions and release gates. Carry forward omissions and conflicts. Verify older pipeline metadata against Git.
- [ ] Track source ID, step, status, dependency, revision or artifact hash, environment, receipt and remaining criterion. Merge matching outcomes only under equivalent conditions. For each change trace permissions, validation, storage, consumers, retries and upgrades. Verify regressions at both ends.

### Fields and actions

| ID | Acceptance task | Status |
|---|---|---|
| P2.1 | Inventory every field and action in the 31 questionnaire sections, admin install and tournament setup, admin tabs, Reader screens, and Discord commands. For each, record its purpose, owner scope, editor permissions, valid values, validation, save path, consumers, and operation prerequisites. | Inventory captured · runtime verification continues |
| P2.2 | Trace each answer from its existing setup control through validation, storage, and actual runtime use before proposing another control. Mark each item as reused, needing wiring, needing a decision, or unverified. A questionnaire question alone does not prove enforcement. | Partial · setup.json maps question references |
| P2.3 | Use one saved value at the correct tournament, evening, match, or participant scope. Reuse it everywhere it represents the same fact. Use saved records and server rules to populate valid choices. Save stable IDs and display readable names. Prefill a clear choice. Offer a dropdown or searchable list for multiple eligible choices, checkboxes for permitted multi-selects, typed inputs for dates and numbers, file pickers for files, and brief free text for explanations. | Partial · primary and required metrics, document selection |
| P2.4 | Apply that rule to actions too. Prefill the tournament, match, and field when opening a follow-up. Display only actions available for the current state and permissions. Explain a blocker when no choice is available. Keep routine work to the existing Save or Accept and Send action. | Partial · setup navigation and disabled Discord |
| P2.5 | Validate permissions, option eligibility, settings locks, and readiness on the server at submission time. Use the saved revision to update connected views and avoid stale writes. Show Saved only after persistence and distinguish Queued from Received. Preserve drafts during refresh and reconnect. Prompt for a choice only if a material change affects the draft or an eligible choice is ambiguous. | Partial · version checks and deadline enforcement |
| P2.6 | Test each handoff with one choice, several choices, no eligible choice, changes, clearing, stale forms, reconnect, and overlapping tournaments as applicable. Treat zero as a value and missing as unknown. Record unresolved save paths and valid-value questions for development rather than inventing choices. | Partial · cleared fields, mode switches, zero and stale schedules |

### Completion checks

| ID | Coverage | Acceptance criterion | Status |
|---|---|---|---|
| R01 | Traceability | Map all source items, owner decisions, holds and prior findings to outcomes. Reconcile omissions and conflicts. | 65 source clauses matched · missing original handoff still unverified |
| R15 | Plan persistence | Include this plan in the next authorized commit. Verify remote contents and recovery of links and evidence index from Git. | Plan tracked at 77e4031. Follow-up edits local. Verify remote recovery separately. |
| V01 | Feature access | Inventory all intended features by role and entry point. Reach each through its normal UI and verify its result. | Local inventory · live coverage pending |
| V02 | Option enforcement | Trace every option across 31 questionnaire sections and other settings through validation, save, reload, scope and downstream behavior. | 104 questions and 237 options. 246 of 296 cases saved, reloaded and compiled. 27 unavailable, 2 hidden, 21 outside active paths. 90 reachable questions rejected invalid answers. Runtime coverage partial. |

## 3. Tournament and evidence — B03–B12, C–E

Make exception queues actionable without blocking unrelated participants. Preserve existing scores, frozen rules and identities on upgrade. Never inventory, open, transmit or delete previously stored original logs. Keep legacy scoring pending until the organizer approves the measurement-only policy change and the decision is recorded. Verify backup and restore around migrations.


Test the 48-hour cleanup boundary through Nights 3 and 4, including retained measurements, unresolved appeals, audit history and finals seeding. Exercise SQLite contention, close during upload and concurrent Reader and Discord writes. Match participant, event, frozen game and content hash. Exact duplicates return the original receipt. Conflicts await review. Protect finalized state. Trace migration 0092 onward, require an audited organizer decision for legacy evidence rules and keep only affected scoring pending. Leave historical original logs untouched.

- [ ] B03–B07. Reconcile ownership, fencing, restart, frozen assignment and historical retry with all 58 metrics, workbook boundaries, historical policy and scoring hashes, raw metric substitution, shared consumers, questionnaire, settings and rulebook locking. Distinguish synthetic and historical evidence.
- [ ] B08–B10. Trace assignment, review, disputes, appeal pagination, activity, corrections, recalculation and standings. Keep ties organizer-managed.
- [ ] B11–B12. Check closeout, publication revisions, messaging and delivery recovery. Verify Discord command availability, watcher readiness, stale command pruning, inbound webhook and Gateway intake. Outbound replay forwarding stays on hold.
- [ ] Keep python.log local. Send only confirmed allowed game measurements, exclude personal, account and machine data, ignore old original logs and reject raw retries. Cross-check and review before scoring. Allow full replays for parser needs and required images. Preserve holds on OCR and replay-derived scoring.

### Workbook and metric parity

| ID | Acceptance task | Status |
|---|---|---|
| P3.1 | Use test27xlsm_race-corrected_2026-11-09.xlsm as the baseline for ALL scoring. The supplied original is at C:\Users\boo_t\OneDrive\Desktop\desktop\wip\ofri and yolo\test27xlsm_race-corrected_2026-11-09.xlsm. Preserve the workbook. Inspect formulas, inputs, intermediate results, rounding, and totals before adapting the scorer. Identify any macro-dependent outputs and verify them through an authorized method. Do not run macros just to inspect the workbook. | Passed · identical original, Manual_Rules and reference hashes |
| P3.2 | Capture workbook examples and compare the existing scorer before editing. The tournament admin handles tied standings using existing controls. | Passed locally · static source parity and boundary tests |
| P3.3 | Inventory every player-measured metric actually available from replay or log across modes. Verify the expected breadth of at least 40 without assuming any exact count. Record stable ID, source, units, type, valid values, availability, and player or team scope. Combine matching definitions from both sources and avoid counting one measurement twice. | Measured availability across 306 anonymized rows from 29 completed battles. XP fields and unsupported aliases remain distinct. Training Room and additional scoring source approvals are open. |
| P3.4 | Use that catalog for the admin's required-statistics checklist and scoring-metric checklist. Allow the admin to uncheck damage, kills, or both and select other verified metrics. Preserve the saved scoring settings and labels for each selected input. | Both organizers save eligible choices and required metrics. Local Reader accepted Damage plus Kills and the Spotting Damage substitute. Additional live combinations remain. |
| P3.5 | Pass the selected metric's raw measured value into the corresponding input of the same workbook scoring equation used for kills or damage. The substitution introduces no rescaling or conversion. Race alone keeps its separate workbook calculation. Show the actual selected metric and unit in the Reader, admin results, standings, and reports. | Raw values exercised in both standard equations and both Grand slots, with an unchanged Race. Label checks cover 361 Grand input pairs. Published reports remain under review. |
| P3.6 | Verify workbook parity for the original inputs, damage replaced, kills replaced, and both replaced. Use a replacement statistic that actually exists in the selected replay or matched log. Compare intermediate and final values, rounding, zero versus missing, duplicate source values, and recalculation after corrections. | Excel 14 matched 128 formula comparisons and all 8 stored scores for a completed four-player Brawl and one synthetic correction. Locked workbook hash unchanged. |

### Tournament and evening settings

| ID | Acceptance task | Status |
|---|---|---|
| P4.1 | Trace existing install and tournament setup paths for event shape, phases, duration, calendar, registration, format, team rules, map pool, ship eligibility, required statistics, scoring, advancement, and publication. Preserve saved profiles and older tournaments. | Partial · setup and saved-profile tests |
| P4.2 | Put event-wide options in Tournament Settings. Offer Pilot Event and Full Season as rulebook choices. Changing the rulebook changes the displayed document. Keep scoring governed by the workbook and saved scoring configuration. | Display and selection passed locally · authoritative scoring unchanged |
| P4.3 | Put evening schedule, map, assigned teams, lineup, and night-specific options in Evening Settings. Reuse current scheduling and assignment controls. The planned admin workflow has no per-game rules editor. Audit legacy occurrence overrides and preserve applicable existing event behavior while migrating toward the planned scope. | Per-evening map, mode, measurements and schedule tested. Retained legacy overrides. Verify team lineup handoffs with the Reader. |
| P4.4 | Use the same schedule and team records for Evening Settings, Live Tournament Controls, and Reader assignments. Trace prize, stream, eligibility, and Discord questions through runtime before adding any duplicate controls. | Schedule, mode and map use the activated games. Broader prize, eligibility, stream and Discord tracing pending. |
| P4.5 | Lock Tournament Settings one hour before the tournament's first scheduled match. Lock Evening Settings one hour before that evening's first scheduled match. Display the exact lock time beside the schedule. Preview the resulting deadline before saving a schedule change and warn if it would lock immediately. | Local browser and transaction checks passed. Coefficient preview works before play without synthetic score projections. |
| P4.6 | Enforce the deadline server-side, including already-open forms. Keep the settings each match was scored under available for audit. Preserve live result and correction actions after settings lock. Test boundary times, rescheduling, and stale forms. | Deadline, recheck, stale reschedule, correction and publication regressions passed locally. Verify installed build separately. |

### Post-match extraction

| ID | Acceptance task | Status |
|---|---|---|
| P6.1 | Keep processing per battle and after play. Separate MATCH_ENDED from FINAL_RESULTS_AVAILABLE. A battle-end log signal starts waiting. A results-received signal can trigger another check, but confirm results exist in the matched replay before treating them as final. | Bounded replay polling and late result handling passed locally. End signal alone never confirms results. |
| P6.2 | Match the stable, non-empty replay to the battle. Retry bounded pending reads, handling a client restart, incomplete replay, late results, and rotated logs. Use the same game-mode-independent flow and record field availability by mode. Absence of final results can leave a partial result. | Watcher recovery passed locally. Installed restart and rotated-file monitoring remain to qualify. |
| P6.3 | Use the December 13, 8:10 p.m. Sibir Clan Battle on Britain as the first real regression case. The replay header contains 14 participants. The matching record is in profile/python_1.log, with arena ID 2092681662513669. Its personal results show 61,718 damage and one ship sunk. The full scoreboard was not verified. | Real personal measurements verified · replay header still historical |
| P6.4 | Reproduce both Reader failures separately. The former extractor required the filename python.log. The local Reader now accepts python.log and numbered python_N.log copies. Presenting the rotated bytes in memory under that accepted name still returned no value for damage or kills. Trace the exact result-entry rejection and verify the fix against the known values and against a different arena in the same log. | Passed · both historical failures reproduced and current extractor verified |
| P6.5 | Use a working build-compatible replay runtime to verify both teams’ rows. Inventory what is actually available across modes, including Training Room when a real fixture is available. Keep the earlier completed Brawl result as historical evidence. Use real opposing captain submissions to verify merge behavior. A single player's log fallback cannot establish a full scoreboard. | Corrected count for 31 inputs. 29 distinct completed battles (14 Brawl, 4 PvP, 11 Clan), one duplicate and one file without final results. No Training Room or real opposing perspective fixture. |
| P6.6 | Read the replay and current or rotated logs locally. Keep only needed extracted fields for the planned submission. Label their origin and preserve missing values. Treat a local-only metric as local to that player. Keep OCR outside the extraction and evidence workflow. | Local-only extraction verified · physical client pending |

### Disputes and evidence

| ID | Acceptance task | Status |
|---|---|---|
| P9.1 | Resolve conflicting submissions automatically only when verified game results settle the conflict. Otherwise hold the result provisional and create one Activity item showing the disputed field, competing values, submitters, and sources. | Same-battle conflicts block scoring and expose competing sources locally. Automatic scoring from unqualified sources remains on hold. |
| P9.2 | When evidence is needed, reuse the existing event evidence policy to prefill the appropriate screenshot request. The setup catalog includes Personal Score, Team Score, Detailed Report, and Credits and XP. Trace the precise policy to the existing claim review and preserve authorized access. Review the image as evidence without OCR. | Local policy mapping and scoped Reader evidence follow-up passed. Live delivery pending. |
| P9.3 | Offer two resolution actions: accept a submitted value or enter a corrected value. Remove the earlier Void for remake proposal. Prefill the disputed field, use its valid control, and collect one brief free-text correction reason when the admin enters a correction. | Browser accepted a submitted value and a typed correction including zero. No remake action. |
| P9.4 | Preserve original claims and evidence. Audit the old and new values, admin, time, and reason. Recalculate affected scores and standings and update affected reports. Check that simultaneous or stale actions cannot resolve the same dispute twice. | Atomic evidence and score update, rollback, stale submission and revised standings tested locally. |

### Evening activity

| ID | Acceptance task | Status |
|---|---|---|
| P10.1 | Before play, show the schedule, assigned teams, and Reader gateway status from the current saved event and evening. At scheduled start, show Live Tournament Controls automatically. Use actual match status for play and result progress so late or unplayed matches remain pending. | Local Activity schedule and live view implemented. Confirm live gateway state separately. |
| P10.2 | Add Activity as the central queue, with Action required and Waiting on participant. Pull setup blockers, missing assignments, scheduling issues, disputes, evidence follow-ups, and actionable host connection failures from their source records. Display routine retries and reconnects as status. | Activity reads saved issues and readiness on demand. Additional live failure cases pending. |
| P10.3 | Link each actionable item directly to the correct event, evening, match, tab, and field or control. Focus the target and explain the requested action beside it. Carry its context into any follow-up form. | Activity navigation wired. Comprehensive destination and focus audit pending. |
| P10.4 | Check whether the item still applies on open and before saving. If already resolved, say so, refresh Activity, and clear the stale prompt. Clear the queue item when its source issue is resolved. Deduplicate repeat updates and handle simultaneous users safely. | Local HTTP tests include stale decisions and approval refresh. Multiple-device checks pending. |
| P10.5 | Add Open Replay Archive to the local admin view. Open the configured archive folder in File Explorer. Use it for archives already held by DWBot. Verify behavior with a populated archive and with a missing configured path. | Populated and missing archive paths verified with an injected opener. Installed Explorer remains to test. |

### Closeout and publication

| ID | Acceptance task | Status |
|---|---|---|
| P11.1 | Show outstanding items first, then the evening summary. Use the workbook scoring rules to identify what actually blocks standings. Missing optional values do not block closeout. Link blockers to the relevant controls. | Activity exposes blockers ahead of evening decisions. Synthetic multi-night regression passed. |
| P11.2 | Render Finish Evening only when play is over and required scoring inputs and match results are resolved sufficiently for calculation. Require the admin to click it. Recheck readiness on the server when clicked. | Explicit revision-checked action and four-evening exercise passed locally. |
| P11.3 | After the final evening closes and all required evenings and final standings are ready, render Publish Final Results. Require the admin to click it. Recheck readiness on the server. Keep unpublished standings and admin actions out of participant responses. | Private preview, final approval, stale and duplicate controls tested locally. Live delivery pending. |
| P11.4 | Give the organizer a read-only view of final standings and dispute decisions. Publish to the authorized Reader audience and configured event Discord destination. Verify a multi-evening tournament and a correction that affects a published report. | Four-night correction and republication exercised with signed Reader output and simulated Discord. Verify live destinations separately. |

### Completion checks

| ID | Coverage | Acceptance criterion | Status |
|---|---|---|---|
| R04 | Organizer usability | Exercise every screen, button, navigation and validation path through setup, Activity, disputes and closeout. Record dead ends. | In progress · setup browser exercised in both formats |
| V03 | Metric coverage | For each of 58 entries record permitted source, collection, review, scoring or restriction, boundary tests and workbook result. Flag any selectable metric lacking a usable path. | Inventory and per-metric policy checks recorded · real source coverage partial |

## 4. Communication and Reader — A–F, B08 and B12

Preserve functioning connections during upgrades. Detect Hybrid, Direct, Discord or Offline from configuration. Offer Hybrid where appropriate on new installs and support Offline when neither channel exists. Keep Cloudflare and WARP on hold. Never expose admin controls, settings or local paths through participant routes. Keep raw log content out of every transmission, including Discord fallback. Reject raw imports. Display permitted measurements and attachments before consent. Test reconnect and queued work across nights, including host and helper restarts.


Test switching devices, clearing storage and moving from browser to helper across nights with a single roster identity and cumulative score. Verify typed metrics on both machines, explicit confirmation of the battle, values and attachments, and retries limited to that payload. Keep saved mode during outages. Require a participant choice for Discord fallback and organizer selection and confirmation for offline publications. Check UTC storage and local/event display across time zones, active game-file locks, path and newline differences, and browser fallback.

- [ ] Check Discord, Direct, Hybrid and Offline transitions, first run, upgrade detection, restart, background workers, optional fallback, reviewed synchronization, duplicates and conflicting originals.
- [ ] Verify one-use invitation and registration, automatic matching with organizer approval, routes, expiry and revocation. Use Tailscale Funnel for live testing. Preserve custom HTTPS configuration support and the Cloudflare hold.
- [ ] Cover browser and optional helper detection, confirmation, interrupted transfers, history pagination, messaging, manual alternatives, navigation and recovery guidance. Distinguish installed reconnect from hosted reload requiring a fresh code. Record browser and OS separately.

### Enrollment and isolation

| ID | Acceptance task | Status |
|---|---|---|
| P5.1 | Reuse event packages, invitations, saved profiles, device enrollment and management, and the bundled Reader runtime. Reuse the direct connection, recovery, and delivery facilities where they meet the planned behavior. | Existing enrollment and installed Reader reused. Gateway browser and helper tests reached one calculated game on loopback. |
| P5.2 | Use Tailscale Funnel as the active remote connection route. The admin host runs Funnel and uses one HTTPS gateway address. Participants enroll in DWBot and do not need a Tailscale account. Verify the endpoint at setup and when it changes or fails. Keep Cloudflare Tunnel and direct HTTPS with router port forwarding on hold. | Tailscale Funnel remains the active provider. Earlier acceptance is historical. Repeat with this candidate in Step 8. |
| P5.3 | Authorize the enrolled device for its event and participant scope on each relevant operation. Keep public routes limited to the intended Reader gateway. Keep private admin controls and unpublished standings out of participant payloads. | Fresh sessions checked before, during and after report writes. Wrong scope, missing authorization and revoked access exercised locally. Broader route audit continues. |
| P5.4 | Push authorized updates while connected and catch up after reconnect. Keep the last verified view during outages. Use separate event scopes for enrollment, schedules, submissions, results, Activity, and Discord destinations. Shared disk storage must not blur those boundaries. | Two simultaneous events, three local sessions, matching roster and retry key, independent revocation and receipt isolation passed. Repeat on separate devices. |
| P5.5 | Preserve selected matches and drafts across refresh or reconnect. If an assignment changes during review, show the change and require confirmation of the affected match before sending. | Scope-bound local drafts persist across reopening. Stale assignments and edits require confirmation. Test a change during a live game. |
| P5.6 | Verify from a separate participant PC on another network. Check enrollment, update delivery, reconnect and catch-up, queued delivery, and isolation across two overlapping events. The historical host-side Funnel test does not substitute for this separate-device test. | Open · physical off-network participant computer required. A VM on cellular is separate evidence. |

### Match assignment

| ID | Acceptance task | Status |
|---|---|---|
| P7.1 | Show the next eligible scheduled match, tournament, start time, teams, and map from saved assignments. Before play, show readiness without prompting for a submission. | Scheduled times, map, mode and team come from saved games. A pre-start test suppresses entry. Live queue check pending. |
| P7.2 | After play, distinguish Waiting for replay from Waiting for final results. Retry automatically. When required action remains, explain the issue and open the relevant file picker, assignment selector, or missing input. | Replay and final-results waiting states wired. Bounded retries verified. Missing-results file excluded from scoring. |
| P7.3 | Add Open Game File Locations on the participant PC. Resolve the configured replay folder and the folder containing the game log and open them in File Explorer. Offer a file picker and clear guidance when a path is unavailable. | Installed Reader local command, access checks, partial path fallback and browser guidance tested. Physical Explorer action pending. |
| P7.4 | Match the battle against the event, participant, and scheduled match. Use arena ID when available and corroborate with roster, map, and time. Automatically select a consistent match. Ask the participant to choose only among their eligible matches if several fit. Escalate conflicting or unresolved assignments. | Roster, schedule revision, required evidence and battle reference checked inside the write transaction. Overlapping-game UI and real opposing fixtures pending. |
| P7.5 | Preserve the event and scheduled match boundary when merging opposing captain submissions by arena ID. Update the same result and report rather than creating a second match result. | Local opposing captain reports normalize to one scheduled game. Different arena rejected. Real opposing replays pending. |

### Confirmation and delivery

| ID | Acceptance task | Status |
|---|---|---|
| P8.1 | Use the saved tournament requirements and scoring selections. Prefill verified fields and show their source. If a required metric is still missing after checking replay and log, let the participant enter a validated value with the metric's unit before sending. Mark it participant-entered. Routine valid manual entries use the same scoring path and proceed without per-match admin approval. | Saved requirements, participant entries, verified field rules, a confirmed zero and the Discord status follow-up passed locally. Organizer review still required for mandatory evidence and disputes. |
| P8.2 | Offer Win, Loss, or Draw from the submitting team's perspective. Prefill a verified outcome where available and let the participant review it. Normalize opposing perspectives before comparing submissions. One team's Win and the other team's Loss agree. | Opposite Win and Loss agree. Contradictions hold scoring. Organizer decisions and checked prefill for a reviewed result and verified zero passed locally. Live checks pending. |
| P8.3 | Show one final screen containing the event, match, exact values, and any remaining corrections. Preserve original extracted values when the participant corrects a draft. Require one Accept and Send after validation. Keep the draft local up to that point. | Local Chrome test covered preview, edit to zero, original numeric values, no premature write and one acceptance in both Reader variants. |
| P8.4 | Send only accepted match fields and needed routing and provenance metadata. Keep logs local. Allow a confirmed complete replay when the parser needs it. Treat any separately authorized screenshot as evidence under the event policy. | Confirmed fields reached the local endpoint. A request with an extra log field was refused. Real Brawl measurements supplied without attachments. Live capture pending. |
| P8.5 | Show a match-scoped receipt after delivery. Distinguish Saved on this PC, Received, and Action needed. Keep the last confirmed state when the Reader reopens. | Scope-bound draft and receipt storage tested. A missing screenshot, held decision or replay review returns action needed. |
| P8.6 | Queue accepted submissions when offline and retry with the same submission identity. If a queued item can safely be canceled before delivery, let the participant reopen the draft and accept it again. Reconcile uncertain delivery before allowing a replacement. Use the correction workflow after receipt. | Offline cancellation, reopened draft, dropped receipts, automatic and manual reconciliation passed. Exactly one submission per captain. Extended interruption pending. |
| P8.7 | For follow-ups, prefill the event, match, disputed field, and evidence type where known. Deep-link to the requested input, check that the request still applies, and clear it when fulfilled. | Both Reader variants rejected a stale screenshot request before file selection in Chrome and Edge. |

### Completion checks

| ID | Coverage | Acceptance criterion | Status |
|---|---|---|---|
| R05 | Participant usability | Observe a first-time participant joining, choosing a match, confirming evidence, checking receipt and recovering without coaching. | Local automated Chrome exercises enrollment to receipt. Owner accepted the automated substitute. No unaided human observation claimed. |
| R08 | Discord resilience | Simulate rate limits, revoked credentials, lost permissions, deleted channels and reconnect. Verify actionable status, safe retries and single delivery. | Simulated 401, 403, 404, 429, interrupted delivery, receipt-only recovery and reconnect passed. Live authorization remains separate. |
| V04 | Error recovery | Inventory user-facing errors across all steps. Verify clear corrective action, preserved work and safe retry or escalation for each. | Review |

## 5. Release inputs and regression — B13

The owner reserved all further GitHub workflows for the end of the plan. Keep interim fixes and verification local. At the final checkpoint, verify the reviewed commit on both platforms before approving release.

[Workflow #143](https://github.com/pbrau014/dwbot3/actions/runs/50434608687) failed on 54318fc. Windows diagnostics passed. Windows Node had 1,969 passes, one failure and 41 skips. Ubuntu Node had 1,943 passes, one failure and 67 skips. Both Python jobs had 49 passes, one failure and 16 passing subtests.

Both Node jobs selected the wrong open draft when two tournaments shared a timestamp. The deterministic regression in tests/reader-match-reports.test.js reproduced the failure with reverse-sorted IDs. The local fix uses insertion order for equal timestamps. Both Python jobs rejected the approval timestamp field. The local correction preserves the timestamp and uses the existing schema. Run the project Python tests after editing approval records and before the final push.

Local release input checks matched both archive pins against the staging manifest, all four wheel records, and the parser requirements hash. The 52 Node lock entries include integrity values and the root dependency declarations match. Keep restricted game data external. Distribution rights and independent audits remain open.

Run focused Node and project-local Python regressions followed by the full applicable Node and pytest suites. Cover synthetic multi-battle data, malformed inputs, permission boundaries, simultaneous channels and one-night and four-night simulations. Test Windows, macOS, Linux and zero-install browser behavior, including line endings and path handling. Identify unavailable environments explicitly. Verify plain-language diagnostics for connectivity, queue depth and recovery.


Use isolated fixtures to verify participant and event boundaries for every exposed route, including receipts, corrections, support and appeals. Verify administrative isolation, input limits and path handling. Use synthetic markers to check uploads, queues, failures, diagnostics, exports and backups for leakage. Cover malformed inputs, multi-battle privacy and both tournament durations with automated regression tests. Measure disk headroom, handles, CPU, backlog and long-run behavior. Record actual OS coverage for Windows, Linux, macOS and browser-only devices.

- [x] The owner approved Node 26.15.0 for this release on 2026-12-19 UTC. This matches .nvmrc, package.json, the Windows runtime lock, the packaged Reader and CI. The locked charter remains at 26.13.1. This release decision does not change the charter or authorize further version changes.
- [ ] Verify Python, runtime and dependency locks, external data rights and provenance.
- [ ] Reconcile independent security and locked-source audits, skips and negative cases. Run focused tests and authorized Windows and Ubuntu CI for changes.

### Integrated regression

| ID | Acceptance task | Status |
|---|---|---|
| P12.1 | Trace settings upstream to downstream, from setup through schedule, Reader requirements, validation, scorer, dispute, closeout, and publication. Verify older saved tournaments and the same scope and permissions on every consumer. | Local setup to scoring tests use frozen rosters, both match formats and typed receipts. Full release artifact verification pending. |
| P12.2 | Reconcile Discord commands, including submit-replay and match-status. Review which commands to retain or adjust against the same event, match, evidence, and publication rules. Check command registration and live server behavior as a distinct authorized test. | 19 command registrations and handler references matched. Local gateway and readiness regressions exercised. See the channel inventory and Step 8 scope. Complete live registration on the changed build remains unverified. |
| P12.3 | Start implementation verification with one actual completed match using a local test endpoint and Discord disconnected. Check what prefills, what can be corrected, the exact accepted payload, and that the source files are not included. Verify the workbook outputs and a complete evening closeout. | Passed locally. Ring Brawl, build 13699633. Four anonymous slots, one matching local measurement pair (19882 damage, 0 kills), duplicate retry, simulated +1 correction and evening closeout. Excel matched 8 of 8 stored values. Discord disconnected. |
| P12.4 | Continue with late results, missing replay, log rotation, missing required metrics, zero, stale assignments, offline retry, receipt recovery, simultaneous corrections, evidence requests, resolving a dispute, overlapping events, and publication. Test representative battle modes and keep existing supported modes working. | Browser and helper lost-response recovery, correction, zero, pending replay, stale decisions and two screenshot scopes covered locally. |
| P12.5 | Run the off-network Funnel check from a separate participant device and capture actual results. Verify push, reconnect and catch-up, audience isolation, and final publication. Record failures and pending checks accurately. | Review |
| P12.6 | Close each implemented batch with the exact changes, applicable automated tests and real checks, and remaining gates. | Review |

### Completion checks

| ID | Coverage | Acceptance criterion | Status |
|---|---|---|---|
| R06 | Capacity | Define supported load and latency targets before testing. Measure larger rosters, simultaneous submissions, publication delay and extended operation. Check totals and lost or repeated work. | Local 24 simultaneous reports and 24 retries with 600 reads over 10 minutes. 24 scores, 247 ms p95 submission against 3 seconds, 100 ms standings against 5 seconds. Off-network load unverified. |
| R09 | Privacy lifecycle | Verify data minimization, retention, deletion, export and diagnostic redaction across devices, queues, archives and backups. | Historical logs excluded from retention and backup, legacy replay packages isolated in place. 31 disk and IndexedDB recovery checks passed. Installed privacy review pending. |
| V05 | Regression history | Link every resolved defect to a reproducer and passing regression on the affected path. Investigate skips and reopened issues. | Review |

## 6. Final packages and fresh installation — B14–B15

Check install and uninstall behavior, startup settings, disk headroom and reset. Rehearse the actual normal wizard and repeat the launcher timing check. The unsigned candidate previously returned HTTP 200 despite a startup warning. Record time to readiness and visible outcome.


Run development acceptance in DWBOT-Win11-Clean on the latest applicable package. Rebuild when fixes change the artifact. Record development and signed-release results separately. Check health guidance, sleep/wake, automatic startup and clean reset. Verify game-file compatibility without redistributing restricted build data.

- [ ] Verify release SHA, schema, signed installer, publisher, timestamp, embedded scripts, Reader archive contents, manifests and SHA-256 sidecars. Exclude credentials and restricted data.
- [ ] Test normal clean Windows 11 wizard, Smart App Control, automatic startup, restart and shutdown. Compare launcher warning with actual readiness. Verify missing-data guidance, permitted local provisioning, catalog readiness and Bremen parsing.

### Completion checks

| ID | Coverage | Acceptance criterion | Status |
|---|---|---|---|
| R07 | Game compatibility | Exercise supported, updated and unknown game builds. Verify unsupported inputs stop safely and documented data refresh restores parsing. | Pinned build 13699633. Offline qualification of 31 inputs yielded 29 distinct completed battles, one duplicate, one without results and zero parser errors. Unknown build and bad-pin checks local. Installed refresh pending. |
| R10 | Windows conditions | Exercise sleep, hibernation, network switches, firewall denial and interrupted shutdown. Verify recovery, single workers and pending work. | Planned |

## 7. Signed upgrade and rollback — B14–B15

The prior unsigned rehearsal preserved 108 tables for 0109 and 104 for 0107. Compare the release results independently. Include the immediately preceding schema if the target moves beyond 0110. Use disposable copies for destructive fault simulations.


Test previous-to-current migration and both named historical fixtures. Preserve the startup-initialized baseline, legacy configuration, evidence decisions and queued work. Verify prior executable startup on restored data. Treat a clean replacement computer as an additional recovery case.

- [ ] Run isolated populated 0109 and 0107 profiles. Start and stop prior version before baseline capture to include Offline initialization. Preserve legacy data and backups.
- [ ] Verify automatic migration backup, upgrade, restart, keep-data uninstall and reinstall. Capture prior, backup, upgraded, restarted, retained and restored closed snapshots using the communication upgrade verifier. Reassess if schema changes from 0110.
- [ ] Match restored bytes to backup before boot. Launch prior executable and verify health, all application tables, foreign keys, integrity, artifacts and pending deliveries.

### Completion checks

| ID | Coverage | Acceptance criterion | Status |
|---|---|---|---|
| R02 | Database resilience | On disposable copies simulate corruption, interrupted migration, disk exhaustion and shutdown. Verify detection, intact backup and consistent recovery. | Local 0092, 0107, 0109, 0110 and 0111 upgrades checked. Disposable full-volume, corrupt copy, interrupted 0112 and restore tests passed. Installed checks pending. |
| R03 | Disaster recovery | Restore onto a different clean computer. Verify history, settings, artifacts, permissions, credential re-enrollment and queued delivery integrity. | Planned |

## 8. Integrated live acceptance — B08–B15, A–F

**Local Step 8 checkpoint · d5cd57d → bb6e57a**

- d5cd57d passed the isolated clean install, first launch, offline scoring, restart, keep-data uninstall, reinstall and 0107/0109/0110 upgrade and rollback. The 0111 check covered data restoration only. The interactive wizard timed out and restored the original shortcuts and registration. Edge queued a confirmed report but failed to retry while Windows reported offline.
- bb6e57a allows an explicit delivery check over a reachable route while automatic retries still respect offline status. The regression reproduced the failure before the fix. All 19 focused tests and the rebuilt Chrome and Edge loopback runs passed. Local receipts are under `build/receipts/Step8-d5cd57d/local.json` and `build/receipts/Step8-bb6e57a/local.json`.
- bb6e57a passed the isolated Windows wizard and Edge retest. Setup could not confirm startup before the launcher exited. The installed organizer opened automatically and its independent loopback health check passed. Original shortcuts and registration were restored. Edge verified the standalone archive and files, then both Readers recovered lost responses and confirmed two perspectives into one scored game (1 passed, 0 failed, 0 skipped). The guest network was disconnected throughout.
- Workflow #147 covers d5cd57d only. The subsequent commits remain local.

**Step 8 acceptance · aecd3d6**

- Windows setup now checks the detached child’s PID, exact start time and executable path. All 28 focused Windows tests and 48 additional Reader, gateway and lifecycle tests passed. The clean unsigned VM install reported PROCESS_RUNNING, passed independent loopback health and restored the original shortcuts and registration. Edge passed the hosted and standalone Reader test offline.
- Two Readers used separate Wi-Fi and USB cellular connections through temporary loopback proxies and Tailscale Funnel. The VM had no active Tailscale adapter. Public IP fingerprints differed. Both Readers extracted battle data locally. The guest recovered from a network drop without re-enrolling. Duplicate confirmation, chat, private support, appeal handling, signed standings, logout and session revocation passed. The VM link and original Funnel configuration were restored. No physical phone browser or independent operator claim.
- Synthetic four-night event YOLO_30152084 used two teams of five. Both captains matched their account IDs. Excel matched 40 original and 40 corrected scores. The first live run stopped after posting when a local Excel output directory was missing. The completed rerun reused the same Discord message (1583939562995064880). Readback verified both revisions, closeout and archive after a simulated appeal deadline, with zero queued publications.
- The private webhook sent one synthetic replay. The Gateway delivered it once to review with no history polling. This proves intake only. The offline publication exercise rejected stale approval, sent one reviewed update to the approved Discord destination and none to the disabled destination. The external and offline tests used separate fixtures. Local evidence is indexed in build/receipts/Step8-aecd3d6/local.json.
- The owner ran /standings as bird_boy in #tournament-chat and confirmed all ten rows. The connected candidate logged a successful reply for YOLO_30152084 with the Blue fixture. Chrome Guest recorded two picker cancellations and two successful reads of a synthetic log after user confirmation. Each extraction returned only 12,800 damage and two kills. This exercised reselection, not persistent permission removal through browser settings.
- A second live Funnel exercise used two host-run Reader processes on the separate routes. The organizer gateway and listener stopped and were recreated with SQLite session storage. Signed standings and revocation passed without reenrollment. The full organizer process stayed alive. The earlier guest test physically disconnected the VM adapter.
- **Full process restart passed on aecd3d6.** The installed organizer opened an isolated synthetic database in Direct mode. A host Reader reached the public Tailscale Funnel through USB cellular with distinct Wi-Fi and cellular egress. One enrollment returned HTTP 201. Organizer PID 2332 exited, PID 1980 reopened the same data, and the same Reader obtained identical ten-player signed standings (HTTP 200 before and after) without another invite. Logout returned 200. The harness preserved signing credentials in memory across processes. This checks a graceful process restart, not a Windows reboot. Temporary 8443 and both relay listeners were removed. The existing 443 route remained in place.
- **Integrated Discord correction passed on aecd3d6.** The first listener timed out before submission. The harness resumed the same installed services and retained synthetic YOLO_77341E47 database. In the Windows VM, VirtualBox Input → Keyboard → Soft Keyboard delivered /correct-result as bird_boy in #tournament-chat. GhostFace confirmed the night-four damage correction to 60,000. The harness exercised offline review after receipt, rejected stale approval and synchronized the reviewed change once. Discord message 1583946005043220635 and signed Reader standings moved Fixture Blue 1 from tenth (9,955.89) to first (19,210.23). Each revision was verified independently with a test signing store. Host Excel matched 40 original and 40 revised scores. Close and archive each edited the same post once using a simulated archive deadline.
- Focused Node regression suites passed 83/83. Local evidence at build/receipts/Step8-aecd3d6/combined.json has SHA-256 c27af57b449d4ea64b30998f2c40f27bd2ddb11d6360dae0f43f147502b447c9. The restart and live correction scenarios passed locally. See R11 below for the subsequent disconnected lifecycle.

Use OnlyFoolsRushIn ~ YouOnlyLiveOnce (1559037347939749960). Verify the host organizer and Reader materials match the intended build. Protect existing tournaments in a separate test profile. Confirm host Discord as Captain_Planet and VM Discord as bird_boy (1549182377098739844). Use DWBOT-Win11-Clean, Moto G Play 2024 and USB tethering. If cellular is unavailable, request reconnection before claiming independent egress. Verify exactly one organizer connected to GhostFace. Exercise every applicable control on both machines, enrollment and matching, local extraction and confirmation on both clients, offline selection and publishing, reconnect, signed standings, appeals, support and archive. Earlier Bremen testing established service intake and a host-relayed Discord edit with loopback Reader. The real replay used a test alias and synthetic Damage corrected from 37,194 to 40,000. Preserve that scope.


Run the following scenarios separately and link shared evidence. Before live testing confirm authorized destinations, protected host data, exact builds, one GhostFace listener and a restoration plan. Record each control tested on each surface. After a defect, add a regression, rebuild affected artifacts, redeploy and repeat affected checks. Restore previous services and networking.

- **A. Live one-night 1v1.** Fresh isolated event in the server and channels. Captain_Planet on host Wi-Fi and bird_boy in DWBOT-Win11-Clean on Moto G Play USB cellular. Verify distinct egress and guest Tailscale disconnected. Use host Funnel, #tournament-chat and private #replay-intake. Exercise both clients, all modes, local extraction, replay and screenshot review, cross-channel duplicates, correction, restart, signed updates, chat, support, appeals, closeout and archive.
- **B. Four nights, two teams of five.** Use the mixed-channel fixture below. Cross the retention threshold and test session migration, cumulative ranking, seeding and late revisions.
- **C. Fully disconnected event.** Complete the lifecycle offline, then confirm selected publications and verify exactly-once recovery.
- **D. Independent acceptance.** Exercise a physical device off-network and a first-time user journey from installation to publication. Record platform gaps explicitly.

### Step 8 evidence reconciliation

- [x] **A — One-night coverage across runs.** See Step8-aecd3d6/local.json and combined.json in build/receipts. The VM cellular Reader and host Reader exercised local extraction, retry, chat, support, appeal, signed standings, revocation, close and archive. The VM recovered from a network drop. The separate process restart used a host Reader over cellular. The private replay reached review. The live screenshot rejection was on 8fc0b2b, recorded in Step8-8fc0b2b-final/README.md. Cross-channel duplicates and mode transitions were regression tests. These were separate exercises, not a continuous live run of every control.
- [x] **B — Four nights.** YOLO_77341E47 connects ten synthetic players, Reader reports, organizer timing, live Discord correction, recalculation, workbook comparison, signed imports, publication and archive. The first listener timed out and resumed on the same database. The earlier two-device four-night test belongs to 8fc0b2b. Retention, participant migration, fixture seeding, late revisions, delayed acknowledgments and opt-in Discord fallback have separate component coverage. No claim of an actual retention interval or forced provider outage within this event.
- [x] **C — R11 (YOLO_E20965C7).** The installed aecd3d6 organizer used a fresh two-player database, Offline mode and a process-level block on non-loopback TCP connections from setup through approval. No external socket attempts were observed. The harness scored synthetic inputs, confirmed manual distribution, closed and archived at a simulated appeal deadline. It queued two destinations, selected Discord, restarted into review, excluded one destination, rejected the stale digest with HTTP 409 and approved the current digest. Only after restart into Discord mode did the installed publication worker use the saved credential. Readback confirmed message 1583957458194403611 in #tournament-chat once, zero deliveries to the excluded target and no duplicate on retry or a fresh database connection. This was a service and loopback API test on Windows. It did not disable the host network adapter or involve a physical handoff of printouts.
- [x] **D — Owner-approved substitutes.** See Step8-8fc0b2b-live/README.md for mobile viewport and first-use checks. The cellular VM supplied independent internet access. Chrome Guest cancelled twice and selected the synthetic folder twice. Permission denial and regrant were exercised with a simulated folder handle. Native persistent permission revocation, a physical phone browser and an unaided new operator remain unverified.
- **Local verification.** Node 26.15.0 ran 25 test files across two commands. 345 passed, zero failed. Five legacy raw-log tests and eight replay score-extraction tests were skipped under existing holds. The R11 rehearsal and live exercise passed separately. SQLite integrity was OK with no foreign key violations, one sent item, one superseded item and nothing queued. Reverified 41/41 earlier receipt hashes. The SHA-256 of build/receipts/Step8-aecd3d6/r11.json is 4f058d2097e7b26193c515a1b3ece8abea1f72558fb75b9af110d9e926573806.
- **Evidence boundary.** Checked items describe the stated scope and accepted substitutes. Unsigned packages, manual confirmations, simulated deadlines, prior revisions and separate regressions must retain their labels. These checks do not certify production distribution.

### Completion checks

| ID | Coverage | Acceptance criterion | Status |
|---|---|---|---|
| R11 | Offline tournament | Finish an entire disconnected tournament, reconnect, review queued items and synchronize only approved changes exactly once. | PASSED on installed aecd3d6 in one run. See build/receipts/Step8-aecd3d6/r11.json. |
| V06 | Independent operation | Complete installation through final publication with standard user controls and guides, without developer intervention. | Owner accepted substitute on 8fc0b2b. No independent operator claim. |

## 9. Release decision

Once verified and authorized, commit only the reviewed checkpoint on the active branch. Record its hash and parent. Obtain separate approval for remote push, main updates and production release. Deliver a final verdict on each of five outcomes — branch and CI integrity, exact host and guest deployment with live 1v1 and control coverage, continuity over one and four nights, autonomous organizer and participant operation, and privacy and consistency across users, devices and platforms. Give each verdict its evidence and remaining limitations.


Maintain COMMUNICATION_VM_ACCEPTANCE.md and build/receipts/ when execution is authorized. Record test commands, counts, hashes, revisions, scope and exceptions. Reconcile all trace IDs. At the authorized checkpoint stage only reviewed files on the active branch and record lineage. Track remote publication and release approval separately. Report each final verdict with evidence, including tested controls divided by applicable controls. Treat missing proof as unverified. Resume at the next unfinished item from receipts.

- [ ] Account for every requirement, skip, hold and exception. Attach CI, package hashes, platform matrix, delivery and rollback evidence. Recheck locks and obtain owner production sign-off before distribution.

### Completion checks

| ID | Coverage | Acceptance criterion | Status |
|---|---|---|---|
| R12 | Documentation | Walk through organizer, participant, troubleshooting and recovery guides using the release artifacts. Correct mismatches. | Planned |
| R13 | Maintenance | Document owners, compatibility checks, rollback and verification for dependency, game-data and schema updates. | Planned |
| R14 | Repository housekeeping | Inventory obsolete branches, utilities, duplicate documents and evidence. Record disposition and preserve provenance before separately authorized cleanup. | Review |
