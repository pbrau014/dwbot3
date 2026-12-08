---
name: dwbot3-step-07-state5-manual-acceptance
description: Dwbot3 step 07 state5 manual acceptance for the gated DWbot3 Direct Internet Communication engineering pipeline. Invoke only at the matching pipeline stage.
user-invocable: true
disable-model-invocation: true
---

# Step 07 — STATE 5 manual host acceptance

Required `current_state`: `STATE_5`. Before doing any work run `node scripts/validate-pipeline-state.mjs --for STATE_5`. Stop on failure. Never change `current_state`; only the user may advance it after review and approval.

Permission: `USER_EXECUTED / EVIDENCE_REVIEW`. The agent does not operate the host.


# Mandatory execution contract

1. Read `AGENTS.md`, `.github/copilot-instructions.md`, and `docs/architecture/pipeline-state.json` before acting.
2. Validate the state file with `node scripts/validate-pipeline-state.mjs` where available. Independently verify actual Git and filesystem facts; the state file is not proof of current reality.
3. Confirm the canonical workspace is `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3` and `origin` is `https://github.com/pbrau014/dwbot3.git`.
4. Do not create clones, worktrees, alternate workspaces, or unapproved temporary files. DWbot2 is read-only source only for the authorized migration step.
5. Never execute PowerShell. Do not install dependencies, change the host, open public listeners, or perform Git writes unless the exact action has human approval.
6. The agent may set its own stage result to `READY_FOR_REVIEW`; it may not create human approvals or set human-only gates to `APPROVED`.
7. Never claim a test passed unless it ran; preserve TODO/SKIPPED/NOT RUN/NOT VERIFIED labels.

## Entry conditions

- `GATE_4_OFFLINE_VERIFICATION_PASSED` has a user approval record.
- The user has reviewed all manual PowerShell scripts and approved the exact commands they will run.

## Acceptance evidence

The user performs and records, as applicable: actual device enrollment and revoke/rotate; Tailscale/Cloudflare route from the chosen provider; Caddy public TLS and loopback forwarding; external reachability from outside the LAN; failover/kill switch; idle/NAT heartbeat; reconnect after network interruption; clock-skew/expiry; sleep/wake behavior; persistence/DB recovery; diagnostic redaction; rollback and coexistence with signed-file verification. External checks must use a genuine external vantage point, not a localhost check represented as public reachability.

The agent may review user-provided evidence and identify gaps. It must not execute PowerShell, change services/firewall/credentials/certificates/DNS/router settings, open listeners, or claim external acceptance from simulated tests.

## Output

Complete `docs/architecture/state-5-acceptance.md`, list exact evidence, date, machine role, test operator, results, limitations, rollback outcome, and unresolved risk. Mark the gate `READY_FOR_REVIEW`; user alone records acceptance.
