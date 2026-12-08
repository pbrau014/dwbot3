# STATE 4 - Verification status

- Current pipeline state: `STATE_5` (`USER_EXECUTED`), following operator-reported manual host and external acceptance
- Gate: `GATE_4_OFFLINE_VERIFICATION_PASSED = PASSED`
- Gate: `GATE_5_MANUAL_HOST_OPS_APPROVED = PASSED` (human approval; operator report only)
- HEAD at documentation time: `f127b577eec88b47ab674a7020814bcfcd798f68`
- Branch at documentation time: `main`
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
| JS-FOCUSED | Track 1–3 networking, messaging, admin, persistence, credential, and policy files, including account-context, route-adapter, Track 3 handler, and gateway suites | Mock/Local loopback | Yes | **173 tests: 172 passed, 0 failed, 1 skipped, 0 TODO** | Node.js `v26.13.1`; `node --test --test-concurrency=1` with the 25 selectors in `.github/workflows/ci.yml`; exit code 0; duration 34.896 s. Test databases used the system temporary directory (outside OneDrive) or `:memory:`. This is a focused suite, not the complete root test suite. |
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
| EXT-VANTAGE | Participant request from an independent network | External/Manual | Operator-reported | **Pass (reported)** | Operator reports external-vantage verification of unauthenticated rejection, authenticated heartbeat/snapshot handling, and kill-switch cutoff; no probe log or endpoint was supplied |
| TUNNEL-ROUTES | Cloudflare named Tunnel | External/Manual | Operator-reported | **Pass (reported)** | Operator reports live Cloudflare named-Tunnel connectivity and HTTPS/TLS edge routing; no token, endpoint, or provider output recorded |
| WINDOWS-HOST | `%LOCALAPPDATA%\dwbot3\db`, `logs`, Credential Manager | Manual | Operator-reported | **Pass (reported)** | Operator reports isolated NTFS ACLs and `cloudflare-tunnel-token` storage; the snapshot signing key is generated by DWbot3. No secret values or ACL dump recorded |
| MANUAL-PS | Host setup and external acceptance | Manual | Operator-reported | **Completed (reported)** | Operator reports completing the host operations; exact runbook revision and command transcript were not supplied. The agent did not execute a `.ps1` file or change host state. |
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

**Decision:** `current_state` is `STATE_5`; `GATE_5_MANUAL_HOST_OPS_APPROVED` is `PASSED` based on the human operator's explicit approval and reported acceptance below. This report does not imply independent agent verification. Hosted CI remains unverified; the State 5 scenarios listed as not reported above remain `NOT VERIFIED`.

## STATE 5 operator-reported acceptance

- Operator context reported: `BOO_THE_BIRD\boo_t`.
- Acceptance report time: `2026-12-08 00:11:36 -05:00`.
- Repository branch/HEAD at record time: `main` / `f127b577eec88b47ab674a7020814bcfcd798f68`. The deployed build identifier and setup-runbook revision were not separately supplied.
- Evidence reference: the operator's explicit report in this session. No probe logs, screenshots, credential contents, public hostname, or other supporting artifact was attached.

| Acceptance ID | Scenario | Host/route | Preconditions and action | Operator-reported result | Evidence/status |
|---|---|---|---|---|---|
| HOST-DATA-ACL | Isolated data and log directory ACLs | `C:\Users\boo_t\AppData\Local\dwbot3\db` and `logs` | Operator reports verifying user-restricted NTFS ACLs outside OneDrive | Passed | Operator-reported; no ACL output attached |
| HOST-CREDENTIAL | Cloudflare tunnel credential and snapshot signing key | Current Windows user Credential Manager | Operator reports storing `cloudflare-tunnel-token`; DWbot3 generates its snapshot signing key | Passed | Operator-reported; target name only, no secret value recorded |
| EXT-CLOUDFLARE | Live named-Tunnel and HTTPS/TLS edge routing | Cloudflare named Tunnel, external vantage | Operator reports checking live connectivity and HTTPS/TLS routing | Passed | Operator-reported; no endpoint or provider logs attached |
| EXT-TRACK3-AUTH | Fail-closed authentication and authenticated heartbeat/snapshot handling | External Reader to Admin Host route | Operator reports unauthenticated rejection and authenticated heartbeat/snapshot success | Passed | Operator-reported; no packet traces or credentials recorded |
| EXT-KILLSWITCH | Kill-switch cutoff | External Reader to Admin Host route | Operator reports activating the kill switch and confirming cutoff externally | Passed | Operator-reported; no probe artifact attached |

### Unverified areas / exceptions

The operator explicitly approved Gate 5, but the report did not attest to every scenario in `state-5-acceptance-template.md`. Caddy-specific route/certificate-chain validation, device revoke/rotate and invite expiry/replay, NAT/failover/reconnect and child cleanup, clock-skew limits, sleep/wake recovery, database backup/restore and durable delivery, diagnostic secret redaction, and legacy signed-file rollback/coexistence remain `NOT VERIFIED` unless separately recorded by the operator.

## Final user acceptance decision

`GATE_5_MANUAL_HOST_OPS_APPROVED = PASSED` based on the user's explicit approval and operator-reported results above. No host operation or external probe was performed by the agent. Gate completion records the user's acceptance; it is not an independent security certification.
