# STATE 4 verification and final STATE_5 acceptance

- Current pipeline state: `STATE_5` (`USER_EXECUTED`), following explicit operator approval
- Gates: `GATE_4_OFFLINE_VERIFICATION_PASSED = PASSED`; `GATE_5_MANUAL_HOST_OPS_APPROVED = PASSED`
- HEAD: `f127b577eec88b47ab674a7020814bcfcd798f68`
- Branch at initial verification: `feature/dwbot3-direct-comms`
- Runtime: Node.js `v26.13.1`, Windows
- No commit or push was performed

## Executed test matrix

| Test ID | Path | Type [Mock/Local/External/Manual] | Executed? | Outcome | Evidence |
|---|---|---|---|---|---|
| JS-TRACK1 | `tests/networking/track1-provider-lifecycle.contract.test.mjs`; `tests/networking/cloudflare-tunnel-lifecycle.test.mjs`; `tests/networking/provider-process-supervisor.test.mjs`; `tests/participant-tunnel-control.test.js`; `tests/tailscale-funnel-command-runner.test.js`; `tests/tailscale-availability-checker.test.js`; `tests/cloudflared-availability-checker.test.js`; `tests/participant-tunnel-command-guidance.test.js` | Mock | Yes | Passed | Included in focused `node --test --test-concurrency=1` run; provider calls use injected fakes; no live tunnel |
| JS-TRACK2 | `tests/networking/track2-caddy-edge.contract.test.mjs`; `tests/direct-port-forward-guidance.test.js`; `tests/participant-gateway-route-readiness.test.js` | Mock/Local | Yes | Passed | Includes TLS default-verification options, private-DNS rejection, injected resolver/provider paths, gateway bind rejection before listening; no external endpoint |
| JS-TRACK3 | `tests/messaging/track3-shared-foundation.contract.test.mjs`; `tests/messaging/direct-communication-server.test.mjs`; `tests/messaging/direct-communication-session.test.mjs`; `tests/messaging/track3-message-handler.test.mjs`; `tests/participant-read-only-gateway.test.js`; `tests/direct-communication-foundation.test.js` | Mock/Local (`:memory:` SQLite) | Yes | Passed | In-memory migration, enrollment/session recreation, replay/revocation, transactional inbox/outbox, ACK progression, pre-upgrade authentication, authenticated signed-snapshot dispatch, correlated schema-valid responses, bounded message processing, heartbeat/reconnect, kill switch, and redaction assertions |
| JS-SLEEP | `tests/active-session-sleep-guard.test.js` | Mock | Yes | Passed | Spawn and process behavior injected; no PowerShell child launched |
| JS-DIAGNOSTICS | `tests/support-bundle.test.js` | Mock | Yes | Passed | Allowlisted diagnostics ZIP/redaction assertions |
| JS-FOCUSED (pre-Reader baseline) | Track 1–3 networking, messaging, admin, persistence, credential, and policy files before the Reader protocol-v1 follow-up | Mock/Local loopback | Yes (historical baseline) | **173 tests: 172 passed, 0 failed, 1 skipped, 0 TODO** | Earlier Node.js `v26.13.1` run before the Reader follow-up; this is not the latest follow-up count. Latest follow-up counts are recorded in the final STATE_5 acceptance section below. |
| JS-ADAPTERS-UI | `tests/messaging/direct-communication-server.test.mjs`; `tests/networking/windows-account-context.test.mjs`; `tests/networking/route-network-adapters.test.mjs`; `tests/networking/cloudflare-tunnel-lifecycle.test.mjs`; `tests/organizer-setup-api.test.js`; `tests/credential-store.test.js` | Mock/Local loopback | Yes | **68 tests: 67 passed, 0 failed, 1 skipped, 0 TODO** | Targeted `node --test --test-concurrency=1`; fake Windows identity, fake provider calls, and a 127.0.0.1 challenge server only; exit code 0; duration 16.012 s. |
| JS-TODO-AUDIT | Track 1–3 test files | Local | Yes | **No `TODO`, `test.todo`, or `it.todo` matches** | `rg` search of `tests/`; focused runner also reports 0 TODO |
| JS-SYNTAX | Changed JavaScript modules and `tests/persistence.test.js` | Local | Yes | Passed | `node --check` |
| JSON-PIPELINE | Pipeline state, pipeline schema, protocol schema | Local | Yes | Passed | All three JSON files parsed |
| PIPELINE-STATE | `scripts/validate-pipeline-state.mjs --for STATE_4` | Local | Yes | Passed | `PIPELINE STATE OK FOR STATE_4`; this checks the state lock, not implementation completeness |
| SQLITE-FILE | `tests/persistence.test.js` | Local SQLite | Yes | **10 passed, 0 failed** | Included in the focused run; test databases are created under the OS temporary directory, outside the OneDrive-synchronized repository. |

