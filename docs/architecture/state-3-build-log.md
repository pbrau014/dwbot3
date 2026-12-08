# STATE 3 - Implementation build log

- Current pipeline state: `STATE_5`
- Permission: `USER_EXECUTED`
- Branch: `feature/dwbot3-direct-comms`
- HEAD before this implementation batch: `0416ec5f6185a7a72f3222197c3d2837f84195b9`
- Current HEAD: `f127b577eec88b47ab674a7020814bcfcd798f68`
- Working tree: contains the pre-existing verification/script changes and this authorized follow-up; no commit or push
- Gate 4: `PASSED`; Gate 5: `PASSED` based on the operator's explicit approval recorded in `pipeline-state.json`. Hosted CI and deferred resilience drills remain unverified.

## Final adapter and UI continuation

- `src/runtime/websocket-transport.js`
  - Adds a `ws`-based RFC6455 adapter with bounded payloads, compression disabled, text-only application frames, validated heartbeat pongs, and bounded connection cleanup.
- `src/runtime/direct-communication-server.js`, `src/application/direct-communication-session.js`
  - Connect the adapter to the authenticate-before-upgrade gate and per-message authorization/session engine. The loopback server retains its fail-closed handler requirement and exposes a teardown kill switch; response envelopes are validated before transport send.
- `src/runtime/http-server.js`, `src/ui/app.js`
  - Add administrator-session-protected direct-communications status and kill-switch endpoints, plus a desktop administration panel for status, enrolled-device listing, revoke, and session shutdown. No credentials or invite codes are returned to renderer state.
- `src/runtime/windows-account-context.js`, `src/runtime/windows-credential-store.js`, `src/runtime/cloudflare-tunnel-lifecycle.js`
  - Inspect only the current Windows user SID with a fixed absolute `whoami.exe` path, retain only a SHA-256 fingerprint, bind Cloudflare credential snapshots to that context, and have the lifecycle default to the snapshot validator. Unsupported or changed contexts fail closed.
- `src/runtime/cloudflare-ddns-adapter.js`
  - Adds an opt-in Cloudflare DNS record updater using the fixed API origin, exact configured hostname/record IDs, public-address validation, per-update authorization, account-context checks, redirect rejection, and in-memory token headers.
- `src/runtime/public-dns-resolver.js`, `src/runtime/external-vantage-http-adapter.js`, `src/runtime/route-network-diagnostics.js`, `src/runtime/https-edge-policy.js`
  - Add cancellable injectable A/AAAA resolution, a hostname-allowlisted challenge HTTP adapter, and composition with existing verification policies. Loopback HTTP is permitted only with the explicit test-only flag; no adapter is invoked automatically and local results never establish external reachability.
- `tests/windows-env.Tests.ps1`
  - Fixes Pester 6 scoping/null-path handling and verifies the local Git top-level; `origin` is checked only when configured. PowerShell AST parsing passed; Pester was not executed.
- `tests/messaging/direct-communication-server.test.mjs`, `tests/networking/windows-account-context.test.mjs`, `tests/networking/route-network-adapters.test.mjs`, `tests/networking/cloudflare-tunnel-lifecycle.test.mjs`, `tests/organizer-setup-api.test.js`, `tests/credential-store.test.js`
  - Add loopback, fake-identity, injected HTTP/DNS, account-context, admin API, and kill-switch tests.
- `.github/workflows/ci.yml`
  - Adds the account-context and route-adapter tests to the focused offline workflow.
- Verification: focused offline suite **153 tests, 152 passed, 0 failed, 1 skipped, 0 TODO**; Node schema **11/11**; Python contracts **13/13**.
- Pipeline transition: `STATE_4` (`TEST_AND_SCRIPT_GEN`) was entered under the user's prior authorization after the requested automated suites passed. The operator reported Pester 6.3.0 passed (6 passed, 0 failed), and the build-specific replay provenance metadata was added after the source hash was verified. The full Python suite then passed 34/34; Gate 4 is `PASSED`. Hosted CI was not run.

## Implemented in this batch

