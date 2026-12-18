# Batch 2 functional closeout

Local candidate based on 1b099e3e168426e092465b8d4b3befe03159365d on codex/organizer-log-review. This supplements the earlier incomplete-work inventory. Workflow 128 predates these local changes.

## Live checks

- PASSED. A separate Batch 2 participant Gateway connected to Discord, completed history catch-up, then received one synthetic replay in the approved private replay-intake channel. The observer suppressed slash interactions on this second socket. Registration stayed disabled. No manual handler invocation or message-history requests after posting. Webhook and MESSAGE_CREATE IDs both 1583382987121098955. Event B2IN06BEB0CB produced one review_required receipt 1f3769ba-be2f-4202-9394-aad1810e9b66. Retained bytes matched SHA-256 ad9e68b7f3e289e4a8764fa5b0b8b7902bb85902f684399f5c77f2dd14a40a20. Temporary gateway closed.
- PASSED. The earlier organizer returned ready and Discord connected. Tailscale Funnel and local port 59135 returned the same ready Reader instance from /healthz. Host check only. No new guest enrollment or signed update.
- PASSED locally. Real replay bytes through createPostMatchWatcher.attach, production createToolkitResultsParser, ReplayShark CLI and statusFor returned 14 players, complete, source replayshark. Repeated interaction returned the same arena. No real participant file was transmitted. Earlier live slash tests used a synthetic parser. A real private replay over Discord remains untested.

## Corrections and local proof

- Reader ZIP export initially lacked the local runtime manifest. With DWBOT_TEST_PARTICIPANT_RUNTIME_ROOT supplied, Windows PowerShell then failed archiving a deeply nested HTML resource. Shortened the internal UUID directory name and preserved the public ZIP name. Same export, integrity and cleanup test passed.
- Organizer appeal queue now pages by received time and appeal ID, scopes the cursor to the event, retains the page on save and shows stored deadline extensions. Created 102 equal-time cases, verified no duplicate or omitted IDs, rejected a cross-event cursor and malformed input, fetched page two via authenticated HTTP and recorded a denial. An in-memory DOM exercise verified forward, back and event reset. No live appeal was modified.
- Replaced the obsolete log-only scratch command with isolated organizer receipt, approval freshness, candidate and submission regression suites. It no longer exercises historical raw-log submission. Two pilot scripts now use configurable project or packaged Python paths. Syntax and interpreter resolution checked. Live pilot publication was not repeated.
- Windows Node 26.15.0 from the staged runtime, with project-local Python environment and staged participant runtime. PowerShell default Node was 26.13.1. No runtime pins changed.
- node --test tests/discord-replay*.test.js tests/participant-viewer*.test.js tests/participant-operation-runtime.test.js tests/organizer-log-evidence.test.js tests/python-log-candidate-parser.test.js tests/windows-application-stage.test.js tests/windows-installer*.test.js tests/*appeal*.test.js tests/discord-event-closeout.test.js passed 181 of 181, including isolated reinstall and uninstall coverage.
- node scripts/check-log-only-review.mjs passed 51, failed 0, skipped 13 held legacy cases. Suites overlap.

## Remaining boundaries

- Current watcher proof used the local test CLI. Persistent installation and watcher configuration on the target organizer remain open. Set DWBOT_WOWS_GAME_DIR and DWBOT_REPLAYSHARK_EXECUTABLE to absolute paths for the organizer process, restart it and verify setup readiness. The CLI must support battle-results.
- The Windows staging policy explicitly excludes game definitions pending redistribution rights. Exact-schema build 13533378 needs approved local constants and provenance. The corrected workbook and formula inventory are external verification inputs. No redistribution or change to scoring semantics was made.
- The reward-breakdown helper remains unreferenced. No required consumer was established. Outbound replay forwarding, raw participant log intake and OCR remain held.
- New Windows and Ubuntu CI, final installed package acceptance, independent source integrity and release sign-off remain separate gates. No commit, push or merge. Pre-existing edits preserved.

## Local SHA-256 evidence

- .tmp-test-db/b14/batch2-auto-check.mjs  5DFF653034A41EAF2633A213D7FD4DC108DC05EB417A3F7FB3012A9304AEF41B
- .tmp-test-db/b14/closeout-regression.log  BC187BD7E2A2138A47A7381F1DC84C919B3C3F8C9B88374499BE277C5AA377C0
- .tmp-test-db/b14/closeout-final.log  CEC1DFD84ACB123D0758505DF489ED67744B8FEA2581814416BE581A88C9D978
- .tmp-test-db/b14/closeout-expanded.log  E8DFDB3BC8F85D6639FF86FA8C9A33911D2F8F385AE599DD45138E8280C217C0
- .tmp-test-db/b14/closeout-log-review.log  5E2CF16924DCC24B36FCA4CF862CB4484C29ECAA7171EFEB1AF11EC17B1EA1A1

## Release preparation follow-up

The local CLI and its license notices are installed under ignored data/tools/replayshark-v1.1.3. Run scripts/start-local-replay-organizer.ps1 -CheckOnly for offline checks. Run without the switch after stopping the previous organizer to start the installed Windows organizer with process-only paths. Windows AutoStart remains unchanged. DWBOT_GAME_DATA_ROOT points to the parent of the build-specific directories. No CLI, game definitions or private replay is packaged. The owner opted to keep real battle data local.

The launcher preflight passed on this host. Python bridge unittest discovery passed 22 cases including external schema, bad provenance, altered bytes and relative path rejection. Node 26.15.0 passed 14 tests across replay-parser, discord-replay-readiness and participant-appeal-cases-repository. The local environment lacks Python jsonschema. The pipeline record passed the Node AJV schema check. Cross-platform results and installer receipts follow separately.

## Checkpoint A

- The organizer discovers the local ReplayShark CLI under its data directory at tools/replayshark. On Windows it checks the standard Games and Steam directories for the World of Warships executable. Explicit paths take precedence. The organizer still applies its watcher readiness checks.
- Place approved game definitions and provenance in game-data/<build> under the organizer data directory. The parser verifies the pinned source digest and provenance. Redistribution remains excluded. The live service has not been switched to the new candidate.
- The project, CI, and Windows package pins agree on Node 26.15.0. The host shell default and an existing policy edit still mention 26.13.1. Tests use the pinned executable. The policy edit is preserved for separate review.
- Inventory reconciliation. Appeal paging, the stale log-review utility, and hardcoded pilot interpreter paths are resolved by 215bc7f. Workbook fixtures remain pinned CI inputs. The unused reward helper has no demonstrated required consumer. Outbound relay and legacy raw-log intake stay on hold.
- Local Windows regression. The replay parser, Discord readiness, organizer evidence and path discovery suites passed 19 tests. Live synthetic webhook intake created exactly one review-required receipt a83caf72-4925-48e6-a4ee-deb55d5e91a5 from Gateway message 1583390076103036940 with zero history requests after posting. The real replay parse and scoring checks were separate. A single live Discord run through production parsing, approval, scoring and standings remains open without a shareable game-generated replay.
