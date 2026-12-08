---
name: dwbot3-step-03-state1-architecture
description: Dwbot3 step 03 state1 architecture for the gated DWbot3 Direct Internet Communication engineering pipeline. Invoke only at the matching pipeline stage.
user-invocable: true
disable-model-invocation: true
---

# Step 03 — STATE 1 topology, threat model, ADRs, and shared contracts

Required `current_state`: `STATE_1`. Before doing any work run `node scripts/validate-pipeline-state.mjs --for STATE_1`. Stop on failure. Never change `current_state`; only the user may advance it after review and approval.

Permission: `DESIGN_ONLY`; no production code.


# Mandatory execution contract

1. Read `AGENTS.md`, `.github/copilot-instructions.md`, and `docs/architecture/pipeline-state.json` before acting.
2. Validate the state file with `node scripts/validate-pipeline-state.mjs` where available. Independently verify actual Git and filesystem facts; the state file is not proof of current reality.
3. Confirm the canonical workspace is `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3` and `origin` is `https://github.com/pbrau014/dwbot3.git`.
4. Do not create clones, worktrees, alternate workspaces, or unapproved temporary files. DWbot2 is read-only source only for the authorized migration step.
5. Never execute PowerShell. Do not install dependencies, change the host, open public listeners, or perform Git writes unless the exact action has human approval.
6. The agent may set its own stage result to `READY_FOR_REVIEW`; it may not create human approvals or set human-only gates to `APPROVED`.
7. Never claim a test passed unless it ran; preserve TODO/SKIPPED/NOT RUN/NOT VERIFIED labels.

## Entry conditions

- `GATE_0_AUDIT_COMPLETE` has a human approval record.
- The approved STATE 0 audit is the sole factual baseline. Any new repository observation must be separately evidenced and recorded as a delta.

## Mandatory decisions

Resolve all ten in `docs/architecture/architecture-decisions-template.md`: (1) Tailscale Funnel vs Cloudflare Tunnel priority and terms/limits; (2) ngrok supported vs explicitly unsupported; (3) Caddy public TLS edge with loopback-only Node gateway; (4) authoritative host/listener and connection initiator; (5) read-only snapshot vs write/command separation; (6) reconcile `on hold`/`retired`/feature flags; (7) device enrollment/auth lifecycle; (8) Windows account context for Credential Manager/CNG/certificates; (9) genuine external probe requirement; (10) signed-file coexistence, cutover, rollback, and deprecation.

## Architecture and risk analysis

- Compare Reader-outbound WSS/HTTPS to Admin Host, Admin-outbound to Reader, rendezvous, and direct HTTPS using observed constraints. Document the winning option and rejected options.
- Define assets, trust boundaries, attacker capabilities, abuse cases, mitigations, logging policy, incident response, and operational ownership.
- Define device enrollment, revocation, rotation, message envelope, ACK states (`ACCEPTED`, `DELIVERED`, `PROCESSED`, `REJECTED`), idempotency, sequence, expiry, queue/fail-closed behavior, and state machine.
- Define DB transaction/durability, foreign keys, WAL decision, migrations, integrity checks, backup/restore, and rollback. Do not assume a `.bak` copy is sufficient for all SQLite states; define a consistent snapshot procedure.
- Set heartbeat and reconnect values only after considering provider/router constraints. The 25–30 s keepalive is a candidate from the supplied material, not a verified existing setting.
- `.gitignore` does not stop OneDrive. Prefer in-memory SQLite; block synced disk DBs unless separately approved.

## Output

Create draft ADRs, threat model, schema proposal, protocol semantics, and diagrams 1–11; do not label them approved before user review. Record unresolved decisions as blockers. Mark `GATE_1_ADR_AND_CONTRACTS_APPROVED` `READY_FOR_REVIEW`; user approval is required before STATE 2.
