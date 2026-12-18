# Implementation plan | Hybrid, Tunnel, Discord and Offline

[Audit matrix](README.md) · [Source references](source-index.md)

**Tunnel evidence rule.** Only `python.log` (including rotated or renamed copies) is explicitly prohibited as a file. Parse it locally. Send only selected typed battle measurements and required battle references. Never send raw lines, excerpts, account, personal or machine data from the log. This applies to retries and fallback. For other supported event evidence prefer sufficient extracted data. When partial parsing cannot satisfy the requirement, allow the complete file with participant confirmation. Show the purpose and warn that replays can contain player names. Required screenshots may be sent with consent. Validate each format and scope before intake.

## Architectural Decision Log

- [~] Direct browser recovery uses signed refresh every 25 seconds, immediate retry on reconnect and bounded backoff. Revocation clears the visible session. Reload still requires a fresh code. No credential or attachment is saved by the hosted page.
- [~] Local battle previews cover Damage, Kills, Credits, Ship XP and Free XP. Keep the latter three local because the catalog does not authorize automatic scoring. Preserve manual and screenshot review for other metrics. Verify the selected measurement alone reaches the host.
- [x] Hosted Reader manual values use the participant’s own submission ID, server-side policy, explicit source confirmation and the organizer review queue. All 25 manual catalog definitions were submitted and reviewed in the synthetic Windows test. The other 28 context-only entries remain excluded from claims. Three supplemental log values are visible locally and can be entered manually when allowed. Never promote Ship XP to Base XP.
- [x] Manual claims and their receipt commit together. A forced receipt failure rolled back both claim tables. Retrying unchanged values reused the receipt. Cross-participant lookup and changed values under an existing key were denied. A reviewed Credits correction reached the matching reconciled record.
- [x] [Workflow #134](https://github.com/pbrau014/dwbot3/actions/runs/50284399717) passed all five jobs at b44510db5ac0f92334f026851fbc9a2c1c718805. Windows and Ubuntu each passed protocol contracts with Node regression and integration, and Python regression. Windows read-only diagnostics passed. This supersedes the canceled #133.
  - Windows Node passed 1,883 with 43 skipped. Ubuntu Node passed 1,862 with 64 skipped. Both had zero failures. Each Python suite passed 46 tests and 16 subtests. Windows diagnostics passed all six tests.
- [x] Local Windows receipt recovery by request reference. Derive event and participant from the active session. Read only durable outcomes and the current participant-owned score. Do not resend evidence or reserve an ID during lookup. Browser and packaged replay retries check the exact package digest first. A confirmed receipt prevents another upload. Missing or pending requests can use the original idempotent delivery path. Windows focused regression passed 215 with 15 skipped. Chromium passed five consecutive recovery runs.
- [ ] Verify receipt recovery on Windows and Ubuntu branch CI and through an external tunnel. These changes postdate #134.

Local ReplayShark 1.1.3 testing on the Bremen fixture rejected measurements JSON and the 1,911-byte header for arena lookup and battle results. The intact 1,317,826-byte replay worked for arena lookup and raw and normalized results. Use the complete replay when this parser is required. Check upstream selection and downstream storage, scoring, retries and disclosure on every change.

**Scope.** Local edits and verification are authorized. Paths below are relative to src unless prefixed with tests/. “New” indicates a proposed file. Implement one independently verifiable slice at a time.

## Checkpoint record

- [x] Phase 1 source audit and implementation plan. File and line references describe the baseline.
- [~] A. Mode selection, first-run persistence under the instance lock, restart activation, credential gating and local pilot setup. Still verify all background jobs and organizer-reviewed synchronization before enabling offline recovery in production.
- [~] B. Custom HTTPS origins with explicit port opt-in, route persistence and readiness checks. Browser registration and one-use invites are implemented locally. External acceptance remains open.
- [~] D. Reader Damage and Kills use local extraction and typed intake. Organizer import accepts structured measurements for review. Verify remaining metrics, diagnostics and retries.
- [ ] C, E and F. Cross-channel receipts, broader operations, publication and platform acceptance remain open.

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