Focused Node command:

```text
node --test --test-concurrency=1 tests/networking/track1-provider-lifecycle.contract.test.mjs tests/networking/track2-caddy-edge.contract.test.mjs tests/networking/cloudflare-tunnel-lifecycle.test.mjs tests/networking/windows-account-context.test.mjs tests/networking/route-network-adapters.test.mjs tests/networking/provider-process-supervisor.test.mjs tests/messaging/track3-shared-foundation.contract.test.mjs tests/messaging/direct-communication-server.test.mjs tests/messaging/direct-communication-session.test.mjs tests/messaging/track3-message-handler.test.mjs tests/direct-communication-foundation.test.js tests/participant-read-only-gateway.test.js tests/participant-tunnel-control.test.js tests/tailscale-funnel-command-runner.test.js tests/tailscale-availability-checker.test.js tests/cloudflared-availability-checker.test.js tests/participant-tunnel-command-guidance.test.js tests/participant-gateway-route-readiness.test.js tests/direct-port-forward-guidance.test.js tests/active-session-sleep-guard.test.js tests/support-bundle.test.js tests/organizer-setup-api.test.js tests/persistence.test.js tests/credential-store.test.js tests/role-access-policy.test.js
```

## Dependency and test-runner availability

| Test ID | Path | Type [Mock/Local/External/Manual] | Executed? | Outcome | Evidence |
|---|---|---|---|---|---|
| NODE-CONTRACT | `tests/contracts/node/contract-protocol-v1.test.mjs` | Local | Yes | **12 passed, 0 failed** | `node --test tests/contracts/node/contract-protocol-v1.test.mjs`; Node.js `v26.13.1`, Ajv `8.20.0` and ajv-formats `3.0.1`; strict compilation, host response envelope, and fixtures passed; exit code 0; duration 0.348 s. Dependencies were installed by the human operator. |
| PYTHON-CONTRACT | `tests/contracts/python` | Local | Yes | **13 passed, 0 failed** | `python -m pytest -q tests/contracts/python`; Python 3.15.2, pytest 9.2.0, jsonschema 4.26.0; exit code 0; 0.15 s. Dependencies were installed by the human operator. |
| PYTHON-ALL | `python -m pytest -q` | Local | Yes | **34 passed, 0 failed** | Full Python suite passed after the final STATE_4 transition; Python `3.15.2`, pytest `9.2.0`; exit code 0; pytest duration 0.24 s. |
| PYTHON-PIPELINE-STATE | `tests/contracts/python/test_pipeline_state.py` | Local | Yes | **3 passed, 0 failed** | Included in full run; schema, approval-lock, and Gate 4 passed-state assertions passed. |
| PYTHON-PROVENANCE | `data/reference/game-data/13533378/battle-results-constants.source.json`; `battle-results-constants.provenance.json` | Local | Yes | Passed | SHA-256 `3b6a89314a81507b4f58a8de9b48731cefa70b37f62e32f482f655e802102e97` matches source bytes, provenance metadata, and the bridge's pinned hash. |
| PYTHON-FRESH-CLONE | Replay reference data in a clean checkout | Local | No | `NOT VERIFIED` | `/data/` remains ignored; source/provenance are present only in this operator's checkout pending confirmation of redistribution rights. |
| WINDOWS-AST | `tests/windows-env.Tests.ps1` | Local | Yes | Passed | Parsed with `[System.Management.Automation.Language.Parser]::ParseFile`; syntax errors 0. The suite itself was not executed. |
| WINDOWS-PESTER | `tests/windows-env.Tests.ps1` | Manual/Local | Yes (human-reported) | **6 passed, 0 failed** | The operator reports running `Invoke-Pester -Path .\tests\windows-env.Tests.ps1 -CI -Output Detailed` with Pester 6.3.0; the agent did not execute Pester. |
| STATE5-HOST-PREP | `scripts/ops/setup-state5-host.ps1` | Manual/Local | AST only | Passed | Generated with read-only-by-default behavior and explicit `-StoreCredentials` opt-in; PowerShell AST parse reported 0 errors. Script was not executed; Gate 5 remains pending. |
| ROOT-JS-SUITE | `npm test` | Local | No | `NOT RUN` | Existing suite includes tests that execute PowerShell scripts and data-path-sensitive tests. It was not run under the no-PowerShell and canonical-workspace locks. |

