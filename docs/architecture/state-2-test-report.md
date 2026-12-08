# STATE 2 — Test scaffolding report

- Approved ADR revision / HEAD: `0416ec5f6185a7a72f3222197c3d2837f84195b9`
- Test runner conventions inspected: Node `node:test`, repository test suite under `tests/*.test.js`, plus kit-provided contract scaffolds
- Test-only write scope: shared protocol schema, contract fixtures, Track 1/2/3 TODO acceptance scaffolds, test matrix, and this report
- Production source and test-runner dependencies were not changed

| Test ID | Exact file | Contract/requirement | Positive cases | Negative/boundary cases | Fake/integration | Current status | Execution evidence |
|---|---|---|---|---|---|---|---|
| T1-PROVIDER | `tests/networking/track1-provider-lifecycle.contract.test.mjs` | Provider lifecycle and Kill Switch | TODO | credentials, process, endpoint, retry, cancellation, redaction | Mocks required in STATE 3 | NOT IMPLEMENTED | Kit TODO scaffolds only |
| T2-CADDY | `tests/networking/track2-caddy-edge.contract.test.mjs` | Caddy loopback TLS edge | TODO | forwarded headers, exposure, CGNAT, external vantage | Mocks/manual required | NOT IMPLEMENTED | Kit TODO scaffolds only |
| T3-MESSAGING | `tests/messaging/track3-shared-foundation.contract.test.mjs` | Enrollment/auth/ACK/dedup/queue/recovery | TODO | replay, expiry, revoked device, sequence, fail-closed | Mock/in-memory required | NOT IMPLEMENTED | Kit TODO scaffolds only |
| C1-NODE-SCHEMA | `tests/contracts/node/contract-protocol-v1.test.mjs` | `schemas/protocol-v1.schema.json` | valid fixtures | unknown fields, malformed IDs, ACK rules, expiry semantic | Ajv fixture contract | FAILED / NOT VERIFIED | Exit 1: ERR_MODULE_NOT_FOUND: package `ajv` is not installed |
| C2-PYTHON-SCHEMA | `tests/contracts/python/test_contract_protocol_v1.py` | Shared protocol schema | valid fixtures | invalid fixtures | jsonschema contract | NOT RUN; pytest unavailable | Environment baseline |
| C3-PIPELINE | `tests/contracts/python/test_pipeline_state.py` | Pipeline state structure | approved state transitions | invalid transitions | static contract | NOT RUN; pytest unavailable | Environment baseline |

## Required groups

- Track 1: provider initialization/credential validation, endpoint extraction/allowlisting, authenticated registration, Reader notification/ACK, bounded reconnection, cancellation/shutdown, kill switch, child process cleanup.
- Track 2: Caddy loopback upstream, TLS/host checks, forwarded header validation, port exposure, DDNS/CGNAT, local vs external probe distinction.
- Track 3: enrollment, auth-before-upgrade, per-message authorization, message schema/semantics, ACK lifecycle, dedup/idempotency, expiry/replay, queue/fail-closed, DB durability and recovery.
- Cross-cutting: rate limits, clock skew, sleep/wake, secret redaction, diagnostic bundle allowlist, feature flags, legacy coexistence and rollback.

## TODO and not-yet-implemented targets

The kit TODO tests are intentionally not passing assertions. They must be bound to approved interfaces in STATE 3 and remain TODO until real implementation exists.

## Results and command evidence

- Baseline communication suite: 71 passed, 3 skipped, 0 failed.
- Python/pytest: unavailable.
- Pester: unavailable.
- Track 1/2/3 TODO scaffold run: 26 TODO, 0 pass, 0 fail.
- Node protocol contract: exit 1, `ajv` missing; no dependencies installed.
- Contract package dependencies: no dependency installation was performed in STATE 2.
- Execution status will be updated after the smallest offline Node scaffold run.

## Gate recommendation

`GATE_2_TRACK1_TESTS_CREATED = READY_FOR_REVIEW`
