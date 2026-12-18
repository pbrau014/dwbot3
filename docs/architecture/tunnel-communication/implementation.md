# Implementation plan | Hybrid, Tunnel, Discord and Offline

[Audit matrix](README.md) · [Source references](source-index.md)

**Tunnel evidence rule.** Only `python.log` (including rotated or renamed copies) is explicitly prohibited as a file. Parse it locally. Send only selected typed battle measurements and required battle references. Never send raw lines, excerpts, account, personal or machine data from the log. This applies to retries and fallback. For other supported event evidence prefer sufficient extracted data. When partial parsing cannot satisfy the requirement, allow the complete file with participant confirmation. Show the purpose and warn that replays can contain player names. Required screenshots may be sent with consent. Validate each format and scope before intake.

## Consolidation and local follow-up for 35d5a5e

Workflow #139 passed all five branch jobs. The authorized fast-forward moved main from 65d3e6a to 35d5a5e. [Workflow #140](https://github.com/pbrau014/dwbot3/actions/runs/50400696452) passed all five jobs on main at 35d5a5e. Windows Node passed 1,918 with 43 skips. Ubuntu Node passed 1,895 with 66 skips. Each Python job passed 46 tests and 16 subtests. Windows diagnostics passed all six checks. The subsequent local follow-up passed 194 Windows tests with 14 skips and zero failures. Branch CI for those changes is pending. Earlier checklists below describe their own revisions. The unsigned Windows VM checks passed clean install, upgrades, restart, retention and reinstall. Prior application startup passed for 0107. For 0109 only the database restoration passed. Cellular VM enrollment, signed refresh after restart and isolated Discord standings passed. The earlier replay publication used 65d3e6a with synthetic Damage. Current live replay scoring and corrected publication remain open.

### Local game data for the follow-up build

Use an authorized local reference set. Under the organizer data directory create game-data/13533378/ or point DWBOT_GAME_DATA_ROOT at the absolute parent of 13533378. Place ships.manifest.json, battle-results-constants.source.json and battle-results-constants.provenance.json in that build folder. Preserve the source notices locally. Restart the organizer. Verify ship catalog readiness and run the parser with a matching replay. The catalog and schema use separate pinned hashes. A successful occurrence lookup alone does not verify full results. Keep game data out of distributable packages. Workbook verification uses the separate CI fixtures.

The package, CI and local verification use Node 26.15.0. The charter still lists 26.13.1. Owner reconciliation, production signing, signed installer acceptance and release approval remain open. The local catalog and upgrade-checker fixes require a new build and verification.

### Offline Bremen replay and 0109 rollback preparation

An isolated run used the packaged parser, the existing Bremen replay and a test-only account link and frozen occurrence. The approved structured Damage measurement was synthetic. Intake retry reused one submission. The original calculation used 37,194 Damage. The first correction attempt exposed a scoring blocker where the selected field was expected to match the original receipt after a correction. The local fix validates the recorded chain from the approved value to the selected correction while still rechecking the original receipt and replay. A second run persisted a new calculation using 40,000 Damage. The single-player pool total remained 2,000 points in both revisions. Repeating refresh produced no extra revision. SQLite integrity and foreign-key checks passed. No external publication was exercised. The focused regression run passed 24 tests.

The 0109 fixture SHA-256 matched its manifest and all 109 migration checksums matched the prior source at e00a9a23082d42e381ed50a07788e05103d72319 with the packaged line endings accounted for. The fixture passed integrity and foreign-key checks. Prior-application startup still requires a verified 0109 package. The local runbook and preflight receipt are under .tmp-test-db/offline-closeout/.

## Workflow 138 on e00a9a2

