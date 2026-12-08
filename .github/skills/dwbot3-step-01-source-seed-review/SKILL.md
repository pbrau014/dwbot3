---
name: dwbot3-step-01-source-seed-review
description: Dwbot3 step 01 source seed review for the gated DWbot3 Direct Internet Communication engineering pipeline. Invoke only at the matching pipeline stage.
user-invocable: true
disable-model-invocation: true
---

# Step 01 — DWbot2 source seed review

Required `current_state`: `STEP_01_SEED_REVIEW`. Before doing any work run `node scripts/validate-pipeline-state.mjs --for STEP_01_SEED_REVIEW`. Stop on failure. Never change `current_state`; only the user may advance it after review and approval.

Permission: `READ_ONLY / PLAN_ONLY`. The migration itself is user-executed and not agent-executed.


# Mandatory execution contract

1. Read `AGENTS.md`, `.github/copilot-instructions.md`, and `docs/architecture/pipeline-state.json` before acting.
2. Validate the state file with `node scripts/validate-pipeline-state.mjs` where available. Independently verify actual Git and filesystem facts; the state file is not proof of current reality.
3. Confirm the canonical workspace is `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3` and `origin` is `https://github.com/pbrau014/dwbot3.git`.
4. Do not create clones, worktrees, alternate workspaces, or unapproved temporary files. DWbot2 is read-only source only for the authorized migration step.
5. Never execute PowerShell. Do not install dependencies, change the host, open public listeners, or perform Git writes unless the exact action has human approval.
6. The agent may set its own stage result to `READY_FOR_REVIEW`; it may not create human approvals or set human-only gates to `APPROVED`.
7. Never claim a test passed unless it ran; preserve TODO/SKIPPED/NOT RUN/NOT VERIFIED labels.

## Tasks

- Verify both exact paths exist: source `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot2` and target `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3`.
- Verify target origin is exactly `https://github.com/pbrau014/dwbot3.git`. Verify source and target are different directories and target is not a worktree.
- Read `scripts/migrate-dwbot2-to-dwbot3.ps1`; do not execute it.
- Prepare a dry-run review checklist: number of eligible source files; skipped paths; target collisions; secrets/databases/dependencies excluded; and paths that might require deliberate manual merge.
- Do not copy `.git`, `.github`, pipeline state, credentials, `.env`, node_modules, Python virtual environments, DB/WAL/SHM, backup or OneDrive lock files. Do not overwrite any target file.
- The user must review the copy preview, then manually run the script with `-ExecuteCopy -Confirm`. Only after the user confirms the copy is complete may the next audit skill be used.

## Output and gate

Create `docs/migration/seed-review.md` as a review artifact only after permission to write documentation. Mark `GATE_01_SEED_PREVIEW` `READY_FOR_REVIEW`. The user alone approves the seed decision. If copying is needed, the user manually runs the reviewed script, sets `repo_seed_status` to `USER_EXECUTED`, and approves `GATE_02_SEED_EXECUTION` with evidence. If copying is not needed, the user sets `repo_seed_status` to `NOT_REQUIRED` and `GATE_02_SEED_EXECUTION` to `NOT_APPLICABLE`. Stop.
