# DWBot3 incomplete work

This is a functional-completeness inventory. The original scan started at `07671d60ad1b504b63a6195628eb64bd08b61c04` with existing local edits. B15-specific findings and line references use candidate `42743c3346158981239fcd93b146abab16c87cc2` unless stated otherwise. The two organizer log resolutions were implemented locally on `codex/organizer-log-review`, bringing over the relevant candidate endpoints.

## Priority findings

| Priority | Finding | User-visible impact | Completion check |
| --- | --- | --- | --- |
| Resolved | Organizer log import and approval controls | Submission evidence review now imports the selected log, shows the matched game and metric value, and approves the receipt for round scoring | Browser controls passed a local smoke test with stubbed responses. The actual import and approval routes passed a separate integration test against a migrated database. |
| Resolved | Fresh evidence for frozen events requiring an original `python_log` | Local organizer import retains the original when required, then verifies it again at approval and before scoring | A fresh synthetic participant replay passed through import, approval and scoring evidence. Regression coverage verifies that altered originals block approval and scoring. |
| High | Discord watcher setup and command availability can disagree | `/submit-replay` can appear before the runtime is able to attach the replay | Start the shipped organizer with incomplete and complete watcher settings and verify command availability, replay assignment, and `/match-status` in both cases |
| Medium | Organizer appeal list stops at the first 100 appeals | A newer appeal can exist in storage but remain inaccessible through the list | Create more than 100 cases and reach and resolve a case beyond page one |
| Medium | Parser and workbook reference provisioning is external to a clean checkout | A local verification or staged build can lack inputs present in CI or on this host | Build and exercise parsing and workbook verification from a clean, documented setup |

## Organizer flows

- **Log import and approval · resolved locally.** The submission evidence view calls the organizer import and approval routes, renders the matched map, mode, time and score value, and requires an approval reason. Approval assigns the result to its game for recalculation.
- **Required original log · resolved locally.** The organizer import stores the original in the local evidence store when the frozen policy requires it. Review and scoring verify the original's stored hash and its relationship to the replay, participant and frozen game. Optional policies still use a minimized receipt. Participant uploads still reject raw logs. The current score extractor supports Damage and Kills.
- **Appeal pagination.** `src/persistence/participant-appeal-cases-repository.js` orders by `received_at, appeal_id` and reads one extra row to set `hasMore`. The organizer route limits the list to 100 (`src/runtime/http-server.js:3267`). The UI renders the returned items (`src/ui/app.js:3019`) without a continuation or a status filter. The same UI explicitly notes when participant action history is truncated (`:2994`) and requests narrower submission filters at its search limit (`:2977`). Organizer audit paging already follows `nextCursor` (`:483`).

## Discord registration and dispatch

Compared registered definitions in `src/discord/discord-rest-client.js` with dispatch and handler paths in `src/discord/participant-viewer-gateway.js`. All 19 registered slash command definitions have handlers in the candidate.

| Area | Commands |
| --- | --- |
| Organizer and Reader | `/dwbot-health`, `/dwbot-view`, `/reader-update` |
| Participant views | `/my-score`, `/status`, `/receipt`, `/my-submissions`, `/my-appeals`, `/my-events` |
| Submissions and requests | `/report-values`, `/correct-result`, `/support-request`, `/submit-result`, `/submit-replay`, `/match-status`, `/submit-screenshot` |
| Event views | `/standings`, `/event-status`, `/schedule` |

- **Watcher readiness.** `src/runtime/http-server.js:3953` can construct a watcher from the game path while the replay toolkit is configured separately. `src/replay/post-match-watcher.js:450` needs the toolkit to attach. The managed gateway receives watcher integrations only for the matching configured guild (`src/runtime/publication-credential-runtime.js:249–269`). The normal organizer UI does not expose the game and toolkit settings. Expose readiness in setup or keep watcher-only commands unavailable until their dependencies are ready.
- **Legacy gateway mismatch.** The environment-only gateway construction (`src/runtime/publication-credential-runtime.js:235–245`) omits `participantOperationsService`, which the managed path supplies. If the legacy path is still supported, check that `/report-values`, `/correct-result` and `/support-request` are omitted or have their required service there. This was identified by wiring inspection on the candidate.
- **Replay relay setup.** Outbound replay delivery and inbound Discord intake use separate settings (`src/runtime/publication-credential-runtime.js:139–140,212–226`). Setting the outgoing relay alone does not configure the incoming source. Check the shipped setup path for entering and confirming both sides when using intake.
- **Interactions and listeners.** No application-created button or select-menu `custom_id`, modal open, or matching component/modal dispatcher was found in active code. The gateway filters for application commands (`participant-viewer-gateway.js:449`) and handles `INTERACTION_CREATE`, plus conditional `MESSAGE_CREATE`. The latter connects to replay intake and catch-up. No orphaned component ID or modal handler was established. `/dwbot-view` is wired in this candidate.

## Placeholders, empty handlers, and unwired code

- **Unreferenced reward helper.** `src/domain/reward-breakdown.js:34` exports `deriveReceivedForBattleDisplayCandidate`. The filename and export have no active caller in `src`, `scripts`, or `tests`. Verify whether the intended reward display should use it before assigning implementation work.
- **Stale log-review utility.** `scripts/check-log-only-review.mjs:11–17` assumes external scratch fixture paths. It also sends raw `battleLog` through the now-rejected intake path. If this tool is still used, give it explicit inputs and route it through the current receipt flow.
- **Host-specific synthetic tools.** `scripts/complete-synthetic-approved-pilot.mjs:448` and `scripts/run-synthetic-installed-operational.mjs:450` contain the fixed path `C:/Python315/python.exe`. Running those tools on a different Windows installation can fail before exercising their intended flow.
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
