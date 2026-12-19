# DWBot3 incomplete work

This is a functional-completeness inventory. The original scan started at `07671d60ad1b504b63a6195628eb64bd08b61c04` with existing local edits. B15-specific findings and line references use candidate `42743c3346158981239fcd93b146abab16c87cc2` unless stated otherwise. The two organizer log resolutions were implemented locally on `codex/organizer-log-review`, bringing over the relevant candidate endpoints.

## Current disposition

Use the [master plan](docs/MASTER_PLAN.md#ordered-local-follow-up-and-traceability) for progress and candidate evidence. Historical closeouts below retain their original scope.

- Measurement approval replaces original-file intake even for frozen evidence requirements. Historical log-only rows are informational. Do not restore legacy approvals.
- Watcher registration, inbound webhook checks, legacy command reconciliation and appeal paging retain their existing implementations. Outbound forwarding stays on hold. Current command coverage and unverified equivalents are in the master plan.
- Retain the reward helper as a test-only calculation. Its display value cannot enter scoring. Synthetic tools, placeholders, environment settings and dynamic modules have no new actionable defect from this follow-up.
- Game constants, ship data and workbook fixtures are external prerequisites. Use authorized, exact-build game data (DWBOT_GAME_DATA_ROOT points to the parent of build directories) and the corrected workbook for validation. Do not package unlicensed data or infer that a clean machine has it.

## Current communication follow-up

The earlier Batch 1 descriptions below are historical. The current Reader keeps python.log local and sends confirmed, allowed measurements only. Neither local prefill nor a retry authorizes sending original logs. Supplemental claims remain subject to organizer review. See [current implementation and remaining gates](docs/architecture/tunnel-communication/implementation.md).

## Priority findings

| Priority | Finding | User-visible impact | Completion check |
| --- | --- | --- | --- |
| Resolved locally | Organizer measurement and approval controls | Submission evidence review displays the matched game and a typed measurement, then approves the measurement receipt for round scoring. The raw log stays on the participant device. | Browser controls and the receipt services have local coverage. The offline Bremen run exercised approval and scoring using a real replay and a synthetic measurement. |
| Resolved locally | Fresh evidence for frozen events requiring `python_log` | The organizer verifies the approved measurement against the participant, retained replay and frozen occurrence. Scoring verifies the receipt and any selected correction history. | Offline Bremen passed with a required log policy. Regression tests cover valid corrections, broken correction history and evidence changes. |
| Resolved | Discord watcher and command readiness | The organizer shows game-directory and ReplayShark readiness. Only a ready watcher enables `/submit-replay` and `/match-status` in the configured guild. | Local startup tests verified missing, invalid, and usable paths and removal of stale watcher commands. |
| Resolved | Independent inbound Discord replay intake | The organizer can verify the configured guild, channel, and webhook while outbound forwarding remains on hold. | Local runtime tests covered inbound-only configuration, invalid settings, and a webhook mismatch. |
| Resolved | Legacy Discord gateway command reconciliation | Legacy startup prunes stale slash commands that need participant operations while preserving other guild commands. | Local startup tests covered successful pruning, preserving an unrelated slash command and a context-menu command, and Discord denying command removal. |
| Resolved locally | Organizer appeal pagination | Next and Previous controls use the event cursor. | A local UI handler check reached case 101 and returned to page one. The repository/API regression resolved a case beyond the first page. |
| Medium | Parser and workbook reference provisioning is external to a clean checkout | A local verification or staged build can lack inputs present in CI or on this host | Build and exercise parsing and workbook verification from a clean, documented setup |

## Batch 1 closeout

Batch 1 is closed for commit `b6c8971b259e3fb6985520a51984b826b7985780` on `codex/organizer-log-review`, rebased onto verified B15 commit `42743c3`. [GitHub Actions workflow #127](https://github.com/pbrau014/dwbot3/actions/runs/50236447030) passed all five jobs.

| Platform | Passed jobs |
| --- | --- |
| Windows | [Python regression](https://github.com/pbrau014/dwbot3/actions/runs/50236447030/job/154938507387), [protocol contracts](https://github.com/pbrau014/dwbot3/actions/runs/50236447030/job/154938507426), [read-only diagnostics](https://github.com/pbrau014/dwbot3/actions/runs/50236447030/job/154938507091) |
| Ubuntu | [Python regression](https://github.com/pbrau014/dwbot3/actions/runs/50236447030/job/154938507353), [protocol contracts](https://github.com/pbrau014/dwbot3/actions/runs/50236447030/job/154938507393) |

Batch 2 is separate from the commit verified in workflow #127.

## Batch 2 closeout

Batch 2 is closed for commit `1b099e3e168426e092465b8d4b3befe03159365d` on `codex/organizer-log-review`. [GitHub Actions workflow #128](https://github.com/pbrau014/dwbot3/actions/runs/50241105544) passed all five jobs.

| Platform | Passed jobs |
| --- | --- |
| Windows | [Python regression](https://github.com/pbrau014/dwbot3/actions/runs/50241105544/job/154953651623), [protocol contracts](https://github.com/pbrau014/dwbot3/actions/runs/50241105544/job/154953651730), [read-only diagnostics](https://github.com/pbrau014/dwbot3/actions/runs/50241105544/job/154953651737) |
| Ubuntu | [Python regression](https://github.com/pbrau014/dwbot3/actions/runs/50241105544/job/154953651245), [protocol contracts](https://github.com/pbrau014/dwbot3/actions/runs/50241105544/job/154953651608) |

The local Windows regression run completed with 196 passes, 13 existing skips, and no failures. The final focused Discord and runtime run passed all 47 tests. Organizer startup tests used a local HTTP server and database with synthetic Discord responses.

### Batch 2 live Discord follow-up

- **Legacy command pruning passed against Discord.** Isolated Batch 2 legacy startup removed `/report-values`, `/correct-result`, `/support-request`, `/submit-replay` and `/match-status` when their services were unavailable. Unrelated guild command IDs and types were preserved. All five removed command definitions were restored and confirmed by a fresh inventory. The test isolated the Gateway socket while using live Discord REST.
- **Inbound webhook and replay retention passed.** Discord verified the configured text channel and incoming webhook independently of forwarding. One synthetic replay was sent to the approved private intake channel. The actual Discord message `1583378572834242670` was read back and passed to Batch 2's intake handler in an isolated database. Submission `4a1fd7a9-ba4f-4a1b-b298-b805cdafea70` reached `review_required`. The retained bytes matched SHA-256 `91753f66bba2cd0a0f73c5c0e88bb127259d36b0ec93270daf6cea4fa1b4b808`. Retry reused the receipt and a mismatched webhook ID was ignored. Automatic delivery from the Gateway socket was outside this check.
- **ReplayShark local preflight passed.** The hash-verified WoWs Toolkit 1.1.3 Windows CLI archive supplied `replayshark.exe`. It decoded a local replay into an arena and 14 player records. That replay stayed on the host.
- **Live slash commands passed with a synthetic fixture.** The earlier organizer was stopped while the VM user `bird_boy` ran both commands in `#tournament-chat` against the Batch 2 gateway and watcher. `/submit-replay` retained the expected file, recorded one interaction receipt, and showed a private partial scoreboard for arena `91822026`. The archived SHA-256 matched the fixture, `4d3c08b151aed1542bc1dde799bec2dba90815eeb6677948bd3983cb1a4323cb`. `/match-status` returned the same private scoreboard and left the receipt count at one. The first upload attempt failed because the isolated runner did not supply its fetch dependency. The retry passed after the runner was corrected. The slash test used a synthetic toolkit response. The real ReplayShark decode was verified separately on the host.
- **Earlier organizer restored.** The temporary Batch 2 gateway was stopped. The earlier organizer reopened its Reader listener on port `59135` and its health endpoint reported GhostFace connected after Discord's registration rate limit cleared.

## Organizer flows

- **Log import and approval · resolved locally.** Historical Batch 1 behavior before measurement-only intake. The submission evidence view called the organizer import and approval routes, renders the matched map, mode, time and score value, and requires an approval reason. Approval assigns the result to its game for recalculation.
- **Frozen log requirements.** The organizer reviews a structured measurement matched to the retained replay and frozen game. Scoring verifies the approved receipt. The original log stays on the participant device.
- **Appeal pagination resolved locally.** The 100-row limit is per page. The organizer uses the last appeal ID as the next cursor and retains earlier cursors for back navigation. See tests/participant-appeal-cases-repository.test.js.

## Discord registration and dispatch

Compared registered definitions in `src/discord/discord-rest-client.js` with dispatch and handler paths in `src/discord/participant-viewer-gateway.js`. All 19 registered slash command definitions have handlers in the candidate.

| Area | Commands |
| --- | --- |
| Organizer and Reader | `/dwbot-health`, `/dwbot-view`, `/reader-update` |
| Participant views | `/my-score`, `/status`, `/receipt`, `/my-submissions`, `/my-appeals`, `/my-events` |
| Submissions and requests | `/report-values`, `/correct-result`, `/support-request`, `/submit-result`, `/submit-replay`, `/match-status`, `/submit-screenshot` |
| Event views | `/standings`, `/event-status`, `/schedule` |

- **Watcher readiness · resolved.** Organizer setup shows whether the game directory and ReplayShark executable paths are ready, missing, invalid, or inaccessible. Startup validates both paths before supplying the watcher to the configured Discord guild. A local evidence watcher can still run without the toolkit. Discord startup reconciles stale watcher commands when the required capability is unavailable.
- **Legacy gateway reconciliation · resolved.** The legacy gateway removes stale `/report-values`, `/correct-result`, and `/support-request` slash commands before connecting, even when command registration is disabled. The managed gateway continues to register its supported participant commands. A Discord refusal to prune leaves the gateway unavailable while the organizer stays online.
- **Replay relay and inbound intake · resolved.** The outbound forwarding control remains on hold. Organizer setup documents the inbound environment settings and offers a read-only Discord check of the configured text channel and incoming webhook. Missing or invalid intake configuration does not block an otherwise configured legacy viewer gateway.
- **Interactions and listeners.** No application-created button or select-menu `custom_id`, modal open, or matching component/modal dispatcher was found in active code. The gateway filters for application commands (`participant-viewer-gateway.js:449`) and handles `INTERACTION_CREATE`, plus conditional `MESSAGE_CREATE`. The latter connects to replay intake and catch-up. No orphaned component ID or modal handler was established. `/dwbot-view` is wired in this candidate.

## Placeholders, empty handlers, and unwired code

- **Unreferenced reward helper.** `src/domain/reward-breakdown.js:34` exports `deriveReceivedForBattleDisplayCandidate`. No runtime caller. tests/local-reconciliation.test.js covers incomplete modifiers, mismatched battles and display-only calculations.
- **Log review utility updated.** scripts/check-log-only-review.mjs now runs isolated receipt and parser suites.
- **Synthetic tools.** The earlier fixed Python executable path has been removed from both pilot scripts.
- **Marker and fixture triage.** No actionable `TODO`, `FIXME`, `XXX`, `NotImplementedError`, or Python `pass` was established in active application handlers. `scripts/run-offline-tests.ps1:30` contains a diagnostic reminder. Browser input placeholders, optional callback defaults, ignored cleanup failures, and synthetic Discord IDs in tests or pilot helpers were present. No production handler was found using a fixture identity. `src/runtime/public-feed-server.js` is an explicit feature hold with test coverage. The runtime feature state also records deliberate holds for replay score extraction and screenshot OCR.
- **Dynamic entry points.** CLI entry points, SQL migrations, Python bridges, browser modules served through HTTP aliases, and generated launcher paths were checked before treating a file as unreferenced. For example, the browser questionnaire module resolves through an explicit route in `src/runtime/http-server.js:138`.

## Broken or externally provisioned references

- **Replay parser resources.** `src/replay/python/replay_parser_bridge.py:46` references the build-specific `battle-results-constants.source.json` and its provenance companion under `data/reference/game-data/13533378/`. Those files are absent from the candidate tree, available on this host, and provisioned in CI (`.github/workflows/ci.yml:177`). `scripts/windows-application-stage.js` does not copy that reference directory as part of its normal staging list. Verify how an installed, clean copy obtains them before treating the exact-schema replay path as available offline.
- **Workbook inputs.** The corrected workbook and formula inventory used by workbook verification are provisioned through CI (`.github/workflows/ci.yml:50–90`) and are absent from the candidate tree. A clean local run needs the same fixture setup. This is a provisioning dependency, with no CI failure inferred from the missing tracked files.
- **Environment settings.** The candidate does not track a `.env` file. Optional settings and Windows Credential Manager are part of the runtime configuration. The actionable setup gap concerns `DWBOT_WOWS_GAME_DIR`, `DWBOT_REPLAYSHARK_EXECUTABLE`, `DWBOT_ENABLE_DISCORD_REPLAY_INTAKE`, `DWBOT_DISCORD_REPLAY_INTAKE_CHANNEL_ID`, and `DWBOT_DISCORD_REPLAY_INTAKE_WEBHOOK_ID`. Values were not inspected. No general unresolved active application import or missing handler target was established beyond the resource and wiring findings above.

## Scan coverage and limits

| Area | Method |
| --- | --- |
| `src/discord`, `src/runtime`, `src/ui` | Registration-to-dispatch comparison, listener and component searches, environment settings and UI-route cross-references |
| `src/application`, `src/persistence`, `src/domain`, `src/replay` | Marker and import inventory, targeted reads of evidence, scoring, pagination, and parser code |
| `scripts`, `config`, `packaging`, `.github`, `tests`, `data`, `docs` | Entry points, fixture and dependency provisioning, candidate inventory, and targeted test or setup references |
| Archives, historical patches, generated outputs, and copied reference collections | Names and targeted reference checks only. No full legacy audit |

The candidate inventory scanned 789 tracked text files using targeted searches. Build outputs, virtual environments, dependency trees, Git internals, and Python caches were excluded. Findings reflect code inspection and existing evidence. This scan did not rerun tests, live Discord interactions, or workflow #126.
