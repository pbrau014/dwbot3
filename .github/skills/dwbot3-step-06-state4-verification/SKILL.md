---
name: dwbot3-step-06-state4-verification
description: Dwbot3 step 06 state4 verification for the gated DWbot3 Direct Internet Communication engineering pipeline. Invoke only at the matching pipeline stage.
user-invocable: true
disable-model-invocation: true
---

# Step 06 — STATE 4 verification, CI, and manual scripts

Required `current_state`: `STATE_4`. Before doing any work run `node scripts/validate-pipeline-state.mjs --for STATE_4`. Stop on failure. Never change `current_state`; only the user may advance it after review and approval.

Permission: `TEST_AND_SCRIPT_GENERATION`. Running approved offline Node/Python tests may be permitted. PowerShell must never be executed by the agent.


# Mandatory execution contract

1. Read `AGENTS.md`, `.github/copilot-instructions.md`, and `docs/architecture/pipeline-state.json` before acting.
2. Validate the state file with `node scripts/validate-pipeline-state.mjs` where available. Independently verify actual Git and filesystem facts; the state file is not proof of current reality.
3. Confirm the canonical workspace is `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3` and `origin` is `https://github.com/pbrau014/dwbot3.git`.
4. Do not create clones, worktrees, alternate workspaces, or unapproved temporary files. DWbot2 is read-only source only for the authorized migration step.
5. Never execute PowerShell. Do not install dependencies, change the host, open public listeners, or perform Git writes unless the exact action has human approval.
6. The agent may set its own stage result to `READY_FOR_REVIEW`; it may not create human approvals or set human-only gates to `APPROVED`.
7. Never claim a test passed unless it ran; preserve TODO/SKIPPED/NOT RUN/NOT VERIFIED labels.

## Entry conditions

- STATE 3 changes are complete and source-control diff has been reviewed.
- Tests, manifests, and dependencies are available. Do not install any dependency unless the relevant approval explicitly permits it.

## Tasks

- Run all approved offline JS suites, Python contract tests, regression suites, and static checks. Use the pinned target runtime; if runtime differs, report NOT RUN/ENVIRONMENT MISMATCH rather than silently changing versions.
- Run independent Python JSON Schema validation against the exact canonical schema and shared fixtures. Run Node/AJV validation against the same schema and fixtures when approved dependencies are available.
- Test negative paths: malformed and unknown messages, invalid signatures/keys, replay, duplicate/idempotency, expired/future timestamps, queue fail-closed, revoked/unknown devices, provider crash, reconnect exhaustion, kill switch cleanup, forwarded-header spoofing, direct private-port exposure, secret leaks, rollback failure, interrupted migration, clock skew, sleep/wake recovery.
- Generate complete read-only Windows diagnostics and manual setup scripts only after architecture choices are approved. Every PowerShell file includes exact path, purpose, prerequisites/elevation, host changes, risk, rollback, command, expected output, and `NOT EXECUTED BY THE AGENT`.
- Review CI permissions, fork PR safety, action versions, dependencies, secret scanning, artifact retention, and absence of production secrets/live tunnels.

## Output

Produce a test matrix with Test ID, path, type (mock/local/external/manual), command, environment, executed, outcome, evidence, and limitation. Mark unrun external/manual tests `NOT RUN`/`NOT VERIFIED`. Mark `GATE_4_OFFLINE_VERIFICATION_PASSED` `READY_FOR_REVIEW` only if all required offline tests pass and no hidden skipped failures remain. User approval is required before STATE 5.
