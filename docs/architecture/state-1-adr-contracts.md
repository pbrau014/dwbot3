# State 1 Architecture Decision Record, Threat Model, and Shared Contracts

## 1. Design Gate

- State: `STATE_1`
- Permission mode: `DESIGN_ONLY`
- Source: `docs/architecture/state-0-audit.md`
- Gate: `GATE_1_ADR_AND_CONTRACTS_APPROVED = PENDING`
- No production code or test files are changed by this document.

## 2. Scope and Evidence Basis

This ADR is derived from the verified findings in `docs/architecture/state-0-audit.md`.

Verified facts include:

- the authoritative application and SQLite database run on the organizer Windows PC;
- the Participant Reader runs on participant PCs or devices;
- the existing Participant Gateway binds only to `127.0.0.1`;
- Tailscale Funnel and Cloudflare Tunnel are the only implemented/checked managed route paths;
- ngrok is questionnaire guidance only;
- Caddy guidance proxies only to the loopback gateway;
- signed Ed25519 snapshots are implemented and the live gateway is gated;
- replay forwarding, browser write relay, OCR, and other legacy operation relay paths are held;
- Windows sleep protection uses a hidden PowerShell process to set execution state;
- live data is rejected from OneDrive/source directories and normally belongs under `%LOCALAPPDATA%`;
- no shared `schemas/protocol-v1.schema.json` currently exists at the repository root.

Official provider documentation reviewed for this design:

- Tailscale Funnel is available on all plans and is currently beta; it uses an encrypted public TCP proxy and only DNS names in the tailnet domain. It requires the Funnel node attribute and HTTPS certificates and is limited to public ports 443, 8443, and 10000.
- Cloudflare Tunnel publishes a public application through outbound-only `cloudflared` connections, without a publicly routable inbound origin.

Provider terms, limits, and availability can change. Live acceptance remains a STATE_5 host operation.

## 3. Architecture Decision Summary

| ADR | Decision |
|---|---|
| 1 | Tailscale Funnel first, Cloudflare named Tunnel second, Caddy direct public edge third |
| 2 | ngrok is explicitly unsupported and may not be selected as an active managed route |
| 3 | Caddy terminates public TLS and forwards to loopback; Node never listens publicly |
| 4 | The owner PC hosts authoritative state; Readers initiate all network connections |
| 5 | Track 3 protocol is a separate connection engine from the existing read-only snapshot gateway |
| 6 | Held/deprecated/manual features remain distinct and unavailable until authorized |
| 7 | Enrollment extends existing one-use invitations with device/event/key lifecycle; it does not replace signed snapshots |
| 8 | Credential and private-key operations stay in the Windows account context; never pass secrets by argument or sync them |
| 9 | A genuine external participant vantage point is mandatory before route approval |
| 10 | Signed-file verification remains active throughout migration and provides rollback |

## 4. Mandatory Network Topology Discovery

### 4.1 Authoritative host

The **owner Windows PC** is authoritative. It owns:

- SQLite state;
- event, roster, scoring, evidence, and audit repositories;
- Discord publication runtime;
- snapshot signing private key;
- the loopback Participant Gateway;
- route and tunnel controllers;
- the Windows Credential Manager account context.

The owner service listens on loopback by default. It must not expose its general admin HTTP interface or SQLite database through a public edge.

### 4.2 Participant Reader

The Participant Reader runs on a participant Windows PC or portable browser-capable device. It stores only event-specific public profile and update state. It may use a gateway or signed files, but it does not own authoritative tournament state.

Participant Readers initiate outbound connections. The public edge or tunnel does not initiate application connections into the Reader.

### 4.3 Control plane and data plane

Control plane:

- owner questionnaire and setup UI;
- route readiness and external checks;
- provider command guidance or guarded tunnel lifecycle;
- enrollment authorization;
- replay/command policy decisions.

Data plane:

- public snapshot reads;
- signed update distribution;
- Track 3 WebSocket commands/messages;
- acknowledgements and diagnostics.

For Track 1 and 2, public TLS terminates at the provider edge or Caddy. For Track 3, application messages remain application-authenticated and signed/encrypted where required after transport encryption. Transport TLS alone is not a substitute for enrollment identity or replay protection.

### 4.4 NAT, mobile, and network behavior