- `src/application/direct-communication-foundation.js`
  - Enforces the protocol schema's closed envelope shape, UUIDs, bounded payload properties, and integrity-field limits.
  - Adds deterministic, capped exponential retry backoff with injected jitter.
- `src/application/direct-communication-protocol.js`
  - Adds administrator-authorized, single-use enrollment invites with expiry, proof of possession, per-participant rate limits, Ed25519 public-key metadata, key rotation, revocation, short-lived bearer sessions, per-message authorization, clock-skew checks, and replay/sequence rejection.
  - Adds an HTTP `upgrade` gate that rejects invalid WebSocket handshakes before calling the application upgrader.
  - Adds an SQLite inbox/outbox repository with idempotency, transactional writes, fail-closed queue policy, secret-field/value screening, bounded payloads, ACK state transitions, and capped durable retry scheduling.
  - Adds allowlist-only direct-communication diagnostics.
- `src/persistence/migrations/0093_direct_comms_inbox_outbox.sql`
  - Adds protocol inbox/outbox and enrollment/session/identity/replay tables through the existing numbered migration system, including indexed due-time and bounded retry metadata. The existing migration runner creates a verified `VACUUM INTO` safety copy before applying a pending migration to an initialized database.
- `src/runtime/https-edge-policy.js`
  - Adds proxy-header trust checks, certificate hostname/validity results, CGNAT/private-WAN classification, bounded injected DNS propagation checks, and genuine external-vantage status that remains `NOT VERIFIED` without independent confirmation.
  - Adds an owner-side TLS probe that retains Node's default CA and hostname verification, bounds the handshake, and rejects DNS answers that are private, reserved, malformed, or mixed with public addresses. It is not external-route evidence.
- `schemas/protocol-v1.schema.json`
  - Factors conditional ACK field schemas into `$defs` and references them from the `MESSAGE_ACK` branch's local `properties`, preserving strict validation while satisfying Ajv `strictRequired`.
- `tests/windows-env.Tests.ps1`
  - Adds read-only Pester diagnostics for Windows and PowerShell versions, Node.js, Python, the DWbot3 GitHub remote, and temporary-path isolation. It was parsed but not executed by the agent.
- `.github/workflows/ci.yml`, `docs/installation-and-operations.md`
  - Adds the complete focused Track 1–3 test list to CI and documents the manual read-only diagnostics command and the deferred host-operation boundary.
- `src/application/direct-communication-session.js`
  - Adds a transport-injected session processor with per-message authorization, bounded envelope parsing, monotonic ACK handling, 27-second heartbeat/pong tracking, bounded reconnect backoff, and kill-switch teardown.
- `src/runtime/cloudflare-tunnel-lifecycle.js`
  - Adds an opt-in named-Tunnel lifecycle with explicit exposure consent, loopback gateway readiness, credential-context callbacks before lookup/use, an in-memory `TUNNEL_TOKEN` child environment, bounded retries, redacted status, endpoint notifications, and kill-switch handling.
- `src/runtime/provider-process-supervisor.js`
  - Adds the Cloudflare token environment allowlist and bounded cleanup on failed starts; provider executables and argument arrays remain fixed/validated.
- `tests/networking/cloudflare-tunnel-lifecycle.test.mjs`, `tests/messaging/direct-communication-session.test.mjs`
  - Add deterministic fake-based coverage for Cloudflare lifecycle/notification behavior and the session, heartbeat, ACK, reconnect, and kill-switch behavior.
- `tests/networking/track2-caddy-edge.contract.test.mjs`
  - Adds a check that a private DNS answer is rejected by the owner-side TLS probe before TLS verification can succeed.
- `src/runtime/support-bundle.js`, `src/runtime/http-server.js`
  - Include only allowlisted, sanitized Tailscale connection status in support diagnostics; support schema version is now 3.
- `tests/networking/track1-provider-lifecycle.contract.test.mjs`, `tests/networking/track2-caddy-edge.contract.test.mjs`, `tests/messaging/track3-shared-foundation.contract.test.mjs`
  - Replaced the 26 `test.todo` placeholders with deterministic tests for available behavior. These tests do not establish that every requested acceptance feature is implemented.
