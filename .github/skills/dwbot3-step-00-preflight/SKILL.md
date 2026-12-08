---
name: dwbot3-step-00-preflight
description: Dwbot3 step 00 preflight for the gated DWbot3 Direct Internet Communication engineering pipeline. Invoke only at the matching pipeline stage.
user-invocable: true
disable-model-invocation: true
---

# Step 00 — Workspace preflight

Required `current_state`: `STEP_00_PREFLIGHT`. Before doing any work run `node scripts/validate-pipeline-state.mjs --for STEP_00_PREFLIGHT`. Stop on failure. Never change `current_state`; only the user may advance it after review and approval.

Permission: `READ_ONLY`. No file creation/editing, no Git write, no dependency installation.


# Mandatory execution contract

1. Read `AGENTS.md`, `.github/copilot-instructions.md`, and `docs/architecture/pipeline-state.json` before acting.
2. Validate the state file with `node scripts/validate-pipeline-state.mjs` where available. Independently verify actual Git and filesystem facts; the state file is not proof of current reality.
3. Confirm the canonical workspace is `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3` and `origin` is `https://github.com/pbrau014/dwbot3.git`.
4. Do not create clones, worktrees, alternate workspaces, or unapproved temporary files. DWbot2 is read-only source only for the authorized migration step.
5. Never execute PowerShell. Do not install dependencies, change the host, open public listeners, or perform Git writes unless the exact action has human approval.
6. The agent may set its own stage result to `READY_FOR_REVIEW`; it may not create human approvals or set human-only gates to `APPROVED`.
7. Never claim a test passed unless it ran; preserve TODO/SKIPPED/NOT RUN/NOT VERIFIED labels.

## Tasks

- Confirm the exact VS Code workspace folder and resolved repository root. Stop if it is not the canonical DWbot3 path.
- Confirm `git rev-parse --show-toplevel`, `git remote -v`, `git status --short --branch`, current branch, HEAD SHA, and whether `.git` is a directory (no worktree).
- Confirm Node and npm versions without changing them; expected Node target from user instructions is `26.13.1`. Also record Python and Pester availability if read-only commands are permitted.
- Check for OneDrive sync/lock indicators, staged or untracked secrets, live DB/WAL/SHM files, node_modules, and unexpected repo roots. Do not delete or modify them.
- Compare actual repository state with `pipeline-state.json`. Record whether the historical README-only report remains true, has changed, or is not verifiable.
- Do not proceed to STATE 0 if application sources are missing or the actual root/remote does not match.

## Output

Write `docs/architecture/step-00-preflight.md` only if a stage write is explicitly authorized; otherwise return a complete response and leave the repo untouched. Record facts, commands, exit statuses, and limitations. Mark `GATE_00_PREFLIGHT` as `READY_FOR_REVIEW` only if every required check is verified. Stop.