- The owner PC can be behind CGNAT or double NAT.
- Outbound-only tunnels are preferable where inbound router changes are unavailable or unsafe.
- Participant mobile/multi-network behavior depends on public DNS/provider availability and is not guaranteed by LAN checks.
- The Reader must support network loss, stale data, reconnect, and local signed snapshot recovery.
- The owner must keep the process awake during active event sessions. The existing sleep guard implementation is active only for configured Windows sessions and must have bounded cleanup.
- No bidirectional peer-to-peer hole punching or direct mobile-to-owner listener is approved.

### 4.5 Offline behavior

Signed snapshot files remain the offline/manual fallback. Existing Reader state remains usable while disconnected, but new live writes, acknowledgements, and synchronization remain queueable only if the contract marks them queueable.

Command-like operations default to fail-closed. Read-only snapshot refresh and participant-supplied evidence may use bounded durable queues where already designed.

## 5. Candidate Topology Comparison

### 5.1 Candidate A: Tailscale Funnel

Topology: Participant -> Tailscale public Funnel URL -> Tailscale relay -> owner Tailscale daemon -> loopback Node gateway.

Strengths:

- already represented in code;
- outbound/managed route reduces router changes;
- provider edge hides owner IP;
- simple public HTTPS URL.

Weaknesses:

- beta status;
- node policy and HTTPS requirements;
- provider quota/availability and tailnet account dependence;
- public URL and provider token compromise risk.

### 5.2 Candidate B: Cloudflare Tunnel

Topology: Participant -> Cloudflare DNS/edge -> `cloudflared` outbound connector -> loopback Node gateway.

Strengths:

- outbound-only connector;
- separate named tunnel/DNS model;
- no router forwarding for the owner PC;
- well suited to a controlled public hostname.

Weaknesses:

- requires Cloudflare account/tunnel credentials;
- operator-run daemon;
- availability checker is guidance-only today;
- DNS and tunnel route configuration are manual.

### 5.3 Candidate C: Caddy direct route

Topology: Participant -> public DNS -> router ports 80/443 -> Caddy on owner PC -> loopback Node gateway.

Strengths:

- owner controls public TLS edge;
- Caddy configuration already designed for loopback upstream;
- no third-party tunnel token on the normal request path.

Weaknesses:

- public IP/DNS/router/firewall/public certificate dependencies;
- fails under CGNAT or double NAT;
- exposes public listening ports;
- requires external vantage and ongoing CA operations.

### 5.4 Recommended topology

Use Tailscale Funnel as the first managed route because it has executable control code and no router forwarding requirement. Use Cloudflare named Tunnel second because it uses outbound-only connections and already has guidance/checker code. Preserve Caddy/direct route as a third manual fallback.

The minimal trust boundary is:

```text
Participant Reader
  -> public provider TLS/DNS edge
  -> provider tunnel outbound to owner PC
  -> Caddy (Track 2) or provider proxy (Track 1)
  -> 127.0.0.1:private gateway/engine
  -> owner SQLite and application services
```

The general Admin UI is never routed publicly.

## 6. Legacy Signed-File and Loopback Migration Plan

### 6.1 Roles

- Producer: owner DWBOT.
- Signing key owner: owner Windows account, protected signing private key.
- Public trust owner: event package/key ID distribution.
- Reader verifier: participant DWBOT Viewer.

### 6.2 Preserve

- Ed25519 signatures;
- event-code and key-ID binding;
- snapshot sequence numbers;
- compact JSON/text file compatibility;
- stale/update sequence conflict rules;
- public-only key distribution;
- local Reader SQLite update history.

### 6.3 Signature rules

- full updates and delta updates remain signed;
- sequence values are monotonic and positive;
- a Reader rejects wrong event, wrong key ID, tampering, stale sequence, or sequence conflict;
- replay or deduplication uses idempotency key plus envelope fingerprint;
- signed-file expiry is defined as publication freshness/reuse policy, not as cryptographic signature expiry alone;
- clock skew is bounded and authoritative UTC timestamps are used for signed metadata.

A future live WebSocket protocol must not weaken these rules. It may carry a signed snapshot or signed acknowledgement envelope, but it cannot accept unsigned data for snapshot state.

### 6.4 Coexistence

Phase 1:

- signed-file mode remains the default/manual fallback;
- live Reader mode is opt-in and only after external route verification.

Phase 2:

