---
name: dwbot3-step-04-state2-test-scaffolding
description: Dwbot3 step 04 state2 test scaffolding for the gated DWbot3 Direct Internet Communication engineering pipeline. Invoke only at the matching pipeline stage.
user-invocable: true
disable-model-invocation: true
---

# Step 04 — STATE 2 tests first

Required `current_state`: `STATE_2`. Before doing any work run `node scripts/validate-pipeline-state.mjs --for STATE_2`. Stop on failure. Never change `current_state`; only the user may advance it after review and approval.

Permission: `SCOPED_WRITE_TESTS_ONLY`. Production source, UI, config, migrations, and runtime behavior are out of scope.


# Mandatory execution contract

1. Read `AGENTS.md`, `.github/copilot-instructions.md`, and `docs/architecture/pipeline-state.json` before acting.
2. Validate the state file with `node scripts/validate-pipeline-state.mjs` where available. Independently verify actual Git and filesystem facts; the state file is not proof of current reality.
3. Confirm the canonical workspace is `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3` and `origin` is `https://github.com/pbrau014/dwbot3.git`.
4. Do not create clones, worktrees, alternate workspaces, or unapproved temporary files. DWbot2 is read-only source only for the authorized migration step.
5. Never execute PowerShell. Do not install dependencies, change the host, open public listeners, or perform Git writes unless the exact action has human approval.
6. The agent may set its own stage result to `READY_FOR_REVIEW`; it may not create human approvals or set human-only gates to `APPROVED`.
7. Never claim a test passed unless it ran; preserve TODO/SKIPPED/NOT RUN/NOT VERIFIED labels.

## Entry conditions

- `GATE_1_ADR_AND_CONTRACTS_APPROVED` has a human approval record.
- The actual repository test conventions and the exact approved STATE 1 contracts have been inspected.

## Tasks

Create or adapt Track 1, Track 2, and Track 3 test scaffolding **before production implementation**. Use mocks, fake provider APIs, stubbed child processes, deterministic clocks/timers, and in-memory DBs. Include: tunnel initialization and credential validation; bounded reconnect/backoff; endpoint extraction/domain allowlist/authenticated registration/Reader ACK; unknown/revoked device; replay; expiry/clock skew; rate limits; secret redaction; idle timeout; kill switch and no orphaned process; shutdown; durable retry/dedup semantics; Caddy forwarded-header and loopback-only edge; direct route/CGNAT/external probe distinctions; enrollment/auth before WS upgrade; SQLite transaction and migration rollback contracts.

Do not bind tests to guessed production module names. Inspect current modules and test conventions first. Tests for missing interfaces remain `todo`/`NOT IMPLEMENTED`; never fake green results. Keep mock-only tests separate from tests exercising actual source code.

## Output

Update test matrix and `docs/architecture/state-2-test-report.md`, list each created test file and covered requirement, identify TODOs, and record run status. Mark the canonical gate `GATE_2_TESTS_CREATED` `READY_FOR_REVIEW`. User approval is needed before STATE 3.