- `tests/contracts/python/test_pipeline_state.py`, `docs/architecture/pipeline-state.schema.json`, `scripts/validate-pipeline-state.mjs`
  - Reconciled the copied engineering-kit pipeline validator/schema/tests with this repository's existing `STATE_0`-`STATE_5` pipeline. No human approval was created.
- `.gitignore`
  - Specifically allows the requested `docs/architecture` pipeline and state reports to appear in Git status rather than silently remain ignored.
- `.github/workflows/ci.yml`
  - Runs the offline Node schema suite, Python contracts, expanded focused Track 1–3 suite, and read-only Windows Pester diagnostics with least-privilege hosted runners.
- `tests/persistence.test.js`
  - Updated migration-backup test expectations for migration `0093`.
- `src/runtime/direct-communication-server.js`, `src/runtime/http-server.js`, `src/application/role-access-policy.js`
  - Added an opt-in, loopback-only enrollment/upgrade listener, administrator-protected device management routes, explicit HTTPS-origin configuration, and orderly shutdown. The application message handler remains an injected dependency and is not supplied by the default desktop runtime.
- `src/runtime/provider-process-supervisor.js`
  - Added injected process supervision for fixed Tailscale/cloudflared executable names, safe argv/environment handling, bounded process-tree cleanup, restart, and kill-switch behavior. The Cloudflare lifecycle consumes this supervisor, but runtime account-context validation and control wiring are still missing.
- `src/runtime/windows-credential-store.js`, `src/runtime/windows-credential-helper.ps1`, `tests/credential-store.test.js`
  - Added the protected Cloudflare token credential name and provider credential snapshot support. No PowerShell helper was executed and no Windows credential was read or changed.
- `tests/messaging/direct-communication-server.test.mjs`, `tests/networking/provider-process-supervisor.test.mjs`, `tests/organizer-setup-api.test.js`, `tests/role-access-policy.test.js`
  - Added deterministic loopback, fake-process, authorization, and lifecycle checks for the additions above.
- `tests/messaging/track3-shared-foundation.contract.test.mjs`
  - Verifies inbox secret/size rejection and outbox retry scheduling, expiry rejection, and bounded retry exhaustion.

## Deliberately incomplete / gated

- The default desktop runtime remains disabled. The opt-in handler added in the follow-up below only dispatches event-bound signed snapshot reads and heartbeat pings; it rejects other message types. No public listener was started.
- Registry persistence is available when constructed with the migrated SQLite connection. The opt-in HTTP runtime exposes administrator-protected device APIs, and the desktop UI now provides device listing/revoke and session kill-switch controls when direct communications are enabled. Enrollment approval/suspension remains unimplemented.
- Tailscale remains the only managed provider wired to the existing setup controls. The Cloudflare named-Tunnel lifecycle now consumes the snapshot-bound Windows account-context validator, but no Cloudflare tunnel is started or exposed through the UI. Endpoint notification has a bounded callback interface, but no end-to-end notification/ACK flow is wired. ngrok remains unsupported.
- The session processor and heartbeat/reconnect engine have a `ws` RFC6455 transport adapter and protected desktop controls. The opt-in loopback enrollment/upgrade server can use the concrete signed-snapshot handler when its separate application-handler flag is explicitly enabled. Device listing/revoke and session kill-switch controls are available; enrollment approval/suspension workflows remain unimplemented.
- The owner-side TLS probe uses Node's default certificate trust and hostname verification and rejects private/reserved DNS answers. The separate PEM inspection helper still reports chain trust as unverified unless a trusted verifier is injected. No Windows certificate-store integration or live TLS probe was run.
- DDNS, DNS-resolution, and external-vantage adapter modules are implemented with explicit configuration, injected transports, and fail-closed evidence validation. Automated coverage uses fakes or a loopback-only HTTP fixture; no Cloudflare API, public DNS, or independent external vantage was contacted.
- The direct route remains operator guidance plus pure policy helpers; no Caddy process, certificate, firewall, DNS, or external route was configured.
- Migration safety-copy and rollback tests passed in the persistence suite using temporary test databases; live application recovery and OneDrive data were not exercised. SQLite protocol repository tests use `:memory:`.
- Windows Credential Manager support now binds a Cloudflare credential snapshot to a read-only account fingerprint. No Windows credential was read or changed by this task.
- The read-only Windows Pester suite was reported by the operator as **6 passed, 0 failed**; the agent did not execute it. The CI workflow was updated but not run in GitHub Actions.