- Track 3 can add live synchronization while signed snapshots remain a canonical export/import recovery mechanism.

Phase 3:

- signed-file distribution is not removed while any Reader lacks live enrollment or while route access is degraded.

### 6.5 Rollback

- Stop the live Track 3 listener/engine via Kill Switch;
- preserve signed snapshot sequences and signed-file export;
- revoke live device sessions and subscriptions;
- leave Read-only Gateway and existing signed update package intact;
- restore SQLite from an atomic backup only through the existing safe restore workflow;
- never silently downgrade an enrolled Reader or delete update history.

## 7. Threat Model

| Asset / boundary | Threat | Mitigation |
|---|---|---|
| Public HTTP/HTTPS endpoint | Reconnaissance, DDoS, host-header abuse, browser-origin bypass | Loopback origin, allowlisted Host headers, no Origin, bounded bodies/headers, route challenge, external provider controls |
| Provider account/token | Account takeover or tunnel credential theft | Protected owner credentials, least privilege, no plaintext in config/logs, revoke provider token/tunnel, Kill Switch |
| Reader identity | Lost/stolen device, stale session, malicious Reader | Short-lived session + one-use enrollment, event/device binding, rotation, revocation, signed snapshots |
| Enrollment | Replay or brute-force invitation abuse | 40-64 char codes, digest-only storage, 10-minute TTL, per-participant rate limit, one-use consume |
| Replay/substitution | Replay old snapshot or message | Monotonic sequence, nonce/idempotency, signature, event/key binding, duplicate response cache |
| WebSocket upgrade | Auth bypass or origin confusion | Dedicated upgrade path, mandatory enrollment token, exact Host/origin policy, no upgrade on read-only gateway |
| DNS/endpoint | Provider or DNS spoofing | HTTPS verification, pinned public signing key, exact key/event ID, certificate/hostname validation |
| CGNAT/double NAT | False route readiness | Owner-side check plus genuine external vantage and explicit separate-network confirmation |
| Windows process | Privilege escalation or helper misuse | UI runs under owner Windows account, helper allowlists credential names/actions, no secret arguments, no elevation request |
| Credential/private key | Plaintext extraction or sync | Credential Manager/CNG/private-key non-export; account context; encrypted memory; no OneDrive or logs |
| Clock | Expiry/sequence confusion | UTC normalized timestamps, bounded skew, local and server sequence checks |
| SQLite/WAL | OneDrive sync, corruption, lock race | `%LOCALAPPDATA%` only, source/OneDrive rejection, WAL, busy timeout, atomic pre-migration `.bak`, backup verification |
| Logs/support bundle | PII, credentials, paths | Allowlist and sanitization, schema 2 support bundle, no raw logs or credential fields |

## 8. TLS Termination and Application Authentication

### 8.1 Track 1: Tailscale Funnel

- TLS is used between the Participant Reader and the Tailscale HTTPS Funnel endpoint.
- Tailscale terminates at the owner-side proxy and forwards to loopback Node.
- Plaintext HTTP is visible only on the loopback segment between the owner Tailscale daemon and Node.
- Tailscale provider relay is not considered application authorization.
- Existing snapshot/session auth and signed snapshot verification remain required.

### 8.2 Track 2: Caddy

- TLS terminates at Caddy.
- Caddy sends plaintext HTTP only to `127.0.0.1:<persisted gateway port>`.
- Caddy is not allowed to proxy to the DWBOT Admin UI or public gateway port.
- TLS does not replace viewer enrollment or signed snapshot verification.

### 8.3 Track 3 engine

- Public WebSocket transport is HTTPS/WSS at the Tailscale/Cloudflare/Caddy edge.
- Provider terminates TLS and forwards to a dedicated loopback Track 3 engine.
- Application-level enrollment, per-message signing/authentication or AEAD when specified, idempotency, acknowledgements, and event-key binding are independent of provider TLS.
- The existing read-only gateway remains HTTP-only and receives no WebSocket upgrade.

## 9. Ten Mandatory Architecture Decisions

### Decision 1: Provider priority

**Approved design:** Tailscale Funnel first, Cloudflare named Tunnel second, Caddy/direct forwarding third. The priority follows verified code and lower setup friction. Provider terms and live acceptance remain re-checked in STATE_5.

### Decision 2: ngrok

