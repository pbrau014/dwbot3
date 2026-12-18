---
applyTo: "**/*.ps1"
---
# PowerShell Safety Instructions

- Agents may execute PowerShell commands and scripts for authorized local work under `AGENTS.md`. Report whether a script was executed and record its actual result.
- Prefer read-only diagnostics. Use `SupportsShouldProcess` for any manual write operation.
- A mutating script must default to preview/no-op, require an explicit opt-in switch (for example `-ExecuteCopy`), use `ShouldProcess`, validate canonical source and destination, refuse path traversal, and never overwrite by default.
- Prefer a disposable VirtualBox guest for Windows system changes. Repository pipeline and external provider gates still apply.
- Every script description must state path, purpose, prerequisites/elevation, exact effects, risk, rollback, exact manual command, and expected output.