## Safety and verification boundary

- No `.ps1` file was executed.
- No dependency installation, host ACL/service/firewall/DNS/router/certificate/credential change, tunnel activation, public listener, commit, or push occurred.
- Tracked runtime SQLite databases and live OneDrive data were not opened.
- Protocol repository tests use in-memory SQLite. An earlier file-backed persistence attempt under `.tmp-test-db` was rejected by the production path guard; the later persistence suite passed using OS temporary test directories, outside the synchronized checkout.
- Full root `npm test` was not run because some tests execute PowerShell scripts and others rely on environment-specific data paths.

## Verification result

- Latest focused offline Track 1–3 suite after Track 3 handler wiring: **173 tests, 172 passed, 0 failed, 1 skipped, 0 TODO**; exit code 0; duration 34.896 s. Command includes Track 3 handler, gateway, and runtime opt-in coverage and is recorded in `state-4-verification.md`.
- JavaScript syntax checks, JSON parsing, and `node scripts/validate-pipeline-state.mjs --for STATE_4`: passed.
- The 26 Track 1–3 `test.todo` scaffolds are no longer present; the focused run reports 0 TODO.
- Node protocol JSON Schema contract: **12 passed, 0 failed, 0 skipped**; command: `node --test tests/contracts/node/contract-protocol-v1.test.mjs`; exit code 0; latest duration 0.348 s. Ajv strict mode compiles the schema, including host-originated response envelopes.
- Python protocol and pipeline contracts: **13 passed, 0 failed** with Python `3.15.2`, pytest `9.2.0`, and jsonschema `4.26.0`; command: `python -m pytest -q tests/contracts/python`; exit code 0; latest duration 0.15 s. Dependencies were installed by the human operator.
- Pester suite: The operator reports running Pester 6.3.0 manually with **6 passed, 0 failed**. The agent did not execute the suite; the new test file had also passed PowerShell parser validation.
- The complete root JavaScript test command was not run because it includes Windows tests that execute PowerShell scripts or change host ACL/installer state. No `.ps1` was executed.
- `node scripts/validate-pipeline-state.mjs --for STATE_4`, `git diff --check`, and the focused test-source TODO search passed. The validator confirms the state lock only, not implementation completeness.
- The CI workflow was not run on GitHub Actions, and a local YAML parser was not available.
- The pipeline is at `STATE_4`; Gate 4 is `PASSED` after the full Python suite passed 34/34 and the operator-reported Pester result of 6 passed, 0 failed. Hosted CI was not run. Public route and provider acceptance remain `NOT VERIFIED`.

## Authorized Track 3 application-handler follow-up