**Unsupported/unselectable.** Remove it from active route selection and policy in implementation. Retain only explanatory documentation as a future provider candidate. ngrok receives no adapter or credential handling.

### Decision 3: Direct route

Caddy remains the public TLS edge for direct routing. The Node Participant Gateway remains bound to `127.0.0.1`. Caddy proxies only to that loopback port and never to the owner Admin UI.

### Decision 4: Network topology and initiator

Owner PC hosts authoritative state and accepts route-originated public traffic. Participant Reader initiates outbound HTTP/WS connections. There is no public listener in Node or inbound Reader-to-Node command tunnel.

### Decision 5: Read-only gateway separation

The existing read-only gateway owns snapshot, reader-history, and replay evidence routes only. A future Track 3 protocol must use a dedicated loopback engine, dedicated routes, separate authorization policy, and no socket upgrade on the read-only gateway.

### Decision 6: Feature reconciliation

- `PARTICIPANT_LIVE_GATEWAY_ENABLED=true`: active behind route checks.
- OCR/replay score extraction/browser relay: `ON HOLD` or `DISABLED/GATED`.
- Legacy hosted participant feed/operation relay: `DEPRECATED/RETIRED`.
- Caddy/Tailscale/Cloudflare setup: implemented guidance or partial adapter; live route readiness remains `NOT VERIFIED`.
- Signed-file fallback: `IMPLEMENTED` and remains active.
- ngrok: `MANUAL GUIDANCE ONLY` but unselectable.
- Windows Credential Manager: `IMPLEMENTED` at unit level and `NOT VERIFIED` live.

### Decision 7: Per-device enrollment

Extend existing one-use invitations:

- owner creates an enrollment code and 10-minute invitation;
- code exchange returns an event-bound short-lived session;
- Track 3 additionally creates a device record with random device ID/public key and monotonically revocable session ID;
- private signing key remains owner-side;
- Reader stores only public event profile/key material and per-device public credential material;
- lost Reader revocation is event-specific;
- key rotation creates a new key ID and requires explicit Reader re-enrollment or signed migration package.

### Decision 8: Windows account and private-key context

The owner UI and background process run in the same Windows account context that owns the credentials. Supported private keys are stored under Credential Manager/CNG private-key protection or Windows Certificate Store non-exportable keys. Credential names are allowlisted. A secret never crosses process arguments. UI and background processes share via local IPC/API only after local authorization. Interactive elevation is not a default.

### Decision 9: External vantage

Route readiness requires:

1. owner-side HTTPS health check;
2. genuine request from a network outside the owner LAN/NAT;
3. one-use external challenge reached;
4. explicit organizer confirmation.

LAN, localhost, NAT-loopback, and private IPv4 checks are never sufficient.

### Decision 10: Signed-file coexistence and rollback

Signed-file verification is the canonical cross-device fallback until Track 3 passes security, offline, reconnect, and migration acceptance. No signed-file endpoint/key/recovery behavior is removed during coexistence. Kill Switch restores read-only/signed-only operation. SQLite and Reader update history must remain recoverable.

## 10. Track 3 Shared Contract

The repository has no `schemas/protocol-v1.schema.json` at present. This is a design gap identified by STATE_0 and reconciled here: create a versioned contract as a dedicated, later-stage implementation artifact. The JSON contract, Node implementation, and Python contracts must use the same schema.

### 10.1 Envelope

Proposed `protocol-v1.schema.json` envelope:

```json
{
  "schemaVersion": 1,
  "messageId": "base64url UUID or 128-bit identifier",
  "eventCode": "A-Z0-9_-",
  "sender": "owner|reader",
  "senderDeviceId": "device identifier",
  "operation": "message.operation identifier",
  "sequence": "positive monotonic integer",
  "occurredAt": "normalized UTC",
  "ttlMs": "bounded 1 minute to 24 hours",
  "idempotencyKey": "globally unique per sender operation",
  "payload": "operation-specific object",
  "authentication": {
    "keyId": "allowlisted key ID",
    "nonce": "base64url nonce",
    "signatureOrMac": "base64url"
  }
}
```

Rules:

- unknown fields are rejected;
- payload size is bounded;
- event, device, key ID, timestamp, TTL, sequence, and idempotency are validated;
- read-only snapshots are never sent through a write-capable operation;
- commands are denied unless explicitly authorized and the device is enrolled.

