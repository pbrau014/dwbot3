---
applyTo: "**/*"
---
# DWbot3 Security Instructions

- Treat every external payload, provider response, forwarded header, hostname, URL, and device-supplied field as untrusted.
- Authentication must complete before WebSocket upgrade or application message handling. Authorization is checked for each message/action, not only at connection time.
- Use short-lived, single-use enrollment invites; rate-limit redemption; bind credentials to registered devices; support revoke/rotate; never store plaintext credentials in SQLite or logs.
- Protect against replay, duplicate delivery, clock skew, message reordering, expiry bypass, token substitution, confused-deputy routing, DNS rebinding/spoofing, path traversal, header spoofing, and provider compromise.
- Never trust `X-Forwarded-*` headers unless received from the verified Caddy edge. Validate host, scheme, client identity, origin, and allowed endpoint domains.
- Provider processes must be started with argument arrays (not shell-concatenated command strings), bounded timeouts, sanitized environments, explicit output redaction, process-tree cleanup, and kill-switch cleanup.
- Do not auto-failover to a route unless it is independently authenticated, authorized, healthy, and within approved policy.
- Redact secrets before persistence or logging; diagnostics must be allowlist-based and sanitized.
- Treat public tunnel exposure as a high-risk, explicit-consent state. Tests use `.invalid` hostnames and synthetic credentials only.
