---
mode: agent
description: "LEGACY COMPATIBILITY: Read-only canonical workspace and Git preflight. Prefer the Copilot Skill /dwbot3-step-00-preflight."
---

This is a compatibility wrapper for older VS Code Local-harness prompt-file workflows. The primary supported workflow is the Copilot Skill `/ dwbot3-step-00-preflight` (without the space). Current VS Code documentation states prompt files are Local-harness-only and that the Local harness is scheduled for removal in February 2027.

Invoke the matching skill at `.github/skills/dwbot3-step-00-preflight/SKILL.md`. Follow `AGENTS.md`, `.github/copilot-instructions.md`, `docs/architecture/pipeline-state.json`, and all human gates. Do not bypass gates or change permissions.