### 10.2 ACK states

Every Track 3 operation has states:

- `ACCEPTED`: owner admitted and validated the operation;
- `DELIVERED`: owner/Reader transport handed it to the destination;
- `PROCESSED`: destination applied the operation;
- `REJECTED`: validation, authorization, sequence, policy, or terminal conflict failed.

ACK envelope includes `messageId`, `operationId`, `idempotencyKey`, `state`, `terminal`, `code`, `processedSequence`, `occurredAt`, and bounded detail.

### 10.3 Idempotency and retries

- `(senderDeviceId, eventCode, idempotencyKey)` identifies the operation;
- the owner stores operation fingerprint and terminal result;
- retry with the same key and payload returns the original result;
- same key with changed payload or authorization returns conflict;
- ACK is independent of duplicate operation execution;
- queue entries are retained with monotonic retry state and backoff.

### 10.4 Queue policy

Queueable:

- bounded snapshots/deltas already marked transferable;
- participant evidence uploads where their existing application policy permits it;
- reader ACK receipts;
- diagnostic telemetry with allowlisted fields.

Fail-closed:

- authorization, enrollment, revocation, key rotation;
- score changes;
- award/fulfillment decisions;
- final closeout or irreversible organizer actions.

No write operation is queueable unless the owner-side command contract explicitly marks it queueable and defines conflict handling.

### 10.5 Heartbeats and reconnect

- heartbeat interval: 25-30 seconds;
- configurable default: 27 seconds;
- missed heartbeat threshold: 2 consecutive misses;
- heartbeats carry sequence and connection nonce, not secret payload;
- reconnection uses bounded exponential backoff with full jitter;
- stale socket heartbeats must not be used by a replacement connection.

## 11. Connection State Machine

```text
DISABLED -> CONFIGURED -> STARTING -> CONNECTING -> AUTH -> CONNECTED
                                                    |
                                                    v
                                            DEGRADED
                                                |
                                                v
                                         RECONNECTING
                                                |
                                                v
                                     FAILED or STOPPING
                                                |
                                                v
                                             STOPPED
```

Rules:

- `DISABLED`: no public route or protocol enabled;
- `CONFIGURED`: route and credentials are present;
- `STARTING`: tunnel/Caddy/engine startup requested;
- `CONNECTING`: TCP/TLS/edge reachable;
- `AUTH`: enrollment/session handshake;
- `CONNECTED`: application session authorized;
- `DEGRADED`: missed heartbeats or partial delivery;
- `RECONNECTING`: bounded backoff and same device/session resume;
- `FAILED`: retry or circuit breaker limit reached;
- `STOPPING`: Kill Switch or organizer stop requested;
- `STOPPED`: no orphan child process or listener remains.

Backoff:

- 1 second initial;
- 2x exponential;
- 30-second capped interval;
- 10-30% jitter;
- circuit breaker opens after bounded consecutive failures;
- circuit breaker half-open only after a cool-down;
- idle timeout: 30 minutes unless active operation resets it;
- Kill Switch immediately cancels retry timers and attempts to stop child processes.

## 12. SQLite Extensions

No schema implementation is proposed or created in STATE_1. The future migration may include:

| Table | Purpose |
|---|---|
| `protocol_devices` | event/device public ID, key ID, status, enrolled/revoked timestamps |
| `protocol_sessions` | session ID, device ID, event code, expiry, revocation, connection nonce |
| `protocol_outbox` | queued messages, idempotency key, fingerprint, sequence, state, retry count, next attempt |
| `protocol_inbox` | deduplication and terminal ACK retention |
| `protocol_acks` | message/operation ACK state and timestamp |
| `protocol_connection_events` | sanitized connection state transitions and provider route ID |
| `protocol_reconciliation` | signed snapshot/Track 3 sequence reconciliation |

Retention rules:

- no plaintext secrets or provider tokens;
- no payload encryption key material;
- operation payload retention follows existing evidence policy;
- Inbox/ACK entries are bounded and pruned with audit-safe retention;
- indexes cover event/device/idempotency/session/sequence keys;
- foreign keys and migration ledger remain authoritative.

OneDrive/WAL isolation:

- live and test SQLite remain outside OneDrive and source checkout;
- use `.tmp-test-db/` for repository tests or `:memory:`;
- WAL/SHM stay beside the database and must never be synchronized;
- test cleanup must remove exact resolved `.tmp-test-db` files only.

