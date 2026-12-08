---
name: dwbot3-step-02-state0-audit
description: Dwbot3 step 02 state0 audit for the gated DWbot3 Direct Internet Communication engineering pipeline. Invoke only at the matching pipeline stage.
user-invocable: true
disable-model-invocation: true
---

# Step 02 — STATE 0 repository and implementation audit

Required `current_state`: `STATE_0`. Before doing any work run `node scripts/validate-pipeline-state.mjs --for STATE_0`. Stop on failure. Never change `current_state`; only the user may advance it after review and approval.

Permission: `READ_ONLY`. This is a zero-production-write phase.


# Mandatory execution contract

1. Read `AGENTS.md`, `.github/copilot-instructions.md`, and `docs/architecture/pipeline-state.json` before acting.
2. Validate the state file with `node scripts/validate-pipeline-state.mjs` where available. Independently verify actual Git and filesystem facts; the state file is not proof of current reality.
3. Confirm the canonical workspace is `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3` and `origin` is `https://github.com/pbrau014/dwbot3.git`.
4. Do not create clones, worktrees, alternate workspaces, or unapproved temporary files. DWbot2 is read-only source only for the authorized migration step.
5. Never execute PowerShell. Do not install dependencies, change the host, open public listeners, or perform Git writes unless the exact action has human approval.
6. The agent may set its own stage result to `READY_FOR_REVIEW`; it may not create human approvals or set human-only gates to `APPROVED`.
7. Never claim a test passed unless it ran; preserve TODO/SKIPPED/NOT RUN/NOT VERIFIED labels.

## Entry conditions

- `GATE_00_PREFLIGHT` and `GATE_01_SEED_PREVIEW` are `APPROVED`, each with a matching user-authored approval record.
- If source seeding was required, `repo_seed_status` is `USER_EXECUTED`, `GATE_02_SEED_EXECUTION` is `APPROVED` with a matching user approval record, and the target contains the expected source files. If seeding was not required, `repo_seed_status` is `NOT_REQUIRED` and `GATE_02_SEED_EXECUTION` is `NOT_APPLICABLE`.
- The workspace and remote were reverified in the current session.

## Audit scope

1. Repository topology, app entry points, desktop shell, UI, secure IPC, background processes, process lifecycle, installers/updaters, runtime pin, package manager, dependency manifests, SQLite schema/migrations/backups, logging/diagnostics, GitHub Actions, Python and Pester conventions.
2. Participant Gateway: `src/application/participant-read-only-gateway.js`, `src/runtime/participant-read-only-gateway-server.js`, `src/application/participant-gateway-route-readiness.js`, `src/runtime/participant-gateway-port.js`, `src/runtime/http-server.js`, and feature-state/config modules plus tests.
3. Tunneling: `src/application/participant-tunnel-control.js`, `src/application/participant-tunnel-command-guidance.js`, `src/runtime/tailscale-funnel-command-runner.js`, `src/runtime/cloudflared-availability-checker.js`, ngrok references and tests.
4. Direct route: `src/application/direct-port-forward-guidance.js`, `src/runtime/local-network-preflight.js`, Caddy builders/configuration and tests.
5. Policy/legacy: `src/domain/beta-availability.js`, `src/domain/participant-update-route-policy.js`, organizer setup prerequisites/readiness, tournament questionnaire/UI/config, and legacy signed-file loopback workflow.
6. Windows credentials: `src/runtime/windows-credential-store.js`, `src/runtime/windows-credential-helper.ps1`, CNG/certificate access, account identity.
7. Resilience: sleep/Modern Standby, clock sync/skew, provider lifecycle, NAT timeouts, retry/backoff, queue semantics, shutdown, kill switch, recovery.

For each component record verified behavior, status vocabulary, tests, missing behavior, planned action, risk, approval, and evidence. Do not claim any path exists until found.

## Output

Populate `docs/architecture/state-0-audit-template.md` as `docs/architecture/state-0-audit.md` after scoped documentation-write approval. Record Git HEAD and file paths. If DWbot3 is still only a README or application source is not present, mark the relevant modules `MISSING`, identify incomplete coverage, and STOP; do not pass the gate. Mark `GATE_0_AUDIT_COMPLETE` `READY_FOR_REVIEW` only when the audit is complete.
