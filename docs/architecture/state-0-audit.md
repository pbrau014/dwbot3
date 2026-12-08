# State 0 Read-Only Audit

## Gate

- Current state: `STATE_0`
- Permission mode: `READ_ONLY`
- Pipeline gate requested: `GATE_0_AUDIT_COMPLETE`
- Verified local HEAD: `0416ec5f6185a7a72f3222197c3d2837f84195b9`
- Active branch: `main`
- Origin: `https://github.com/pbrau014/dwbot3.git`

## Workspace and Git

- Canonical workspace exists and is the active working directory: `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3`
- `HEAD` is `0416ec5f6185a7a72f3222197c3d2837f84195b9`
- Branch `main` tracks `origin/main`
- Git status reports branch `main...origin/main [ahead 1]`
- `AGENTS.md` is untracked in the local worktree
- No branch, commit, push, merge, fetch, dependency, or source-production operation was performed for this audit

## Environment and Runtime Audit

- Application shell: native Windows browser-hosted Node.js application using `node:http`, not Electron or Tauri
- Owner UI is served locally and opened in Edge, Chrome, Firefox, or the registered HTTP handler
- Runtime: Node.js `26.13.1`, pinned by `package.json` and `.nvmrc`
- Package manager: npm 11.20.0 available; lockfile is npm lockfile format 3
- Direct dependencies: `sharp` 0.35.5, `tesseract.js` 6.0.1, `tesseract.js-core` 6.0.0
- Python: Python 3.15.2 is available locally
- pytest: unavailable (`No module named pytest`)
- PowerShell: PowerShell 7.7.0 is available; Pester is unavailable
- Windows helper: Windows PowerShell 5.1 is invoked by application code for Credential Manager operations
- GitHub Actions workflows: none present under `.github/workflows`
- Background process check: no DWBOT, Electron, Tailscale, or cloudflared process was observed; two unrelated runtime Node processes were observed
- Installer: custom Windows staging and installer scripts build a portable/application stage and self-extracting/custom setup package
- Updater: no automatic updater implementation; updates are expected to use manually distributed signed full installers
- SQLite: `node:sqlite` `DatabaseSync` is used, normally under `%LOCALAPPDATA%\DWBOT\data`
- SQLite journal mode: WAL with a busy timeout and WAL auto-checkpoint configuration
- WAL/SHM lock isolation: live and test data must remain outside OneDrive and the source checkout; source code rejects OneDrive, synchronized roots, and source directories
- Migration safety: `VACUUM INTO` creates verified atomic pre-migration SQLite backups with migration backup retention logic
- Runtime live data: no live SQLite database was opened or live Credential Manager entry was queried

## Mandatory Implementation Audit

### Participant Gateway

`IMPLEMENTED`: the read-only application object validates active-event memberships, issues short-lived invitations, exchanges one-use viewer codes for event-bound sessions, signs snapshots, exposes only health/exchange/snapshot/history/revoke routes, and enforces loopback binding.

`PARTIALLY IMPLEMENTED`: route readiness requires HTTPS health verification, a one-use separate-network check, and explicit organizer confirmation. Remote reachability is not demonstrated without live network execution.

### Tunneling

`PARTIALLY IMPLEMENTED`: Tailscale Funnel has guarded command execution and lifecycle control for loopback port 127.0.0.1. Cloudflare has availability guidance and named-tunnel operator commands. ngrok appears in the questionnaire as manual guidance only; DWBOT does not implement an ngrok command runner or controller.

### Direct HTTPS Route

`IMPLEMENTED` for generated Caddy guidance and local network preflight. Caddy configuration proxies only to 127.0.0.1 and never forwards the DWBOT admin or gateway ports directly.

`MANUAL GUIDANCE ONLY` for DNS, public IPv4/IPv6 routing, router forwarding, Windows Defender Firewall, Caddy installation/startup, and certificate issuance.

### Policy and Legacy Signed-File Flow

`CONFIGURATION-ONLY` / `ENABLED` for beta route allowlists: signed updates and the gated live gateway are active supported choices; replay forwarding, browser write relay, direct scripts, and unavailable pilot screens remain held.

`IMPLEMENTED` for signed Ed25519 snapshot export, verification, compact text encoding, delta transfer, and participant import; corresponding tests passed.

`DISABLED/GATED` / `PARTIALLY IMPLEMENTED` for legacy hosted-feed and participant operation relay paths. Code and tests explicitly retain held behavior and reject live route/relay usage.

### Windows Credentials

`IMPLEMENTED`: recognized credential names are validated, secrets are passed through stdin to a Windows PowerShell helper, and plain-text values are not placed in arguments, environment variables, or application logs.