Pre-migration strategy:

- use one transactionally consistent `.bak`/SQLite snapshot before a migration;
- verify integrity immediately;
- retain at least 5 verified migrations when already supported;
- rollback uses the existing restore workflow and never copies live WAL directly;
- downgrade of protocol or Reader packages is not implicit.

## 13. Sanitized Diagnostic Bundle

The existing support bundle is a basis. Track 3 additions must include:

- protocol schema version;
- connection state and bounded state-transition history;
- provider class: `tailscale_funnel`, `cloudflare_tunnel`, `caddy_direct`, or `none`;
- heartbeat interval/miss count;
- retry/circuit-breaker state;
- queue depth and terminal rejection count;
- generic TLS handshake class;
- route challenge state;
- enrollment/session status without invitation codes or device keys.

Forbidden fields:

- secrets, private/public key material, provider tokens;
- invitation or session bearer values;
- local SQLite paths or source paths;
- raw tournament participant content;
- replay logs or screenshot bytes;
- credentials or DNS/account identifiers.

## 14. Windows Account and Credential Design

- Windows Credential Manager credentials are account/profile scoped.
- Background services must run as the owner account or an explicitly configured service account; no provider secret is shared across accounts.
- UI and background process private-key access requires the same verified account policy.
- Windows CNG non-exportable keys are preferred for Ed25519 signing if supported by the selected key provider.
- A per-environment CNG/Certificate Store design must record exportability, account context, backup/restore, and rotation behavior before implementation.
- Secret values are passed only through stdin or protected APIs; never argv/environment/files/logs.

## 15. Installer and Rollback Architecture

Installer stages:

1. verify runtime stage and hashes;
2. inventory binaries/scripts/extensions;
3. install or update application files;
4. preserve data outside the source and OneDrive;
5. preserve/restore credentials;
6. launch, health-check, and expose rollback.

No automatic updater is approved. Full signed installers remain manual.

Rollback:

- keep prior application stage and database migration backup;
- stop child processes and tunnel controller;
- restore prior program files through existing installer behavior;
- do not remove credentials or Reader data;
- restore SQLite only after owner confirmation;
- signed-file fallback remains available.

## 16. Required Architecture Diagrams

### Diagram 1: Current topology

```mermaid
flowchart LR
  O[Owner PC - authoritative Node application] --> DB[(SQLite under LOCALAPPDATA)]
  O --> A[Admin browser on owner LAN]
  O --> G[Loopback Participant Gateway 127.0.0.1]
  P[Participant Reader] -->|HTTP/HTTPS/TLS| R[Public route or signed-file import]
  R --> G
  P -. signed file fallback .-> P
```

### Diagram 2: Track 1 Tailscale Funnel flow

```mermaid
sequenceDiagram
  participant R as Participant Reader
  participant T as Tailscale Funnel relay
  participant D as owner tailscale daemon
  participant G as loopback Node gateway
  R->>T: HTTPS request
  T->>D: encrypted tunnel proxy
  D->>G: plaintext HTTP on 127.0.0.1
  G->>D: response
  D->>T: encrypted response
  T->>R: HTTPS response
```

### Diagram 3: Track 2 Caddy direct flow

```mermaid
sequenceDiagram
  participant R as Participant Reader
  participant DNS as public DNS
  participant C as Caddy TLS edge
  participant G as loopback Node gateway
  R->>DNS: resolve hostname
  DNS-->>R: public IP
  R->>C: HTTPS
  C->>G: HTTP only to 127.0.0.1
  G-->>C: snapshot/session response
  C-->>R: TLS response
```

### Diagram 4: Track 3 engine

```mermaid
flowchart TB
  Edge[Public TLS edge] --> LW[Loopback Track 3 listener]
  LW --> Auth[Enrollment/auth handshake]
  Auth --> SM[Connection state machine]
  SM --> Out[Durable outbox]
  SM --> In[Inbox/dedup]
  Out --> Ack[ACK engine]
  In --> Ack
  Ack --> App[Authorized application services]
  App --> SQLite[(SQLite)]
  K[Kill Switch] --> LW
  K --> Out
```

### Diagram 5: Enrollment/auth handshake