- The user authorized a temporary `STATE_3` / `AUTHORIZED_BRANCH_WRITE` transition; after implementation, focused tests, and final pipeline validation, the pipeline returned to `STATE_4` / `TEST_AND_SCRIPT_GEN`.
- `src/application/track3-message-handler.js` dispatches only authenticated, event-bound `SNAPSHOT_REQUEST` messages through the read-only gateway. It returns a signed `SNAPSHOT_DELIVER` plus correlated `MESSAGE_ACK`, answers bounded heartbeat pings, rejects unsupported payloads/types, and cuts off dispatch under the kill switch.
- `src/application/participant-read-only-gateway.js` rechecks active event roster membership for enrolled device identity and requires signed snapshot output. The participant/event target comes only from the authenticated registry identity, never from message payload.
- `src/application/direct-communication-foundation.js`, `schemas/protocol-v1.schema.json`, `src/application/direct-communication-session.js`, and `src/runtime/websocket-transport.js` support `admin_host` response envelopes, validate response identity/correlation/schema and size, and send bounded RFC6455 text frames.
- `src/runtime/http-server.js` wires the handler only when both direct communications and the separate `directCommunicationApplicationHandlerEnabled` option / `DWBOT_DIRECT_COMMUNICATION_APPLICATION_HANDLER_ENABLED=1` are explicitly set. The administrator kill-switch route closes the server and blocks further handler dispatch. Default startup remains fail-closed.
- Deterministic coverage includes signed snapshot authorization, unknown-type rejection, before/during kill-switch cutoff, schema-valid response delivery over loopback WebSocket, default-off/explicit opt-in runtime wiring, and correlated session response sending.
- Verification for this follow-up: focused Node **172 passed, 0 failed, 1 skipped of 173**; strict JSON Schema **12 passed, 0 failed**; full Python **34 passed, 0 failed**; STATE_4 validator and `git diff --check` passed. No commit, push, PowerShell execution, host mutation, or live provider action occurred.

## Authorized revocation and Reader protocol-v1 follow-up

- The user authorized a temporary STATE_3 implementation window for immediate active-WebSocket revocation and opt-in Reader protocol-v1 wiring. The pipeline is now back at `STATE_4` / `TEST_AND_SCRIPT_GEN`; Gate 4 remains `PASSED` and Gate 5 remains `PENDING`.
- `src/application/direct-communication-session.js` retains the authenticated device identity on the session handle and closes sessions for a revoked device with RFC6455 code `1008`. `src/runtime/direct-communication-server.js` exposes the registry revocation plus active-session teardown, and the administrator route in `src/runtime/http-server.js` uses that operation.
- `src/participant-viewer/protocol-v1-reader-client.js` implements the Node-side Reader adapter: single-use invite proof-of-possession enrollment, ephemeral device key and session token, correlated heartbeat, strict response envelope checks, and pinned Ed25519 signed-snapshot verification. Pairing data is cleared after enrollment; disconnect/revocation closes the client and no automatic reconnect is attempted.
- `src/participant-viewer/server.js`, `src/participant-viewer/viewer.html`, and `src/participant-viewer/viewer.js` add a launch-token-protected pairing/disconnect API and an opt-in pairing form. Direct mode is disabled by default and is enabled for the local Reader only with `DWBOT_PARTICIPANT_PROTOCOL_V1_ENABLED=1`; existing signed-update and HTTP snapshot paths remain available when direct mode is disabled or disconnected.
- `src/runtime/participant-viewer-host.js` forwards the opt-in flag. `.github/workflows/ci.yml` now includes the loopback Reader E2E selector in its focused offline Node run.
- E2E coverage exercises unauthenticated rejection, viewer pairing/enrollment, correlated heartbeat, schema-valid signed snapshot delivery, HTTP cached-snapshot fallback, immediate code-1008 revocation, and kill-switch teardown. Session unit fixtures now include the authenticated identity required by the production session contract.
- Verification: safe focused Track 1–3 Node subset **128 passed, 0 failed, 0 skipped** (5.878 s); loopback Reader E2E **3 passed, 0 failed**; strict protocol JSON Schema **12 passed, 0 failed**; full Python suite **34 passed, 0 failed**; STATE_4 pipeline validator, ten-file Node syntax check, and `git diff --check` passed. Node.js `v26.13.1`; Python `3.15.2`.
- The configured full focused Node selector was also attempted before the session fixture correction: **176 tests, 124 passed, 51 failed, 1 skipped**. The failures were the missing test identity in the session fixture and the repository's `assertLocalDataPath` rejecting file-backed organizer/persistence tests when their temporary directories were constrained to `.tmp-test-db` inside this OneDrive checkout. After fixing the session fixture, the in-boundary subset passed; organizer and persistence file-backed selectors were not rerun because their required path would violate the canonical-workspace lock.
- Pester was not executed in this follow-up; the previously recorded result remains operator-reported **6 passed, 0 failed**. No PowerShell script, host mutation, external route, package installation, commit, or push was performed.