## External and manual acceptance matrix

| Test ID | Path | Type [Mock/Local/External/Manual] | Executed? | Outcome | Evidence |
|---|---|---|---|---|---|
| TLS-CHAIN | Windows certificate chain / system trust | External/Manual | Operator-reported | `NOT VERIFIED` (chain detail) | Operator reports live TLS/HTTPS edge routing passed; certificate-chain, hostname, and expiry evidence was not supplied for independent review |
| TLS-PROBE | `src/runtime/https-edge-policy.js` owner-side probe | Mock | Yes | Passed | Focused tests verify bounded TLS options and reject private DNS resolutions; no live endpoint was contacted and this is not external-reachability evidence |
| DNS-DDNS | Public DNS propagation or DDNS update | External/Manual | No | `NOT RUN` | Configurable adapter modules are covered only by fakes; no public DNS request or provider update was performed |
| EXT-VANTAGE | Participant request from an independent network | External/Manual | Yes (operator-reported) | **Accepted by operator** | The operator reports live tunnel/edge acceptance, including unauthenticated rejection, authenticated heartbeat/snapshot handling, and kill-switch cutoff; no independent evidence logs were inspected by the agent. The newly wired Reader flow and immediate code-1008 revocation were verified only in loopback E2E. |
| TUNNEL-ROUTES | Tailscale/Cloudflare provider operations | External/Manual | Yes (operator-reported) | **Accepted by operator** | Operator reports live tunnel and edge acceptance, including Cloudflare named-Tunnel connectivity and HTTPS/TLS routing. The agent did not invoke provider processes, credentials, or public endpoints. |
| WINDOWS-HOST | `C:\Users\boo_t\AppData\Local\dwbot3\db`, `logs`, Credential Manager | Manual | Yes (operator-reported) | **Passed by operator** | Operator confirms isolated NTFS ACLs and `cloudflare-tunnel-token` storage in the current user's Credential Manager. DWbot3 generates its snapshot signing key. No host configuration or credentials were accessed by the agent. |
| MANUAL-PS | `docs/installation-and-operations.md` host setup and external acceptance | Manual | Partially (operator-reported host prep) | **Accepted by operator** | The operator reports completing host isolation, credential storage, and live acceptance; remaining resilience drills are deferred. Exact runbook revision and command transcript were not supplied. No `.ps1` was executed by the agent. |
| CI-OPS | `.github/workflows/ci.yml`; `docs/installation-and-operations.md` | Local/Manual | No | `NOT VERIFIED` | Workflow now includes the new adapter/account-context tests; no hosted workflow run or local YAML parse was available. |

## Remaining blockers

