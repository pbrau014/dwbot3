---
name: dwbot3-step-05-state3-implementation
description: Dwbot3 step 05 state3 implementation for the gated DWbot3 Direct Internet Communication engineering pipeline. Invoke only at the matching pipeline stage.
user-invocable: true
disable-model-invocation: true
---

# Step 05 — STATE 3 approved implementation

Required `current_state`: `STATE_3`. Before doing any work run `node scripts/validate-pipeline-state.mjs --for STATE_3`. Stop on failure. Never change `current_state`; only the user may advance it after review and approval.

Permission: `AUTHORIZED_BRANCH_WRITE` only after a human authorization record.


# Mandatory execution contract

1. Read `AGENTS.md`, `.github/copilot-instructions.md`, and `docs/architecture/pipeline-state.json` before acting.
2. Validate the state file with `node scripts/validate-pipeline-state.mjs` where available. Independently verify actual Git and filesystem facts; the state file is not proof of current reality.
3. Confirm the canonical workspace is `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3` and `origin` is `https://github.com/pbrau014/dwbot3.git`.
4. Do not create clones, worktrees, alternate workspaces, or unapproved temporary files. DWbot2 is read-only source only for the authorized migration step.
5. Never execute PowerShell. Do not install dependencies, change the host, open public listeners, or perform Git writes unless the exact action has human approval.
6. The agent may set its own stage result to `READY_FOR_REVIEW`; it may not create human approvals or set human-only gates to `APPROVED`.
7. Never claim a test passed unless it ran; preserve TODO/SKIPPED/NOT RUN/NOT VERIFIED labels.

## Entry conditions

- `GATE_2_TESTS_CREATED` is reviewed/approved.
- `GATE_3_IMPLEMENTATION_AUTHORIZED` is `APPROVED` with a user-authored approval record naming scope, branch, and permitted operations.
- Current Git status has been reviewed. If a branch is authorized, create/switch it in this same checkout only. Never use a worktree.

## Strict dependency order

A. Track 3 shared foundation first: device enrollment/identity registry; authn/authz before WebSocket upgrade; canonical schema validation; message sequencing, ACK, idempotency, expiry/replay; SQLite inbox/outbox and dedup; versioned migrations and consistent backups; connection state machine; kill switch; endpoint registration; sanitized diagnostics.

B. Track 1 tunnel adapters: provider-neutral lifecycle; child process supervisor; Tailscale Funnel only if ADR says supported; Cloudflare Tunnel lifecycle only if ADR says supported; ngrok exactly per ADR; Windows credential integration only after account context and security review.

C. Track 2 HTTPS edge: preserve Caddy TLS termination boundary and loopback gateway; validate forwarded headers; cert chain/hostname/expiry; DDNS and propagation; Double NAT/CGNAT guidance; local checks separated from external-vantage probes.

D. Desktop/Windows UI and IPC: route/provider controls, device lifecycle, masked credentials, health state, kill switch, diagnostics; all privileged actions remain behind secure IPC and explicit user action.

Use narrow vertical slices. Preserve the legacy signed-file path until the replacement passes the approved coexistence/rollback and acceptance plan. Do not deprecate it in this state.

## Output

Record code changes, tests, exact diffs, risks, schema/migration versions, and rollback in `docs/architecture/state-3-build-log.md`. Do not commit/push. Mark implementation ready for verification only after source-level review and relevant tests.
