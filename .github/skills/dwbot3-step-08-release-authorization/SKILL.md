---
name: dwbot3-step-08-release-authorization
description: Dwbot3 step 08 release authorization for the gated DWbot3 Direct Internet Communication engineering pipeline. Invoke only at the matching pipeline stage.
user-invocable: true
disable-model-invocation: true
---

# Step 08 — Release authorization

Required `current_state`: `STEP_08_RELEASE_REVIEW`. Before doing any work run `node scripts/validate-pipeline-state.mjs --for STEP_08_RELEASE_REVIEW`. Stop on failure. Never change `current_state`; only the user may advance it after review and approval.

Permission: `READ_ONLY_RELEASE_REVIEW` until user explicitly authorizes an exact Git/release action.


# Mandatory execution contract

1. Read `AGENTS.md`, `.github/copilot-instructions.md`, and `docs/architecture/pipeline-state.json` before acting.
2. Validate the state file with `node scripts/validate-pipeline-state.mjs` where available. Independently verify actual Git and filesystem facts; the state file is not proof of current reality.
3. Confirm the canonical workspace is `C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3` and `origin` is `https://github.com/pbrau014/dwbot3.git`.
4. Do not create clones, worktrees, alternate workspaces, or unapproved temporary files. DWbot2 is read-only source only for the authorized migration step.
5. Never execute PowerShell. Do not install dependencies, change the host, open public listeners, or perform Git writes unless the exact action has human approval.
6. The agent may set its own stage result to `READY_FOR_REVIEW`; it may not create human approvals or set human-only gates to `APPROVED`.
7. Never claim a test passed unless it ran; preserve TODO/SKIPPED/NOT RUN/NOT VERIFIED labels.

## Tasks

- Verify all human gates and approval records; review final diff and branch; confirm all mandatory tests, CI checks, manual host evidence, migration backup/restore, release notes, operator docs, support diagnostics, and rollback instructions.
- Confirm no secrets, SQLite DB/WAL/SHM, private certificates, live tunnel endpoint values, test scratch files, or unreviewed config changes are in the diff.
- Confirm legacy signed-file verification has not been retired unless acceptance and a separate explicit deprecation approval authorize it.
- Present a release recommendation, list exact files/commit scope, and identify separately whether the user has authorized commit, push, merge, tag, or PR. Approval of one action does not imply approval of the others.

## Stop condition

Do not perform any Git write or release operation unless the user explicitly instructs the exact action in the current context and the matching approval record exists. Record release readiness and stop.