- Track 1 now has a read-only Windows account-context inspector bound to the Cloudflare credential snapshot, plus a guarded Cloudflare DDNS adapter. No Cloudflare process, DNS update, or route was started; Tailscale remains the only provider exposed by the existing setup controls.
- Track 3 now has a `ws` RFC6455 adapter, protected desktop status/device-revoke/kill-switch controls, and an opt-in concrete signed-snapshot application handler. Default startup remains fail-closed; enrollment approval/suspension controls are not implemented.
- The production Track 3 application message handler is available behind the separate `DWBOT_DIRECT_COMMUNICATION_APPLICATION_HANDLER_ENABLED=1` / runtime option and the existing direct-communications opt-in. It supports signed snapshot reads and heartbeat pings only; it rejects unsupported commands and honors the administrator kill switch. The operator reports exercising these live behaviors externally; the agent did not repeat the live probe.
- Fresh-clone replay-data reproducibility is not resolved. The local Python suite passed with the operator-provided source and provenance present, but `/data/` remains ignored while redistribution permission for the referenced game data is unconfirmed.
- DNS and DDNS adapters remain covered by offline fakes only; no DDNS mutation or public DNS propagation evidence was reported.
- External Cloudflare route reachability is operator-reported as passed. Separate Caddy routing, full certificate-chain/hostname/expiry evidence, NAT/CGNAT and failover cases, device revoke/rotation/expiry/replay, clock-skew boundaries, sleep/recovery, database restore, and signed-file rollback/coexistence were not included in the supplied report and remain `NOT VERIFIED` for State 5.
- The persistence tests ran in the focused suite with OS temporary directories; SQLite protocol persistence tests also use `:memory:`. No live or test SQLite database was created under the synchronized checkout.
- Node schema and Python contracts passed as recorded above. The operator reports that Pester 6.3.0 passed 6/6. Hosted CI remains unverified. The full root JavaScript suite was not run because it includes PowerShell execution and host-modifying tests; these were not invoked.

**Decision at the initial STATE_4 verification (historical):** `GATE_4_OFFLINE_VERIFICATION_PASSED` was `PASSED`; Gate 5 was pending at that time. The operator's subsequent STATE_5 acceptance is recorded below. Hosted CI was not run, and the deferred operational resilience scenarios remain `NOT VERIFIED`.

## Authorized revocation and Reader protocol-v1 follow-up

- Pipeline status at this follow-up's verification time: `STATE_4` (`TEST_AND_SCRIPT_GEN`); `GATE_4_OFFLINE_VERIFICATION_PASSED = PASSED`; Gate 5 was then `PENDING`.
- `HEAD` recorded in the pipeline: `f127b577eec88b47ab674a7020814bcfcd798f68` (`feature/dwbot3-direct-comms`). The follow-up worktree changes are uncommitted; no commit or push was performed.

| Test | Command / scope | Type | Result |
|---|---|---|---|
| Reader loopback E2E | `node --test tests/e2e/dwbot3-reader-e2e.test.mjs` | Local loopback, in-memory SQLite | **3 passed, 0 failed, 0 skipped**; Node.js `v26.13.1`; includes launch-token pairing, single-use enrollment, heartbeat correlation, signed snapshot verification, schema-valid responses, cached HTTP fallback, immediate code-1008 revocation, and kill-switch teardown |
| Safe focused Track 1–3 Node subset | Existing CI selectors plus the Reader E2E; excludes `tests/organizer-setup-api.test.js` and `tests/persistence.test.js` because their file-backed DB fixtures fail the canonical OneDrive path guard | Mock/local; `:memory:` or loopback | **128 passed, 0 failed, 0 skipped, 0 TODO**; Node.js `v26.13.1`; exit 0; 5.519 s |
| Strict protocol JSON Schema | `node --test tests/contracts/node/contract-protocol-v1.test.mjs` | Local | **12 passed, 0 failed, 0 skipped**; Node.js `v26.13.1`; exit 0; 0.266 s |
| Full Python suite | `python -m pytest -q` | Local | **34 passed, 0 failed**; Python `3.15.2`, pytest `9.2.0`; exit 0; 0.26 s |
| JavaScript syntax | `node --check` on the 10 changed JavaScript/test files | Local | Passed; exit 0 |
| Pipeline state | `node scripts/validate-pipeline-state.mjs --for STATE_4` | Local | `PIPELINE STATE OK FOR STATE_4`; exit 0 |
| Diff hygiene | `git diff --check` | Local | Passed; exit 0 |
| Pester | `tests/windows-env.Tests.ps1` | Manual | **NOT RUN by the agent**; prior operator-reported result is 6 passed, 0 failed. No `.ps1` was executed. |