`NOT VERIFIED` against live Windows Credential Manager state. Unit tests passed with mocked helper behavior, but no credential was read or written during this audit.

## Baseline Offline Test Results

Command family: targeted Node `node:test` suite covering gateway, route readiness, tunnel, direct forwarding, signed snapshots, questionnaire, route policy, and credential behavior.

- Tests: 74
- Passed: 71
- Failed: 0
- Skipped: 3
- Result: baseline passed

## Audit Coverage Limitations

- No live DWBOT process was started
- No live SQLite database was opened
- No live listener or public route was created
- No router, firewall, DNS, Caddy, Tailscale, Cloudflare, ngrok, or Windows Credential Manager state was changed
- No PowerShell `.ps1` script was executed
- No external network request was made
- No live Discord or hosted service was accessed
- pytest and Pester suites were not available
- No GitHub Actions workflow exists to audit

## 8-Column Mandatory Implementation Checklist

| Commit/Path | Verified Behavior | Status | Existing Tests | Missing Behavior | Planned Action | Risk | Approval Required |
|---|---|---|---|---|---|---|---|
| `0416ec5f...` / `src/application/participant-read-only-gateway.js` | One-use invitations, event-bound sessions, read-only snapshot/history dispatch, replay opt-in boundary | `IMPLEMENTED` | `participant-read-only-gateway.test.js`, `participant-viewer-gateway-score.test.js`, `appeal-gateway-grace-integration.test.js` | Live external penetration and long-running session soak not verified | Add no production changes in STATE_0; evaluate in later authorized state | Session exposure or replay relay misuse if route is misconfigured | STATE_1 then approved scope |
| `src/runtime/participant-read-only-gateway-server.js` | Loopback-only HTTP binding, bounded body, host allowlist, exact route dispatch | `IMPLEMENTED` | `participant-read-only-gateway-server.test.js`, `participant-gateway-port.test.js` | Clean-machine listener and NAT behavior not verified | Continue routing review and external acceptance in STATE_5 | Host-header/origin or port-conflict issues | Human approval for live listener testing |
| `src/application/participant-gateway-route-readiness.js` | HTTPS owner probe, instance identity check, one-use outside-network check, explicit confirmation | `PARTIALLY IMPLEMENTED` | `participant-gateway-route-readiness.test.js`, `organizer-setup-prerequisites.test.js` | Real public reachability and third-party certificate operation | Stage route verification design before implementation | False readiness or stale route state | STATE_1 ADR approval |
| `src/runtime/participant-gateway-port.js` | Persisted non-overlapping loopback port 42000-61999 | `IMPLEMENTED` | `participant-gateway-port.test.js` | Live Windows reservation and restart behavior | Preserve implementation; verify only after build authorization | Port reservation conflicts | Live host approval in STATE_5 |
| `src/config/runtime-feature-state.js` | Live gateway feature enabled; replay, OCR, and image processing held | `CONFIGURATION-ONLY` | `image-processing-hold-ui.test.js`, `participant-read-only-gateway*.test.js` | Held feature activation policy remains out of scope | No activation in this task | Accidental OCR or replay forwarding activation | Explicit authorization |
| `src/application/participant-tunnel-control.js` | Tailscale Funnel start/stop ownership control | `PARTIALLY IMPLEMENTED` | `participant-tunnel-control.test.js` | Real Funnel process and public URL lifecycle verification | Add no code until STATE_3 authorization | Orphaned tunnel or public exposure | STATE_1/STATE_3 plus manual host approval |
| `src/runtime/tailscale-funnel-command-runner.js` | Strict executable and argument allowlist; 127.0.0.1 target | `IMPLEMENTED` | `participant-tunnel-control.test.js` | Live Tailscale account/Funnel command not run | Preserve command safety boundary | Accidental public service exposure | Human manual execution only |
| `src/runtime/cloudflared-availability-checker.js` | Local executable discovery for absolute `cloudflared.exe` paths | `MANUAL GUIDANCE ONLY` | `cloudflared-availability-checker.test.js` | Sign-in, tunnel credentials, DNS, and cloud service contact | Do not implement/start Cloudflare in this stage | Credential or DNS misconfiguration | STATE_1/STATE_5 |
| `src/application/participant-tunnel-command-guidance.js` | Tailscale and operator-run Cloudflare command guidance | `IMPLEMENTED` | `participant-tunnel-command-guidance.test.js` | ngrok command/control unsupported | Keep ngrok unsupported until separately designed | User selecting an unsupported route | ADR approval |
| Config `ngrok` entry | Questionnaire describes ngrok limits and manual setup | `MANUAL GUIDANCE ONLY` | `tournament-questionnaire.test.js`, `participant-tunnel-control.test.js` | No ngrok agent/controller/credential handling | Do not add ngrok automation | Unexpected third-party terms or quota failure | Explicit future authorization |
| `src/application/direct-port-forward-guidance.js` | Validates public hostname and generates Caddy reverse proxy to loopback | `IMPLEMENTED` | `direct-port-forward-guidance.test.js` | DNS/router/firewall/Caddy execution | State 1 design review, then manual STATE_5 execution | Public exposure or certificate failure | Human host and network approval |
| `src/runtime/local-network-preflight.js` | Private IPv4/MAC reservation details; intentionally no outbound proof | `IMPLEMENTED` | `local-network-preflight.test.js` | Public WAN and router reachability proof | No code change in STATE_0 | Misreading private route as public readiness | Separate external check |
| `src/application/organizer-setup-prerequisites.js` | Readiness checks for gateway, route, signed fallback, Discord, backups, retention | `PARTIALLY IMPLEMENTED` | `organizer-setup-prerequisites.test.js`, `organizer-setup-api.test.js` | Live provider credentials and external route probes | State 1 contract review before changes | Setup approval from stale or mocked status | Human setup review |
| `src/application/organizer-setup-readiness.js` | Fingerprinted questionnaire/readiness confirmation and audit record | `IMPLEMENTED` | `organizer-setup-readiness.test.js`, `organizer-setup-api.test.js` | Live prerequisite verification coverage | Preserve and classify as later gate evidence | Stale readiness fingerprint or false event-ready state | Final organizer confirmation |
| `src/domain/beta-availability.js` | Pilot-only screen/choice allowlists and route projection | `CONFIGURATION-ONLY` | `config-defaults.test.js`, `tournament-questionnaire.test.js` | Four-night/general availability remains intentionally gated | No activation beyond scope | Enabling unsupported tournament modes | Explicit release approval |
| `src/domain/participant-update-route-policy.js` | Active methods: signed update and live gateway; held route answers pruned | `IMPLEMENTED` | `tournament-questionnaire.test.js`, `participant-update-route-policy.test.js` | Legacy route migration acceptance not externally exercised | Reconcile in later state | Participant route accidentally reactivated | STATE_1 approval |
| `src/setup/tournament-questionnaire.js` / `config/tournament-questionnaire.v1.json` | Versioned questionnaire, source links, no defaults, conditional routes | `IMPLEMENTED` | `tournament-questionnaire.test.js`, `questionnaire-derived-artifacts.test.js` | Live route and provider limit verification | No changes until design gate passes | UI/setup contradiction | STATE_1/STATE_2 review |
| `src/ui/organizer-setup-view.js` | Communicates Discord, signed update, live gateway, direct route, and tunnel choices | `PARTIALLY IMPLEMENTED` | `pilot-setup-ui.test.js`, `organizer-setup-ui-architecture-copy.test.js` | Live route setup UX acceptance | Test and review in later states | Operators might misinterpret guidance status | Human UI acceptance |
| Signed snapshot / loopback import flow | Ed25519 package verification, key/event binding, compact text and viewer import | `IMPLEMENTED` | `signed-public-snapshot.test.js`, `participant-reader-update.test.js`, `participant-viewer-update-export.test.js` | Clean-device trust distribution and revocation | Preserve key/trust boundary | Compromised key or stale update import | State 1 security/design and release approval |
| Legacy signed-file loopback verification workflow | Viewer verifies initial/imported signed updates locally | `DEPRECATED/RETIRED` for hosted feed role, `IMPLEMENTED` for signed-file fallback | `held-legacy-participant-feed.test.js`, `participant-reader-update.test.js` | Legacy hosted feed remains unavailable | Keep legacy endpoints disabled and document retirement | Conflicting legacy/live labels | Explicit migration approval |
| `src/runtime/windows-credential-store.js` | Protected Credential Manager interface with bounded secret payload | `IMPLEMENTED` | `windows-credential-store.test.js`, `credential-store.test.js`, `runtime-credential-store.test.js` | Live Windows Credential Manager verification | No live credential operation in STATE_0 | Credential helper compatibility or secret exposure | Human host execution only |
| `src/runtime/windows-credential-helper.ps1` | Native CredWrite/CredRead/CredExists/CredDelete helper over stdin | `IMPLEMENTED` | `credential-store.test.js`, `runtime-credential-store.test.js` | Live script execution and Pester coverage | Never execute in this stage; later manual or signed test only | Secret disclosure or OS API failure | Explicit host and security approval |

