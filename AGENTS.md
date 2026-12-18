# DWbot Direct Internet Communication System — `AGENTS.md`

## 1. Canonical Workspace & Git Locks (Hard Invariants)
- **CANONICAL_WORKSPACE:** `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3`
- **CANONICAL_REMOTE:** `https://github.com/pbrau014/dwbot3.git`
- **TARGET_PLATFORM:** Windows | **RUNTIME_BASELINE:** Node.js `26.13.1` (verify pin; never silently alter) | **DB:** SQLite
- **Canonical repository:** Keep DWBOT source changes, branches, and project artifacts in `CANONICAL_WORKSPACE`. Local tools may access other paths and run installed applications as needed for authorized work. Never create a parallel clone or Git worktree for DWBOT. If the canonical workspace is inaccessible or has OneDrive sync conflicts, halt repository work and report it.
- **OneDrive & SQLite Lock Isolation:** Because `CANONICAL_WORKSPACE` resides inside an OneDrive-synced folder, NEVER run live or test SQLite databases (`*.db`, `*.sqlite`, `*.sqlite3`, `*-wal`, `*-shm`) inside tracked/synced directories without isolating them in `.tmp-test-db/` (gitignored) or `:memory:`.

## 2. State-Locked Pipeline Protocol (`docs/architecture/pipeline-state.json`)
Before executing ANY task, read `docs/architecture/pipeline-state.json` and obey its `current_state` and `permission_mode`. Never skip states or advance `current_state` until the corresponding gate is marked `"PASSED"` or `"APPROVED"`.

| State | Permission Mode | Mandatory Deliverable | Exit Gate |
| :--- | :--- | :--- | :--- |
| `STATE_0` | `READ_ONLY` | `docs/architecture/state-0-audit.md` (Inventory + 8-col Checklist) | `GATE_0_AUDIT_COMPLETE` |
| `STATE_1` | `DESIGN_ONLY` | `docs/architecture/state-1-adr-contracts.md` (Topology, Threat Model, 10 Decisions, Schemas) | `GATE_1_ADR_AND_CONTRACTS_APPROVED` |
| `STATE_2` | `SCOPED_WRITE` | Track 1 `*.test.js` files + `docs/architecture/state-2-test-report.md` (BEFORE prod tunnel code) | `GATE_2_TRACK1_TESTS_CREATED` |
| `STATE_3` | `AUTHORIZED_BRANCH_WRITE` | Feature branch build (Track 3 Core -> Track 1 Tunnels \|\| Track 2 Caddy Edge) + `state-3-build-log.md` | `GATE_3_IMPLEMENTATION_AUTHORIZED` |
| `STATE_4` | `TEST_AND_SCRIPT_GEN` | JS/Python test runs, CI workflow, Manual `.ps1` package + `docs/architecture/state-4-verification.md` | `GATE_4_OFFLINE_VERIFICATION_PASSED` |
| `STATE_5` | `USER_EXECUTED` | Manual Windows host setup, external probes, acceptance sign-off, release | `GATE_5_MANUAL_HOST_OPS_APPROVED` |

## 3. Zero-Trust Host, PowerShell, Git & Secret Rules
- **Local execution:** The owner authorizes host reads and writes and execution of installed tools, including PowerShell, CMD, Python, and WolframScript. Tool access does not advance the pipeline or bypass gates for project changes, providers, or releases. Record the commands executed and their outcomes.
- **Windows system work:** Prefer a disposable VirtualBox guest for changes to Windows system files and settings. Identify the actual guest or host before any such change and document its effect and rollback. Work locally and preserve the offline requirement for Bionic and LM Studio.
- **Dependency & Git Control:** NEVER run `npm install`, lifecycle scripts, `git commit`, `git push`, `git merge`, or open PRs unless explicitly authorized in `pipeline-state.json`.
- **Secret Hygiene:** NEVER log, print, commit, or store plaintext tokens, private keys, invitation codes, or reusable secrets in SQLite, JSON, `.env`, fixtures, or support bundles. Use unmistakable placeholders.

## 4. Architecture & Operational Guardrails
- **Preserve Existing Code:** Preserve and extend `src/application/participant-read-only-gateway.js` (loopback-only), Tailscale Funnel prototype (`participant-tunnel-control.js`, `tailscale-funnel-command-runner.js`), Cloudflare Tunnel guidance/checker (`cloudflared-availability-checker.js`), Caddy reverse-proxy guidance (`direct-port-forward-guidance.js`), `local-network-preflight.js`, and `windows-credential-store.js`.
- **Edge Security Boundary:** Caddy terminates public TLS (TLS 1.3 preferred) and proxies strictly to `127.0.0.1`. Never expose the private Node gateway port or general Admin Host UI directly. Separate read-only participant snapshot endpoints from any write/command channels.
- **Single Canonical Schema:** Maintain `schemas/protocol-v1.schema.json` as the single source of truth shared across Node.js and Python contract tests.
- **Resilience Requirements:** Account for Windows sleep/Modern Standby wake locks during active tournament sessions, clock-skew tolerance on short-lived tokens/certificates, atomic pre-migration SQLite `.bak` backups, Kill Switch cleanup (zero orphaned child processes), and 25–30s WebSocket/tunnel keepalive heartbeats to prevent NAT idle drops.

## 5. Mandatory Reporting & Evidence Vocabularies
- **Audit Classifications:** `IMPLEMENTED` | `ENABLED` | `PARTIALLY IMPLEMENTED` | `MANUAL GUIDANCE ONLY` | `CONFIGURATION-ONLY` | `TEST-ONLY` | `DISABLED/GATED` | `ON HOLD` | `DEPRECATED/RETIRED` | `MISSING` | `NOT VERIFIED`.
- **Action Statuses:** `DISCOVERED` | `PROPOSED` | `DESIGNED` | `CREATED` | `MODIFIED` | `EXECUTED` | `PASSED` | `FAILED` | `NOT RUN` | `NOT VERIFIED` | `BLOCKED` | `AWAITING MANUAL EXECUTION` | `AWAITING AUTHORIZATION`.