```mermaid
sequenceDiagram
  participant Reader
  participant Edge
  participant Engine as Track 3 engine
  participant Owner as owner application
  Owner->>Engine: issue short-lived invite
  Engine-->>Owner: digest-only invite
  Owner-->>Reader: one-use code
  Reader->>Edge: exchange code + device public ID
  Edge->>Engine: authenticated TLS request
  Engine->>Owner: validate event/device
  Owner-->>Engine: approve/session
  Engine-->>Reader: short-lived device session
```

### Diagram 6: Message ACK/retry/dedup

```mermaid
sequenceDiagram
  participant S as Sender
  participant E as engine
  participant I as inbox/outbox
  participant A as authorized application
  S->>E: envelope + idempotencyKey
  E->>I: validate/dedup/fingerprint
  I-->>E: new or prior
  E->>S: ACCEPTED
  E->>A: process
  alt success
    A-->>E: terminal result
    E->>S: DELIVERED/PROCESSED
  else failure
    E->>S: REJECTED
  end
  opt retry
    S->>E: same key/payload
    E->>S: prior terminal ACK
  end
```

### Diagram 7: Connection state machine

```mermaid
stateDiagram-v2
  [*] --> DISABLED
  DISABLED --> CONFIGURED
  CONFIGURED --> STARTING
  STARTING --> CONNECTING
  CONNECTING --> AUTH
  AUTH --> CONNECTED
  CONNECTED --> DEGRADED
  DEGRADED --> RECONNECTING
  RECONNECTING --> AUTH
  RECONNECTING --> FAILED
  CONNECTED --> FAILED
  FAILED --> STOPPING
  CONFIGURED --> STOPPING
  STOPPING --> STOPPED
  STOPPED --> CONFIGURED
```

### Diagram 8: Desktop/IPC boundaries

```mermaid
flowchart LR
  UI[Browser owner UI] -->|loopback/session token| IPC[owner HTTP/IPC boundary]
  IPC --> Core[application services]
  Core --> SQLite[(SQLite)]
  Core --> Cred[Credential Manager/CNG]
  Core --> Engine[Track 3 engine]
  Supervisor[owner watchdog] --> Child[owner worker]
  Supervisor --> Sleep[sleep guard]
  Engine --> IPC
  Child --> Core
```

### Diagram 9: Credential and key trust boundaries

```mermaid
flowchart TD
  UA[owner Windows account] --> CM[Credential Manager]
  UA --> CNG[Windows CNG/Certificate Store]
  CM --> App[DWBOT application]
  CNG --> Sign[Ed25519 signing service]
  Sign --> Pub[public key/key ID export]
  App -->|never secrets| Logs[logs/support bundle]
  Pub --> Reader[Participant Reader public trust]
  Cred[provider credentials] --> CM
```

### Diagram 10: Installer and rollback

```mermaid
flowchart LR
  Stage[verified runtime stage] --> Build[hash inventory/sign stage]
  Build --> Package[installer/ZIP]
  Package --> Install[safe update install]
  Install --> Preserve[preserve data/credentials]
  Preserve --> Check[health verification]
  Check -->|pass| New[new application]
  Check -->|fail| Rollback[prior stage/data restore]
  Rollback --> Signed[restore signed-file fallback]
```

### Diagram 11: Cross-language test architecture

```mermaid
flowchart LR
  Schema[schemas/protocol-v1.schema.json] --> Node[Node contract tests]
  Schema --> Python[Python contract tests]
  Schema --> Fixtures[versioned fixtures]
  Node --> Unit[offline unit tests]
  Node --> Integration[isolated loopback integration]
  Python --> Replay[Python replay contract tests]
  Unit --> Report[STATE_2 test report]
  Integration --> Report
  Replay --> Report
```

## 17. Implementation Non-Goals for STATE_1

- no tunnel executable start;
- no Cloudflare or Tailscale account operation;
- no Caddy installation or route publication;
- no public listener;
- no SQLite migration;
- no credential write/read;
- no production code;
- no test file;
- no PowerShell execution;
- no Git branch/commit/push.

## 18. Exit Criteria

This document is complete only as a design artifact. Before STATE_2:

- a human must approve every mandatory decision;
- `GATE_1_ADR_AND_CONTRACTS_APPROVED` must be changed to `APPROVED`;
- no automatic state transition may occur;
- only then may STATE_2 create Track 1 test files.