- One attempt at the full configured focused Node selector, before fixing the session unit-test fixture's missing authenticated identity, produced **176 tests: 124 passed, 51 failed, 1 skipped**. Failures included that fixture issue and file-backed tests stopped by `assertLocalDataPath` because their temp location was deliberately constrained inside the OneDrive workspace. The session fixture was corrected and the safe subset rerun successfully. The organizer/persistence file-backed selectors remain **NOT RUN** under the hard single-folder lock; they were not redirected outside the canonical workspace.
- Reader protocol-v1 is opt-in via `DWBOT_PARTICIPANT_PROTOCOL_V1_ENABLED=1`; the default Reader remains on its existing HTTP/signed-update paths. The protocol-v1 adapter verifies the profile-pinned Ed25519 snapshot and correlates heartbeat/snapshot responses. The administrator direct-comms runtime still independently requires its explicit application-handler flag and remains fail-closed by default.
- No package installation, PowerShell execution, host/credential/ACL/service/firewall/DNS/certificate change, provider process, live tunnel, public listener, or external acceptance probe occurred during this agent-run follow-up. Hosted CI and all deferred operational resilience scenarios remain `NOT VERIFIED`.

## Final STATE_5 operator acceptance record

- On 2026-12-08, the operator explicitly approved advancing this build—including immediate WebSocket revocation disconnect and the opt-in Reader `protocol-v1` client—to `STATE_5 / USER_EXECUTED`. The approval is recorded in `docs/architecture/pipeline-state.json`; `GATE_4_OFFLINE_VERIFICATION_PASSED` remains `PASSED` and `GATE_5_MANUAL_HOST_OPS_APPROVED` is now `PASSED`.
- Operator-reported host evidence: `C:\Users\boo_t\AppData\Local\dwbot3` ACL isolation was verified; `cloudflare-tunnel-token` is stored in the current user's Windows Credential Manager; SID fingerprint prefix is `ac6c7b2b...`. The participant snapshot signing key is generated by dwbot3 at runtime. Secret material was neither requested nor accessed.
- Operator-reported live acceptance: live tunnel/edge acceptance was verified by the operator. The operator reports Cloudflare named-Tunnel connectivity, TLS/HTTPS edge routing, unauthenticated rejection, authenticated heartbeat/snapshot handling, and kill-switch cutoff from an external vantage. The agent did not repeat or independently inspect that live evidence.
- The new Reader pairing/snapshot flow and immediate code-1008 revocation are covered by loopback tests only; they were not separately exercised by the agent or independently evidenced from an external vantage. This does not revoke the operator's explicit Gate 5 approval.

| Suite / check | Result | Evidence type |
|---|---|---|
| Focused safe Track 1–3 Node subset | **128 passed, 0 failed, 0 skipped** | Local/mock/loopback; excludes file-backed organizer/persistence tests rejected by the OneDrive data-path guard |
| Strict protocol JSON Schema | **12 passed, 0 failed, 0 skipped** | Local |
| Python suite | **34 passed, 0 failed** | Local; includes STATE_5 pipeline-state assertions |
| Reader loopback E2E | **3 passed, 0 failed, 0 skipped** | Local loopback; included in the focused Node count |
| Pester | **6 passed, 0 failed** | Operator-reported; not run by the agent |
| Pipeline validation | Passed for `STATE_5` | Local; `node scripts/validate-pipeline-state.mjs --for STATE_5` |
| Diff hygiene | Passed | Local; `git diff --check` |

- Deferred / not independently verified: Caddy/TLS-chain logging, device revoke/rotation logs beyond the tested immediate socket close, NAT/reconnect, sleep recovery, backup/restore, hosted CI, and external Reader protocol-v1 pairing/revocation. These remain `NOT VERIFIED`; Gate 5 acceptance is not a claim that these optional resilience drills passed.
- No commit or push was performed. The worktree remains uncommitted on `feature/dwbot3-direct-comms`; `verified_head_sha` is `f127b577eec88b47ab674a7020814bcfcd798f68`.
