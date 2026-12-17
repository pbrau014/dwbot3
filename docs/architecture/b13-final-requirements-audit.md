# B13 final requirements and security audit

Candidate ecb8672341ff758cac4d400fd10ac7b7d2dbc3e8 on verify/b11-b12-closeout-delivery. This is an offline audit of the combined candidate. Final release acceptance remains open.

## Evidence

- [Workflow 117](https://github.com/pbrau014/dwbot3/actions/runs/50130908907) passed 5/5 jobs. Windows Node 1849 passed, 43 skipped. Ubuntu Node 1829 passed, 63 skipped. Both Python jobs passed 42 tests and 16 subtests. Both schema jobs passed 12 tests. Windows diagnostics passed 6.
- Windows focused security regression passed 105/105. Covered gateway scope, server boundaries, signatures, role access, frozen admission, replay recovery, Discord authorization, correction and policy boundaries. See security-regression.log.
- Focused acceptance regression passed 174 tests with one legacy skip. The workbook inventory test could not locate its candidate-only Python helper in the main checkout. Running the exact candidate helper separately in the project-local virtual environment verified all six sheets and pinned workbook and inventory hashes. See acceptance-regression.log and workbook-verifier.log. CI ran the committed helper in its normal checkout.
- The browser organizer flow passed locally against the B08–B10 candidate with a real browser and synthetic verified replay output. The browser-specific patch remains unpublished. Workflow 117 does not establish real-device acceptance.
- Local Node is 26.13.1. The candidate package, .nvmrc and CI pin 26.15.0. CI configured the project pin. The workspace instructions still name 26.13.1. Resolve the documentation discrepancy with the owner before installed-host acceptance.

## Requirements trace

| Plan | Offline evidence and disposition |
| --- | --- |
| 1 | IMPLEMENTED: canonical checkout and prior changes preserved. Game files are read-only inputs. No live host changes made. |
| 2 | PARTIALLY IMPLEMENTED: saved policy and server-side eligibility tests pass. A complete independent field-by-field review of every questionnaire and legacy saved profile remains unverified. |
| 3 | PARTIALLY IMPLEMENTED: workbook inventory and scorer parity, raw substitution and boundary tests pass. Real local log evidence qualified Damage and Kills for 9/9 cases. Independent real-world qualification of all 58 metrics remains open. Historical scoring reconciliation requires populated historical records. Owner-deferred tiebreaker requirements remain deferred. |
| 4 | IMPLEMENTED in offline tests: settings, version-aware policy, lock boundaries and setup readiness. Independent installed-host behavior remains unverified. |
| 5 | IMPLEMENTED in offline tests: event-scoped enrollment, gateway authorization, signed updates and recovery. Separate off-network participant device, overlapping-event live delivery and reconnect remain NOT VERIFIED. |
| 6 | PARTIALLY IMPLEMENTED: replay staging, parser recovery and physical evidence integrity tests pass. Prior local Sibir log established personal values. Opposing-captain and Training Room real captures remain unverified. |
| 7 | IMPLEMENTED in offline tests: frozen occurrence and participant association, automatic assignment and replay retries. Real opposing-captain merge remains unverified. |
| 8 | IMPLEMENTED in offline tests: Reader HTTP intake, scoped receipts, draft review, assignment and recalculation. External-device Reader acceptance remains open. |
| 9 | IMPLEMENTED in offline tests: authorized correction, preserved evidence, stale score invalidation and revised standings. Organizer browser test passed locally using synthetic evidence. |
| 10 | IMPLEMENTED in offline tests: activity and event availability regression passed. Local File Explorer interaction with an installed host remains unverified. |
| 11 | IMPLEMENTED in offline tests: closeout timing, appeal gates, publication revisions, archive and signed updates. Discord and feed clients were simulated. |
| 12 | PARTIALLY IMPLEMENTED: cross-platform regression and local focused checks passed as described. Live Discord registration, delivery, off-network Funnel, installed Windows host and real-world full-flow acceptance remain open. Final locked-source audit and main consolidation require separate release review. |

## Security review

| Boundary | Observation |
| --- | --- |
| Participant gateway | Loopback default, host and origin checks, bounded bodies, scoped invitations and session checks. Focused gateway tests passed. |
| Public updates | Signed snapshot verification checks expected event and key identity and verifies the signature over reconstructed data and sequence. Tamper tests passed. |
| Replay admission | Frozen policy and occurrence checks, transactional acceptance and physical artifact hash verification. Recovery and policy tests passed. |
| Administrative changes | Role checks and audited correction paths covered by focused tests. |
| Publication | Durable revisions and retry fencing covered by publication regression. External delivery remains unverified. |

This is a focused code and automated-test review. Independent penetration testing and live operational verification remain NOT VERIFIED. No claim of final security or release approval is made.

## Locked reference check

The local workbook, HTML and formula inventory match the SHA-256 values pinned in CI. The protocol schema matches the candidate Git blob. The local ignored reader-runtime-candidates-2026-11-11.json differs from the CI reference.

- Local Reader model SHA-256 9C580D93706DDA51C1B4845DEC30969C47689863CB1A96F030E766E1C2FFB2F6, 14496 bytes.
- CI pinned Reader model SHA-256 D9F8C9EAEF87819CE693E588D15FE1E0F5D488E29B5533701AEFE4CEF93924CD, 14537 bytes. The workflow specifies the authoritative digest.
- Local reference was left unchanged. Use the hash-verified CI reference for final Reader parity acceptance and reconcile the local copy through the owner before release.

The candidate contains no RULEBOOK.md, BASE_LOCKED.md or BLUEPRINT.md at the repository root. No locked source files were edited during this audit. The preexisting local AGENTS.md modification was preserved.
