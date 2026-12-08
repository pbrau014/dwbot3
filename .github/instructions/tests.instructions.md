---
applyTo: "tests/**/*.{js,mjs,cjs,py,ps1}"
---
# DWbot3 Test Instructions

- Inspect the repository's existing test runner and conventions before adding tests.
- Test externally observable behavior and failure paths. Prefer deterministic fakes, injected clocks, fake timers, fake provider APIs, and stubbed process supervisors.
- Never call live tunnel providers, public endpoints, production DNS/DDNS, real Windows credentials, real certificates, external vantage points, or router/firewall APIs in automated tests.
- Use synthetic identifiers and `example.invalid` URLs. Do not embed actual `.ts.net`, `trycloudflare.com`, or ngrok endpoints.
- Prefer in-memory SQLite. Do not create file-backed SQLite/WAL/SHM test files in the OneDrive workspace.
- A `todo`, skipped, placeholder, mock-only, or not-yet-runnable test is not a pass. Label it honestly.
- Include positive, negative, boundary, concurrency, retry, expiry, replay, deduplication, cancellation, shutdown, and secret-redaction cases where relevant.
- Assert bounded retries and backoff using a fake clock; never wait real minutes to test reconnection.
- Every test report records command, runtime versions, exit status, duration if available, and test type (mock/local/external/manual).