[Workflow 138](https://github.com/pbrau014/dwbot3/actions/runs/50382726623) tested e00a9a23082d42e381ed50a07788e05103d72319. The workflow concluded cancelled. Both platform regression jobs and both Python jobs passed.

| Runner | Node.js | Python |
| --- | --- | --- |
| Windows | [1,916 passed, 43 skipped, 0 failed](https://github.com/pbrau014/dwbot3/actions/runs/50382726623/job/155439560865) | [46 passed, 16 subtests passed](https://github.com/pbrau014/dwbot3/actions/runs/50382726623/job/155439561083) |
| Ubuntu | [1,893 passed, 66 skipped, 0 failed](https://github.com/pbrau014/dwbot3/actions/runs/50382726623/job/155439560855) | [46 passed, 16 subtests passed](https://github.com/pbrau014/dwbot3/actions/runs/50382726623/job/155439560986) |

Both Node jobs passed all three tests that failed in workflow 137. The separate [Windows diagnostics job](https://github.com/pbrau014/dwbot3/actions/runs/50382726623/job/155439560458) recorded a Node download timeout and then reported the pinned version after retrying. GitHub marked that setup step cancelled and skipped Pester. The log gives no reason for cancellation. The existing diagnostics ran locally with the pinned Node runtime and installed Pester, with 6 passed and 0 failed. The hosted diagnostics gate remains open.

The 28-file follow-up below is prepared for the next verification commit. It still needs Windows and Ubuntu CI and the hosted diagnostics job.

## Local follow-up on e00a9a2

The test results in this section apply to the local follow-up. Workflow 138 tested the committed base.

The first Windows run exposed an obsolete runtime fallback in the Reader ZIP export test. After fixing discovery, all 65 selected Node suites ran again with 523 passed, 18 skipped and zero failed or cancelled. The 74 focused passes and Chrome and Edge runs overlap that selection. Python unittest discovery passed 32. The local receipt is build/receipts/verification-receipt-eight-e00a9a2.json.

| Operation | Local finding or verification | Remaining boundary |
| --- | --- | --- |
| 1. Functional audit | The installed Reader lacked working Direct routes for supplemental measurements and corrections. The organizer also required Discord for Direct closeout. Both paths were connected. The appeal list already had cursor navigation. A simulated UI handler reached case 101 and returned, and the API regression decided a second-page case. | Parser and workbook references remain externally provisioned. Targeted review does not establish every product feature. |
| 2. Metric coverage | Local prefill maps allowed Damage, Kills, Credits, Free XP and Ship XP into empty supplemental fields only. Editing the source clears prior imported values. A new confirmation is required. Base XP is separate. | Automatic primary scoring stays limited to Damage and Kills. Manual claims require review. No original log or raw record is transmitted. |
| 3. Reader parity | Both clients use reader-values.js, serve the same field definitions, accept reviewed values and corrections, and can select a completed submission from history. Chrome and Edge ran both flows on loopback with simulated folder selection. | Native directory permissions, different OS clients and real route delivery. |
| 4. Stress and recovery | Ten synthetic sessions each sent twelve private requests with matching retry keys across participants. A concurrent duplicate batch and another retry after gateway recreation left 120 distinct stored messages. Each participant saw only their twelve. Separate tests cover interrupted bodies and expired authorization. | This is in-process concurrency, not an internet load or throughput measurement. |
| 5. Tournament lifecycle | One roster registration and nine invitations, four rounds, 40 reviewed synthetic records, two correction paths, recalculation, simulated Discord publication, signed Reader import, denied appeal, closeout and archive. Tests reject stale receipts, private decision leakage and post-archive access. | The simulation seeds reviewed results. The independent live game, parser, transport and account checks remain open. |
| 6. Installer preparation | Rehearsed populated upgrades from 0107 and 0109. A six-copy verifier checks ledger integrity, selected tables and rollback and rejects a changed score. Windows Reader ZIP export uses the pinned runtime with hash verification. | Test copies represent retention and restoration. No organizer installation, uninstall or VM execution occurred. |
| 7. Integration review | The shared module is included in the Reader ZIP, organizer stage check, installed asset map and browser gateway. The runtime path override still takes precedence. Both clients require an active session for direct writes. | Verify production staging from a committed candidate. |
| 8. Release preparation | See the [guest checklist](../../../COMMUNICATION_VM_ACCEPTANCE.md) for required snapshots, package checks and live acceptance. | No release or deployment approval is implied. |

### Decision on Direct closeout

Migration 0110 adds a signed snapshot digest and timestamp separately from the result posting time. A new signature for unchanged scores does not restart the appeal clock. At a Direct close or archive the organizer compares the last snapshot signed for an active Reader session with the current projection inside the event transaction. A pending recalculation blocks the transition. Signing establishes a server-side publication attempt, not client acknowledgment. The signed import test separately checks client verification. Discord and Hybrid retain their participant hub requirement. Roll back using the previous binary with its matching pre-upgrade backup.

### Release gates

- [ ] Verify the next commit on both CI runners. Keep the workflow 138 base result separate.
- [ ] Confirm the runtime pin decision, external reference availability and exact installer and Reader artifact hashes.
- [ ] Exercise the isolated guest setup, upgrades, restart, retained uninstall, reinstall and actual snapshot rollback.
- [ ] Verify live Direct and Hybrid publication, external Tailscale access, device recovery, native permissions and intended OS combinations.
- [ ] Review remaining failures and skipped tests before consolidation. Keep release and main authorization separate.

## Workflow 137 and next verification candidate

[Workflow 137](https://github.com/pbrau014/dwbot3/actions/runs/50376137864) FAILED on 14e788df87486f772479982fc556e30eb357792c. Windows read-only diagnostics passed. Both platforms failed the same three full Node regression tests.

| Runner | Python | Node passed | Failed | Skipped |
| --- | --- | ---: | ---: | ---: |
| [Windows](https://github.com/pbrau014/dwbot3/actions/runs/50376137864/job/155415483315) | [46 passed, 16 subtests passed](https://github.com/pbrau014/dwbot3/actions/runs/50376137864/job/155415483192) | 1906 | 3 | 43 |
| [Ubuntu](https://github.com/pbrau014/dwbot3/actions/runs/50376137864/job/155415483334) | [46 passed, 16 subtests passed](https://github.com/pbrau014/dwbot3/actions/runs/50376137864/job/155415483089) | 1884 | 3 | 65 |

Windows reproduced all three failures before editing. The test fixture for safety copy creation and retention rewound the migration ledger to 0092 but retained schema objects from 0108 and 0109. It now removes those objects in the disposable test database and checks absence in the backup and presence after migration. Production SQL is unchanged. The Reader inbox Send message button now explicitly submits its form.

Local follow-up passed 45 tests, zero failures and zero skips with Node 26.15.0. Run from the project root with the pinned executable.

~~~powershell
node --test --test-concurrency=3 tests/persistence.test.js tests/project-wide-setup-reader-coverage.test.js tests/participant-read-only-gateway.test.js tests/communication-modes.test.js tests/communication-stage.test.js
~~~

The consolidated working changes include the follow-up below. They require fresh Windows and Ubuntu CI on a new commit. Workflow 137 remains failed.

## Local gap verification on top of 14e788d

The 57-suite Windows run passed 466 tests with 18 skips and no failures. Python discovery passed 32 tests. Chrome and Edge each ran both Reader flows with simulated directory selection and loopback transport. These checks overlap the broad run. The table below supersedes earlier scope notes.

| Area | Locally observed | Still open |
|---|---|---|
| Tailscale | The organizer can request read-only local CLI discovery. It suggests the online device’s MagicDNS address, distinguishes HTTPS Serve from a configured Funnel and leaves existing addresses unchanged. The host returned a configured Funnel. The ordinary CLI availability check remains separate. | Verify the suggested address reaches this Reader from an independent network. A local proxy may point to a different service. No route was changed. |
| Reader collection | Both clients can monitor a selected folder in a supporting browser. Manual and automatic preview include Damage, Kills, Credits, Ship XP and Free XP when present. Only the frozen Damage or Kills score is submitted after confirmation. Ship XP cannot substitute for Base XP. A retry keeps the submission ID. | Native access prompts, extended gameplay and platform-specific rotation. Additional score fields need explicit policy and evidence mappings. |
| Upgrade and rollback | A synthetic 0107 database preserved two roster members, a submission, its 2.5 score and queued standings revision 2 through 0109 and a restart. A separate read-only restoration of the pre-upgrade backup retained the 107 original ledger entries and records. | Prior binary and installer upgrade, native restart, keep-data uninstall and reinstall in a guest. |
| Scope | Local changes have no remote verification. Windows Chromium checks do not establish other OS or browser behavior. | macOS, Linux, public route, live Discord and real game acceptance. |

## Local follow-up audit against 14e788d

Windows Node 26.15.0 ran 54 selected suites with concurrency 3. Of 438 tests, 421 passed and 17 were skipped. There were no failures or cancellations. Python unittest discovery passed 32. The work below is local and outside workflow 137. It uses isolated fixtures, simulated Discord operations and local loopback. Earlier records document their own revisions.

| Plan gate | Implemented and exercised locally | Remaining acceptance |
| --- | --- | --- |
| A. Mode isolation | All 16 ordered settings transitions with saved roster, submission and private message data. A second matrix uses 17 fresh organizer processes to cover all 16 ordered pairs with guarded sockets and simulated credentials. Tunnel and Offline must avoid Discord credential reads. Offline approval now hashes submission states, score inputs and totals, and message reply state. A changed status invalidates approval even if counts match. | Native sleep/wake and live provider traffic still need separate checks. |
| B. Reader access | Browser enrollment, private roster approval, session expiry during transfer, retry, restart and revocation. | Independent network, external HTTPS, real devices and platform credentials. |
| C. Shared intake | Confirmed and uncertain replay receipts, duplicate screenshots, participant scope, retry after interruption and changed claims. | Real webhook delivery and network interruption across live services. |
| D. Local measurements | Monitoring with a blank ID uses the first successful read as a baseline. A single new battle can produce a review draft. Ambiguous IDs require manual selection. Conflicting scores stop collection. Only Damage or Kills can be proposed for scoring. No automatic send or persisting directory permission. Headless Chromium opens Submissions with a simulated folder picker, observes a new battle, confirms no early send and retries the same ID and value after a lost acknowledgment. | Native picker, permissions and rotation on each target. Monitoring requires an open Reader and a supported browser. The local 16 MiB limit remains. |
| E. Operations and publication | Four synthetic nights, Blue and Gold with five players each. Scoring starts at reviewed records. The first two nights exercise Reader and Discord operation corrections and retries. All 40 current stored scores are summed separately and checked against ten projected totals and ranking. The outbox delivers to a simulated Discord transport. A repeat produces no additional posts. The installed Reader on loopback rejects altered standings and imports the signed results. | This validates aggregation and revisions. Independent score formulas, live ingestion, signed publication across devices and live Discord remain separate. |
| F. Usability and packaging | Review reload after stale approval, offline restart guidance, browser retry timing, visible sending and retry states for confirmed measurements, manual fallback and a synthetic manifest covering all 109 migration files. | Real stage, install, upgrade, keep-data uninstall, Windows guest, macOS and Linux acceptance. See [acceptance checklist](../../../COMMUNICATION_VM_ACCEPTANCE.md). |

## Original plan reconciliation on the local follow-up

Read the [Phase 1 route inventory](README.md) as a historical baseline. The table above covers local execution. This comparison includes all 54 changed source paths relative to 65d3e6a. The package preflight includes those paths. File coverage alone does not prove behavioral parity.

| Original requirement | Current evidence and boundary |
| --- | --- |
| Familiar organizer setup and preserved upgrades | The setup selector and runtime settings use Hybrid for new setups. Saved choices take precedence. Detection uses durable configuration, with Offline for an unconfigured existing installation. A mode change takes effect after restart. Recheck native upgrade defaults and credentials on a populated guest. |
| Independent Direct and Discord operation | The mode matrix covers service activation and credential guards. Registration or an invitation binds a session to the roster. Test both paths with a participant without Discord in the shipped package. Hybrid offers explicit fallback after uncertain replay delivery. It must never silently forward log data. |
| Tailscale and custom routes | PARTIALLY IMPLEMENTED. The Windows availability check finds the CLI. The separate local discovery action reads MagicDNS and Serve configuration without testing the public route. Custom HTTPS routes support a port. The external proxy owns interface binding and TLS. Arbitrary interface controls and provider discovery beyond Tailscale are outside current verified behavior. Keep the participant gateway on loopback. Use Tailscale for live acceptance. |
| Reader operations and identity | Trace browser-transport.js and installed server.js through participant-read-only-gateway-server.js and participant-read-only-gateway.js. Check registration, session exchange, snapshots, receipt history, measurements, replay, screenshots, manual metrics, corrections, chat, support and appeals separately. Local tests cover individual paths. Complete two-client parity, decision delivery and announcement visibility still require paired acceptance. |
| Privacy and automation | Later owner decisions replace original-log transfer with local extraction and explicit confirmation. The whole replay and required screenshots are permitted. Folder monitoring is session-bound. Damage and Kills are the supported automatic log measurements. Broader metric extraction and background monitoring after the Reader closes are not established. |
| Compatibility and recovery | The synthetic tournament starts at reviewed records. A real game through parser, review, publication and both clients in one run is still open. Windows loopback cannot establish macOS or Linux behavior, native file permissions, device sleep or independent network recovery. |
| Packaging and migration | The preflight rejected simulated runtime, dependency, migration and source mismatches. A synthetic manifest backed by Git objects for 14e788d checked 166 paths. A separate local rehearsal checked the 0107 backup, unchanged prior ledger, new tables and restart. See the [guest and live checklist](../../../COMMUNICATION_VM_ACCEPTANCE.md) for the populated upgrade and rollback gates. |

## Architectural Decision Log

- [~] Direct browser recovery uses signed refresh every 25 seconds, immediate retry on reconnect and bounded backoff. Revocation clears the visible session. Reload still requires a fresh code. No credential or attachment is saved by the hosted page.
- [~] Local battle previews cover Damage, Kills, Credits, Ship XP and Free XP. Keep the latter three local because the catalog does not authorize automatic scoring. Preserve manual and screenshot review for other metrics. Verify the selected measurement alone reaches the host.
- [x] Hosted Reader manual values use the participant’s own submission ID, server-side policy, explicit source confirmation and the organizer review queue. All 25 manual catalog definitions were submitted and reviewed in the synthetic Windows test. The other 28 context-only entries remain excluded from claims. Three supplemental log values are visible locally and can be entered manually when allowed. Never promote Ship XP to Base XP.
- [x] Manual claims and their receipt commit together. A forced receipt failure rolled back both claim tables. Retrying unchanged values reused the receipt. Cross-participant lookup and changed values under an existing key were denied. A reviewed Credits correction reached the matching reconciled record.
- [x] [Workflow #134](https://github.com/pbrau014/dwbot3/actions/runs/50284399717) passed all five jobs at b44510db5ac0f92334f026851fbc9a2c1c718805. Windows and Ubuntu each passed protocol contracts with Node regression and integration, and Python regression. Windows read-only diagnostics passed. This supersedes the canceled #133.
  - Windows Node passed 1,883 with 43 skipped. Ubuntu Node passed 1,862 with 64 skipped. Both had zero failures. Each Python suite passed 46 tests and 16 subtests. Windows diagnostics passed all six tests.
- [x] Local Windows receipt recovery by request reference. Derive event and participant from the active session. Read only durable outcomes and the current participant-owned score. Do not resend evidence or reserve an ID during lookup. Browser and packaged replay retries check the exact package digest first. A confirmed receipt prevents another upload. Missing or pending requests can use the original idempotent delivery path. Windows focused regression passed 215 with 15 skipped. Chromium passed five consecutive recovery runs.
- [x] Workflow #135 passed all five jobs on de6d8cc. See the recorded results below.
- [x] Gate C local two-connection regression after de6d8cc. Identical receipt writes converge. Changed hashes and incompatible receipts remain blocked. A policy change, interrupted reconciliation or destination timeout can recover an exact outcome committed by another connection. Windows regression passed 85 with 13 skipped. The final focused rerun passed 25 with no skips. This follow-up is outside #135.

Local ReplayShark 1.1.3 testing on the Bremen fixture rejected measurements JSON and the 1,911-byte header for arena lookup and battle results. The intact 1,317,826-byte replay worked for arena lookup and raw and normalized results. Use the complete replay when this parser is required. Check upstream selection and downstream storage, scoring, retries and disclosure on every change.

**Scope.** Local edits and verification are authorized. Paths below are relative to src unless prefixed with tests/. “New” indicates a proposed file. Implement one independently verifiable slice at a time.

## Seven local checks after 17ccf62

These edits are outside workflow #136. Windows Node 26.15.0 ran 37 selected suites with 270 passes, zero failures and 15 skips for legacy original-log handling or held replay score extraction. Python unittest discovery passed 32 tests.

1. Compared the communication plan with enrollment, evidence, publication and recovery paths. Tailscale remains preferred. Custom tunnels are permitted and Cloudflare remains on hold.
2. Added authenticated event chat, private organizer support and replies, case status and direct appeals using publication timing. Tested identity isolation and retry handling. Active enrollment is required. Reader history shows 50 messages and 20 cases. Organizer inbox shows up to 100 items.
3. Tested signed recovery, duplicate handling and browser fallback guidance. Failed replay sends can suggest /submit-replay for Hybrid participants with linked Discord, a published event, ready watcher and connected gateway. No automatic Discord upload. Live failover remains unverified.
4. Added offline resume review before network activation. The organizer confirms each listed destination as a group and restarts. Changed configuration invalidates stale approval. Verify background delivery during a real outage before release.
5. Migrated a populated synthetic 0107 database to 0108. Backup and upgraded database passed integrity and foreign-key checks. Participant and saved mode survived. Saved choices override detection.
6. Checked 58 catalog entries. Damage and kills have verified automatic mappings. Three economic fields are preview only, 17 scoring and eight supplemental entries are manual, and 28 observations remain unmapped. Keep python.log local. Reject recognized log pastes and exclude account and machine fields from extraction. Free text still requires user care.
7. Added a staged-file checker and [Windows VM procedure](../../../COMMUNICATION_VM_ACCEPTANCE.md). Only synthetic stage verification ran. Installer, installed Reader parity, independent network and live delivery remain open.

Local follow-up on 17ccf62 passed 92/92 Node tests across participant status, manual claims, correction runtime, viewer gateway, operation runtime and organizer review. Matching pending manual reports from Reader and Discord now share review rows in either order. Verified mixed Ship XP and Detailed Report values, repeated receipts, changed values and partial reports. The check compares the latest claim per metric and requires a single matching prior report. Live Discord delivery was not exercised.

### Reader messaging, paging and installed collection (local only)

Discord participant operations now save posted chat and private support with their receipts. Hybrid Readers can explicitly send public chat through a single connected, enabled Discord workspace with a matching public event hub. Reader-only chat, private support and organizer replies stay in the Reader. This covers DWBot operations, not arbitrary Discord channel traffic.

The browser and installed Reader page 50 messages, 20 appeals and 10 submissions at a time. The organizer inbox pages 100 rows with unanswered support first. Both Readers scope access to the current session. The installed Reader can monitor a selected folder for python.log with read access in supporting browsers. It checks the chosen battle locally every ten seconds while open, stops on a match, and prepares Damage or Kills for explicit review. No background service or saved folder permission is required.

An intermediate 46-suite run passed 351 tests with 17 skipped. After the final edits, 14 focused suites passed 152 tests with two held legacy relay tests skipped. Python passed 32 tests. Runs overlap. Verified local simulated Discord operations, installed loopback routes, browser message paging, same-time submission boundaries, support privacy and synthetic folder polling. The stage checker now covers 19 files. No live Discord, tunnel, installed folder picker, package build, guest acceptance or cross-platform run was performed for this change. The following checkpoint extends closed-event access and reconciliation.

### Workflow 136 and prepared follow-up

[Workflow #136](https://github.com/pbrau014/dwbot3/actions/runs/50367089295) completed on codex/tunnel-communication-mode at 17ccf62c86098e6e548687988cd4bb03cd292516. Three of five jobs passed.

| Job | Outcome |
| --- | --- |
| Windows diagnostics | Passed |
| Windows Python | 46 passed, 16 subtests passed |
| Ubuntu Python | 46 passed, 16 subtests passed |
| [Windows Node](https://github.com/pbrau014/dwbot3/actions/runs/50367089295/job/155383943707) | 1,894 passed, 43 skipped, one failure |
| [Ubuntu Node](https://github.com/pbrau014/dwbot3/actions/runs/50367089295/job/155383943802) | 1,872 passed, 65 skipped, one failure |

Both failures were test 1686 at tests/runtime.test.js line 31. The HTTP server queried SQLite directly for the claim submission. The follow-up moves this query and the local publication detection query into the runtime store. Accepted metric and reward claims now resolve to their reviewed submission. Missing or ambiguous targets require retry. The original boundary assertion is unchanged.

Final local Windows run after the fix used Node 26.15.0 and 53 selected suites with concurrency 3. Of 419 tests, 402 passed, 17 skipped and none failed. Python unittest discovery passed 32. The package preflight checks 24 sources. These results supersede the earlier local run below for the prepared patch. Full Windows and Ubuntu branch verification remains pending for the new changes.

### Consolidated local verification on 17ccf62

- Closed events allow eligible roster members to read results, private histories and decisions, and use the existing appeal rules. A missing or expired closeout deadline prevents a fresh direct appeal. Archived and withdrawn readers are denied closed-event access. New chat, evidence and corrections remain closed. The organizer roster now offers invites for eligible active or closed events when the gateway is enabled.
- Retained active-event admission receipts for replay retries after withdrawal. The first combined run exposed an early rejection that bypassed the durable scoring decision. The corrected flow passed both the stored denial and successful retry checks.
- Migration 0109 preserves upload aliases for matching pending screenshot evidence linked to the same event, participant, replay, occurrence and category. An altered retry is rejected. Unlinked, different or already reviewed evidence is not silently merged. Reversing the submission order produced one review in either direction.
- Windows Node 26.15.0 with --test --test-concurrency=3 ran 52 selected suites. Of 408 tests, 391 passed, 17 skipped and none failed. Python unittest discovery passed 32. The synthetic 0107 to 0109 upgrade, backup, database checks and 23-file stage preflight passed. No actual installer, live user traffic or VM operation was performed. This local candidate still requires separate CI.


## Local continuation after de6d8cc

- [x] Gate C replay reconciliation. For an exact replay-only match on event, participant, selected occurrence (including unbound), and SHA-256, keep one active submission and one retained artifact. Bind additional transport request digests to the original submission under the SQLite admission lock. Reject incompatible retries and ambiguous matches. Existing cross-participant review remains separate.
- [x] Gate E hosted Reader numeric corrections. Derive identity from the session and reuse the participant correction service for Damage, Kills, Credits, Base XP and Free XP. Require confirmation. Preserve correction history and recover the same decision after an interrupted receipt. Current scores disappear after correction until a newer calculation exists.
- [x] Local Windows regression on Node 26.15.0 (node --test --test-concurrency=3, selected suites) passed 790 of 820 with 30 skipped and zero failures. Earlier focused run passed 12 of 12 including both channel orders, simultaneous SQLite connections, one parser run, browser correction, revocation and stale score suppression. The score test inserted a synthetic newer calculation. Discord calls used fixtures. No external messages were sent.
- [x] Same-battle measurement or assignment conflicts enter organizer review with differences shown. Hosted Reader history lists the authenticated participant’s ten latest submissions across channels and supports selecting a completed result for correction. Verified locally with SQLite, HTTP and a browser fixture.
- [x] Organizer review can retain a single confirmed original and cancel the unassigned competing submission. Correct the original first when a measurement needs changing. Preserve both sources. Resolve, audit, recalculate and enqueue enabled publications in one transaction. An interrupted score write rolled back the decision and audit. Retry produced a single delivery.
- [x] Administrator corrections and local Reader claim approval attempt a score refresh after saving. Participant edits alone do not authorize publication. A blocked round remains available for manual retry after readiness checks. The seven-game fixture verified a revised metric and preserved lineage. The one-player total stayed constant. The publication worker edited the existing message through a simulated Discord client.
- [x] Local Windows Node 26.15.0 selected regression (node --test --test-concurrency=3) passed 796, skipped 30. Focused rerun (--test-concurrency=2) passed 109, skipped 13. UI serving rerun passed 2 of 2. Zero failures. Suites overlap.
- [x] Multiple originals. Require explicit choice and the complete reviewed list. Retire the incoming and unselected unassigned, unscored originals only in the same audited transaction. Refuse to displace assigned or previously scored evidence, including historical round inputs. Chromium exercised the shipped review component with synthetic evidence via a loopback test page and authenticated organizer API. Cancel did not submit. Confirmation retained the selected original.
- [x] Two-player ranking and live Discord publication. In an isolated seven-game Base XP fixture, the production worker and REST client published one synthetic [standings message](https://discord.com/channels/1559037347939749960/1578904167429312664/1583555302672957627) as GhostFace in #tournament-chat. After seven reviewed changes to Pilot and a single round refresh, Pilot moved from 133.33 to 384.62 and Synthetic Participant 2 from 466.67 to 215.38. Both bodies matched Discord readback. The second was an edit. A repeated refresh and worker drain produced no third send. Final body SHA-256 c40495c6490ed241353366df9cc6e837d13d841dff8f147764e1883da89ea9a5. No live event data used.
- [x] Windows Node 26.15.0 targeted regression (node --test --test-concurrency=3) passed 166 of 179 with 13 skipped and zero failures. The browser check and live publication used separate fixtures.
- [x] Windows VM transport acceptance on the local working tree based on de6d8cc. Edge on DWBOT-Win11-Clean reached the current browser Reader and gateway through a temporary Tailscale Funnel HTTPS 8443 route. An isolated loopback driver used synthetic registration approval, signing keys, projection, receipts and submission handlers. Browser registration returned 202, enrollment 201. Signed updates verified. A deliberately altered snapshot was rejected. A simulated lost replay response (503) recovered via receipt with one upload. Damage 300 arrived with zero original log bytes and neither synthetic private marker. Manual capture points, history and a zero-kill correction passed.
- [x] VirtualBox NAT used the host USB default. The VM Edge public IPv4 check matched the cellular interface and differed from a Wi-Fi-bound host TLS probe. The forwarded address did not match either probe. The host also preferred USB, so the test does not establish independent organizer egress. VBoxManage controlvm setlinkstate1 off/on interrupted the guest for eight seconds. Two successful runs recovered signed updates 3 and 4 without reenrollment. Both ended with a successful session DELETE and zero active sessions. An intermediate test required exactly update 3 and missed a valid fourth update. The temporary driver now accepts a verified later sequence. No production change required.
- [x] Restored guest link and NAT. Removed only temporary HTTPS 8443 and stopped its test listener. Existing HTTPS 443 proxy to 59135 remained active. Windows Node 26.15.0 --test tests/participant-read-only-gateway.test.js tests/participant-replay-delivery.test.js passed 24/24.
- [x] [Workflow #135](https://github.com/pbrau014/dwbot3/actions/runs/50289555814) on de6d8cce0715a406f3700e2195e0f437c6dd872d passed all five jobs. GitHub Actions reported success for the full Node integration and Python regressions on Windows and Ubuntu plus Windows read-only diagnostics. This covers the recovery baseline only.
- [x] Persistent acceptance on the local changes. A temporary browser driver in Edge on DWBOT-Win11-Clean exchanged a one-use invitation through Tailscale Funnel HTTPS 8443 (201). The VM sent seven confirmed Base XP values and seven corrections (14 HTTP 202 responses). One isolated SQLite organizer database held the two-player, seven-game fixture, accepted screenshot evidence, claim decisions, corrections, scores, and publication outbox. The second participant and screenshot evidence were seeded locally. The organizer review service and scoring engine ran programmatically. A reviewed refresh moved Pilot from 133.33 to 384.62 and Synthetic Participant 2 from 466.67 to 215.38. GhostFace created and edited the [same synthetic standings message](https://discord.com/channels/1559037347939749960/1578904167429312664/1583559797259894867). Discord readback matched both revisions. Retry produced no third send. Temporary route removed, original 443 route preserved. Fixture teardown removed the disposable database.
- [x] Windows local verification with Node 26.15.0 and node --test --test-concurrency=3. Targeted participant, browser, replay, organizer, Discord, scoring and publication suites passed 194 of 207 tests with 13 skipped and zero failures.
- [ ] This transport run used the VM browser with a scripted API client. The shipped Reader UI and organizer controls were exercised separately. The VM used NAT. Independent organizer internet egress remains unproven. Windows and Ubuntu verification for the new commit is separate from #135.

## Checkpoint record

- [x] Phase 1 source audit and implementation plan. File and line references describe the baseline.
- [~] A. Mode selection, first-run persistence under the instance lock, restart activation, credential gating and local pilot setup. Still verify all background jobs and organizer-reviewed synchronization before enabling offline recovery in production.
- [~] B. Custom HTTPS origins with explicit port opt-in, route persistence and readiness checks. Browser registration and one-use invites are implemented locally. External acceptance remains open.
- [~] D. Reader Damage and Kills use local extraction and typed intake. Organizer import accepts structured measurements for review. Verify remaining metrics, diagnostics and retries.
- [~] C, E and F. Local operations and recovery advanced. Cross-channel coverage and platform acceptance remain open.

The local Reader and communication test selection passed 124 of 124 on Windows with Node 26.15.0. This does not establish live connectivity or complete privacy enforcement.

## First round trip

1. Select Tunnel only on a fresh host without Discord configuration. Open an event and freeze one scheduled occurrence. Generate a short-lived personal invite from the roster or approve a registration matched by separately supplied game name and realm.
2. Open the participant URL in a browser without a local server. Redeem once. Check the signed schedule. Use a scoped session that resolves to event and participant on the host. The device never chooses its own identity.
3. Prefer sufficient measurements. For ReplayShark confirm the complete replay and press Submit. The host checks membership, scope, active occurrence, submission limits, policy and evidence. Retain the replay once. Return a receipt tied to the submission, independent of Discord.
4. Lose the response, restart both sides, and resubmit the same confirmed payload. Recover that receipt. Simulate a linked Discord fallback separately in Hybrid. An identical upload must not create a second score. Conflicts remain pending.
5. Compare extracted measurements with independent evidence. Record the organizer decision, calculate and publish using the same isolated database. After reconnect the participant sees the correct score revision and only their own private details. Revoke access and verify the next read, retry and upload fail.

## File plan and checkpoints

### A. Isolate communication modes before changing transport

| File | Proposed change |
|---|---|
| domain/communication-mode.js (new) | Define four modes and independent permissions for inbound, outbound, registration, probes, automation and local-only work. Keep configured intent separate from availability. |
| runtime/communication-settings.js (new) | Atomically save nonsecret mode and route preferences next to existing route settings. Detect old configured paths once. Keep current selection on outage. Version the settings and preserve rollback. |
| runtime/http-server.js | Resolve mode before creating clients, watchers or listeners. On switch stop new requests, drain or pause outstanding work, close retired sessions and sockets, and recheck the mode before external delivery. Apply on restart too. |
| runtime/publication-credential-runtime.js | Gate both managed and environment startup, token access, registration, polling, history, webhooks, catch-up, publishing and retries. Keep inbound intake separate from outbound relay. |
| application/application-readiness.js, application/organizer-setup-prerequisites.js | Compute readiness by selected channel. Allow local administration when neither route is ready. Show a specific reason for each unavailable capability. |
| domain/pilot-setup.js, application/pilot-setup.js, application/pilot-starter-preparation.js | Remove unconditional workspace provisioning and Discord owner checks from non-Discord setup. Retain trusted local administrator checks. |
| runtime/update-check.js, runtime/provider-credential-runtime.js, discord/post-match-publication.js | Apply Offline restrictions before scheduled network activity. Keep manual local scoring and parsing available. |

Gate A: instrument fetch, WebSocket, child processes, credential reads and schedules. With stale Discord credentials present, Tunnel must make zero Discord calls. Offline must make zero external calls, including after a restart or reconnect. Confirm no mutation of historical tables or schema. Verify each of the 16 ordered mode pairs, including reselecting the same mode.

### B. Provide a reachable Reader and independent identity

| File | Proposed change |
|---|---|
| application/participant-gateway-route-readiness.js, runtime/participant-read-only-gateway-server.js | Share one endpoint policy with save and restore. Validate public HTTPS origin and explicit ports, proxy trust and external health challenge. Pass only allowlisted participant routes. Bind private listeners to loopback. |
| application/participant-tunnel-control.js, runtime/tailscale-availability-checker.js, runtime/tailscale-funnel-command-runner.js | Detect local Tailscale IP, MagicDNS, Serve and Funnel state. Show private versus public reachability before an explicit activation. Track only routes owned by DWBot. |
| domain/participant-endpoint.js (new), participant-viewer/package-config.js | Normalize the advertised URL once across setup, invite, export, reconnect and browser use. Custom interface and port apply to a participant edge. Reject admin targets, embedded credentials and unexpected redirects. Keep TLS at the approved edge. |
| application/participant-read-only-gateway.js, persistence/participant-session-store.js | Preserve existing snapshot and revoke behavior. Resolve actor from session, validate event and membership on every command and after lengthy uploads. Old read-only sessions cannot silently gain write access. |
| application/participant-enrollment.js (new), application/participant-viewer-invites.js | Keep private one-use links. A public registration link permits requests only. Suggest name and realm matches to organizers, with no roster disclosure. Require explicit confirmation for matching, duplicate or ambiguous requests. Issue a personal session only after approval. |
| persistence/events-repository.js, application/events.js | Map authenticated adapters to participant_id. Use an internal non-snowflake value only at the existing non-null storage boundary for unlinked rows. Never expose it, send it to Discord or treat it as proof. Preserve real links. |
| participant-viewer/browser-transport.js (new), participant-viewer/server.js, runtime/participant-viewer-host.js | Serve a participant-only browser bundle and same-origin API without requiring a local Reader process. Preserve existing local package, cache and signed import. Exchange short-lived invites without persisting them in logs or URLs. |
| runtime/direct-communication-server.js, application/track3-message-handler.js, participant-viewer/protocol-v1-reader-client.js | Keep optional pairing, rotation, heartbeat, snapshot reads and kill switch intact. Use scoped HTTPS requests for writes. No change to the locked protocol contract. |

Gate B: personal and registration enrollment in a fresh browser, with no Discord ID or helper. Cover duplicate names, unapproved access, reused invites, revoked devices, wrong events, expiration during transfer and restart. Test private overlay and public endpoints separately. Test custom HTTPS on a non-default port and reject accidental admin exposure. No provider-specific installs for custom endpoints.

### C. Accept evidence once across channels

| File | Proposed change |
|---|---|
| application/participant-command-gateway.js (new) | Keep writes distinct from public snapshots. Advertise separate permissions for files, metrics, corrections and cases. Route only authenticated participant operations. Reject unknown keys, oversize bodies and unsupported evidence before staging. |
| domain/replay-submission-package.js, domain/screenshot-evidence-package.js | Preserve existing packages and add explicit version negotiation for structured measurements and local receipts. Validate actual content, limits and matching battle context. Never accept log attachments. |
| application/participant-replay-delivery.js, persistence/participant-replay-delivery-repository.js | Track intake outcome separately from external delivery. Reauthorize prior requests, keep in-progress receipts recoverable and return the same result on a confirmed retry. |
| application/replay-submissions.js, application/participant-screenshot-evidence.js | Send Reader evidence through existing domain admission, retained artifact checks, parser, frozen association and review queue. Accept screenshots as evidence only. |
| application/discord-submissions.js, application/discord-replay-intake.js | Use the same duplicate check after resolving a real Discord actor. Retain existing Discord responses and the preview-only replay path without an event code. |
| application/evidence-identity.js (new), persistence/submissions-repository.js | Normalize event, participant, frozen occurrence, evidence type and exact content digest. Compare related claims too. Under the existing serialized transaction, reuse identical receipts, flag conflicting data, and associate supplemental evidence without treating it as a duplicate. No cross-event receipt leakage. |
| participant-viewer/replay-upload-outbox.js, participant-viewer/evidence-recovery.js, participant-viewer/session-recovery.js | Keep a stable request ID for confirmed data. Query status before retry, pause on revocation, back off on outages and resume after restart. If browser permissions were lost, ask for the file again and verify its digest. Do not relay to Discord automatically. |

Proposed contract under /v1/events/{code}: GET capabilities, POST replay-submissions and screenshot-evidence, GET receipts/{id}. Bind the actor server-side. Return receipt ID, status, evidence category, submission ID when available and timestamp. A repeated ID with altered contents returns conflict. A new transport ID for identical evidence resolves to the original receipt. Keep Discord message IDs optional and transport-specific.

Gate C: exercise the first round trip above plus simultaneous uploads through two database connections, lost acknowledgement, conflicting amounts, attachment rejection, duplicate webhook, late retry after the policy changes, and restart between durable storage and response. An unknown delivery outcome must never trigger a blind second publication.

### D. Keep log data on the participant device

| File | Proposed change |
|---|---|
| participant-viewer/log-score-extract.js, participant-viewer/battle-measurements.js (new) | Read locally in bounded chunks. Extract typed game and performance fields from recent battles. Match by game reference, map, mode and time. Require a choice for uncertain matches. Discard free text, unrelated battles, identity and machine data. No whole-file fingerprint or raw excerpt in a payload. |
| scoring/metric-catalog.js, participant-viewer/evidence-policy.js | Classify each catalog metric as available locally, independently supported, missing or unsupported. Distinguish missing from zero. Add explicit permitted game fields beyond the scoring formula. Keep unknowns out until reviewed. |
| application/participant-log-score-intake.js, application/organizer-log-evidence.js | Replace Discord actor lookup with authenticated membership. Reject original python.log inputs. Validate the measurement set, record source and compare with available battle evidence. Preserve the approved, conflicting and unconfirmed distinctions. |
| application/organizer-setup-drafts.js, persistence/event-configurations-repository.js, persistence/game-opening-snapshot.js | Present measurement requirements in new policies. For unfinished affected rounds require an organizer-approved, auditable successor policy or replacement occurrence. Preserve old snapshots. Never reopen retained logs or recalculate old scores silently. |
| persistence/event-games-repository.js, scoring/round-input-mapping.js, application/round-calculation.js | Verify evidence provenance via the approved measurement receipt. Hold mismatches or absent corroboration for review. Store the decision, reason and score revision without raw log data. |
| ui/submission-evidence-view.js, ui/admin-python-log-candidate-reconciliation-view.js | Remove original log upload and preview entry points for future collection. Show structured comparisons and the reason for a hold. |
| runtime/support-bundle.js, participant-viewer/browser-diagnostics.js, participant-viewer/diagnostics-log.js | Limit diagnostics to safe codes and counts. Check recovery, backups and exports for unintended original log paths or contents using synthetic fixtures only. |

Gate D: use synthetic multi-battle logs with planted account, PC and personal values. Verify exact output fields and absence of raw data in outbound requests, retry stores, cache, errors, database and exports. Cover malformed files, a partial last line, matching ambiguity, missing evidence and altered values. A client assertion is never independent proof. Preserve the participant's original file. No historical participant data inspection.

### E. Complete the remaining participant operations and publication

| File | Proposed change |
|---|---|
| application/participant-actions.js (new), application/participant-tournament-chat.js | Separate the shared domain operations from Discord delivery. Support chat, support, values, correction, appeal and private status with per-action permissions. Derive receipt times on the host. |
| application/corrections.js, persistence/participant-appeal-cases-repository.js, domain/appeal-window.js | Reuse review, decision and recalculation rules. Base direct deadlines on an actual published result. Preserve existing Discord timing and outage grace. Route private decisions only to their participant. |
| persistence/participant-action-receipts-repository.js, persistence/communication-journal.js (new) | Reuse legal SQLite outcomes. For missing states propose a local versioned journal keyed by event and stable operation ID with atomic writes, restricted access, retention and backup consistency. Reconcile against durable records on restart. Never store tokens. |
| application/public-tournament-projection.js, application/participant-snapshot-signing.js, application/participant-reader-update.js | Serve signed public schedules, approved configuration, standings and announcements from the released revision. Keep private submission and decision results outside public snapshots. Preserve monotonic revisions and stale-cache indicators. |
| application/tournament-publication-worker.js, persistence/publication-outbox-repository.js, persistence/publication-revision.js | Preserve per-destination delivery state. Hold offline changes until the organizer selects and confirms each release. Prevent live read-through of unpublished changes. Reconcile ambiguous sends before retry. |
| discord/participant-viewer-gateway.js, discord/discord-rest-client.js, application/discord-participant-status.js | Preserve the existing command contract and identity checks. Verify linked users see the same approved revision in Hybrid. Keep Discord-only slash command handling independent of Reader connectivity. |
| participant-viewer/server.js, participant-viewer/viewer.js | Replace blanket write guards with advertised capabilities. Implement submit, status, safe cancellation and decision refresh. Keep signed snapshot polling with conditional requests and backoff as the baseline. Add push notifications only if measured latency warrants them. |

Proposed HTTPS operations include POST participant-operations, GET participant-operations/{id} and POST participant-operations/{id}/cancel. Reject cancellation once committed. Use a private cursor for decisions and a public version for released snapshots. Never expose feed owner routes. Include submission status, organizer decisions and support threads in participant-specific reads.

Gate E: cross-participant denial, appeal window boundaries, retries and cancellation races, no private details in public snapshots, one correction and recalculation, publication conflict and release after restart. Simulate failure between a journal write and SQLite commit. If safe reconciliation cannot be demonstrated, pause that feature for storage approval. Do not change migration files or invent identifiers.

### F. Improve existing screens and platform support

| File | Proposed change |
|---|---|
| ui/index.html, ui/app.js, ui/pilot-setup.js | Place the four choices in existing setup and settings. Show channel state, cause, last success and next action. Add verified invite copy, approval queue and offline review with destination and revision. Never copy a secret automatically. |
| participant-viewer/viewer.html, participant-viewer/viewer.js | Show selected event, match, file types, sizes, extracted values and missing evidence before Submit. Report pending confirmation, accepted, needs review or rejected with a receipt. Offer manual Discord fallback only to linked users in Hybrid. |
| participant-viewer/helper.js (new), participant-viewer/evidence-tab-sync.js | Optional per-user helper watches only permitted folders. Queue proposed matches locally, ignore unfinished files, coordinate tabs and wait for confirmation. Reconfirm changed evidence. Support a visible pause and permission revocation. |
| runtime/participant-viewer-package-builder.js, application/participant-viewer-package-export.js | Keep browser-only use independent of optional helper packaging. Verify exported resources, signed updates and compatibility with older Readers. |
| runtime/runtime-credential-store.js, runtime/windows-credential-store.js, runtime/launcher.js, persistence/local-data-path.js | Retain Windows behavior. Isolate platform calls. Evaluate Keychain and Secret Service for other hosts. When a required store is unavailable, show the limitation and never fall back to plaintext. |
| replay/post-match-watcher.js, replay/toolkit-results.js, replay/parser.js | Resolve game directories and parser executable by platform. Check permissions, Unicode paths, line endings, file readiness and parser compatibility before advertising capability. Do not bundle game assets. |

Gate F: test Windows, macOS and Linux as hosts and browser clients, including a cross-OS pairing, platform credential availability, IPv4/IPv6, sleep, reconnect, paths with spaces, LF/CRLF, browser file selection without directory access, two tabs, helper closed and helper active. Test each helper build on its target OS. Label any unavailable platform unverified. Windows and Ubuntu CI alone cannot certify macOS.

## Regression and rollout

- Extend tests/discord-submissions.test.js, tests/participant-viewer-gateway-score.test.js, tests/participant-viewer-invites.test.js, tests/direct-communication-foundation.test.js and tests/organizer-log-evidence.test.js. Keep negative coverage for revoked access and original python.log paths.
- Add tests/communication-modes.test.js, tests/participant-direct-roundtrip.test.js, tests/reader-log-privacy.test.js and tests/offline-publication-review.test.js. Exercise fresh and upgraded configurations with isolated synthetic records and real persistence. Compare schema before and after. Confirm no change to existing scoring formulas, legacy command definitions or signed import validity.
- Run targeted suites before full Node, project-local Python and authorized cross-platform CI. Rehearse rollback with synthetic backups. Restore prior mode without replaying unresolved deliveries. Obtain separate authorization for external sends, provider activation, deployment and release. No signed production release is implied by Phase 1.


## Standing rule for all remaining work

The owner authorized local implementation after Phase 1. At every checkpoint trace each input from caller, permissions and validation through persistence to every consumer, including replies, UI, retries, resets and upgrades. Fix related defects and make compatible improvements as they surface. Add regression coverage at both ends, exercise the full path and record the actual outcome. Preserve locks, privacy, schema and unrelated work. Track unresolved risks with their affected stage. This supersedes the initial pause on source edits.
Windows mode, runtime, gateway, publication, Discord and setup regression selection ran 458 tests with 454 passed, four skipped and zero failures. The Reader selection overlaps this run. No external providers were activated.
