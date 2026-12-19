# Communication changes — installer and Windows VM acceptance

Step 8 used unsigned development packages at the revisions listed below. The organizer and Reader have separate hashes. Workflow 147 verified d5cd57d only.

## Package evidence

1. Match the full verified Git SHA to both Windows and Ubuntu job receipts. Record the Windows stage manifest version, application version, Node and Python pins, scoring hash and package SHA-256. Check the Node 26.15.0 project pin against the older 26.13.1 charter entry before release. Keep pins unchanged during acceptance.
2. After authorized staging, run the following read-only preflight from the project root with the pinned Node runtime. Supply the application stage directory and the full SHA as parameters.

   ```powershell
   node scripts/check-communication-stage.mjs $StagePath $VerifiedCommit
   ```

   The preflight checks 63 required paths including both Reader entry points, shared forms and the package builder, plus the candidate’s complete SQL migration inventory (170 unique paths at schema 0110) against both the manifest bytes and committed source, allowing only line-ending normalization for the latter. It does not validate the entire installer. Reject dirty or unknown source state. Both dependency lock hashes and the Node and Python runtime versions must match. Check application version in the staged package.json. Compare the installer hash separately with its build receipt. Verify the full stage with the existing Windows packaging checks. Reject credentials, real databases, test drivers, invitations or original participant logs in the package.
3. Preserve the prior installer, its hash and isolated populated 0107 and 0109 fixtures. Exclude customer data. Record the guest snapshot name, free disk space and prior NAT state. Keep the host organizer, existing public listener and real Discord workspace untouched.

## Local rehearsal and rollback

Run from the repository root using the pinned Node executable.

~~~powershell
node --test --test-concurrency=3 tests/communication-stage.test.js tests/windows-application-stage.test.js tests/communication-modes.test.js tests/direct-communication-foundation.test.js tests/participant-data-migration.test.js
~~~

For the guest, take separate clean and populated snapshots. Start disconnected. Copy only verified artifacts and synthetic fixtures. Record before and after counts for the ledger, participants, submissions, results and queued deliveries. Compare the first 107 ledger rows including checksums. Run PRAGMA integrity_check and PRAGMA foreign_key_check on read-only copies of both the backup and upgraded database. Require ok and zero violations respectively. Restart twice and check for unchanged counts and no new migration backup. Verify schema 0110 includes reader_messages, screenshot_receipt_aliases and the snapshot_sha256 and snapshot_at columns in reader_result_posts. Existing result posts retain the original appeal clock and have no valid signed publication receipt until a new Reader refresh.

For each prior version take six distinct, self-contained SQLite copies with the application stopped. Use checkpointed synthetic databases without journal sidecars. Keep services offline. Include two roster members, a submission with a score and a queued publication. Capture before upgrade, the automatic backup, upgraded data, restart data, retained data after keep-data uninstall and restored prior data. Run from the project root using the verified runtime.

~~~powershell
node scripts/verify-communication-upgrade.mjs $Prior $AutomaticBackup $Upgraded $Restarted $Retained $Restored
~~~

Require the 0110 ledger, unchanged prior ledger entries, matching selected records and no new signed publication while disconnected. This checker only compares supplied copies. Verify the installer, version, actual uninstall and reinstallation separately. Do not copy a live SQLite database or delete sidecars to bypass a rejection.

On mismatch stop the guest organizer, keep networking disconnected and retain sanitized failure evidence. Restore the populated guest snapshot, verify the prior binary hash, reopen its original database and compare the saved counts, mode and queued revisions. Do not open the upgraded database with an older binary. Rehearse this rollback even on a successful upgrade before enabling test destinations.

## Guest matrix

| Check | Evidence required |
|---|---|
| Clean installation | Verified setup GUI in the isolated Windows guest. Confirm first launch, version, data directory, empty inbox, mode selection and no silent Discord provisioning. |
| Upgrade | Snapshot first. Repeat with populated 0107 and 0109 profiles with two participants, an assigned result, queued publication and custom HTTPS route. Check the automatic backup with SQLite integrity and foreign-key checks, original migration ledger, 0108–0110 schema, identities, scores, queued revisions, preferences and previous Reader profile. |
| Modes and recovery | Restart once in each mode. Check disabled channels stay inactive. Start Offline, change results, then choose Hybrid. Inspect every destination, change a revision, reject stale approval, restart while held and verify no publication. Approve current revisions and restart. Require one delivery per enabled target. |
| Discovery | Compare the CLI-only check with Find local Tailscale address on a disconnected machine and with Serve only or Funnel enabled. Preserve a custom URL. Verify no save or provider launch. Check the actual participant destination independently before sharing. |
| Installed helper | With a supported browser, select a synthetic game and battle ID. Choose a folder containing only synthetic logs. Start with one old result and a blank Battle ID. Confirm old results do not populate a score. Simulate rotation, a partial record and a later zero score. Verify multiple new IDs require a manual choice. Repeat with an explicit ID, cancellation, changed requirements, sign-out, denied access and a browser without directory selection. Verify no network submission until explicit confirmation. Run both browser and installed Readers. Include zero credits, Ship XP and Free XP in the local preview. Inspect the sent fields for the selected score only. Interrupt the acknowledgment and verify retry uses the same reference. Check the manual picker without folder access. |
| History and Hybrid chat | Open both Readers. Page beyond 50 messages, 20 private appeals, 10 submissions and 100 organizer inbox rows. Insert a new message between pages. Verify old results remain private after switching profiles. Use a test Discord workspace for explicit public sends and retries. Verify no mirroring of Reader-only drafts or private support to public channels. |
| Closed events | Compare an existing and a fresh invite. Check signed results, private history and appeals before and after the saved deadline. Verify chat, corrections, manual measurements, new replays and screenshots are blocked. Verify archived and withdrawn access fails. |
| Duplicate evidence | Send the same synthetic screenshot twice for one replay, once per channel. Reverse the order with a second replay. Verify one pending review per replay and stable receipts after review. Change the bytes on an existing upload ID and expect rejection. |
| Reader and case handling | Use two isolated browser profiles. Verify one-use enrollment, public chat, private organizer reply, duplicate retry, private appeal status and revocation. Confirm another participant cannot see support or decision text. Check an expired appeal and a changed retry. |
| Evidence and scoring | Use a synthetic log with private sentinels. Inspect the outbound measurement request for only event, submission, occurrence, arena, metric and value. Reject raw or rotated logs in attachment routes. Verify screenshot consent, optional replay upload, receipt recovery, correction, recalculation and ranking changes. |
| External acceptance | Only during an authorized live run, use Tailscale Funnel and compare the guest public path to the organizer’s actual egress. NAT with both sides using cellular does not establish separation. Interrupt and restore the guest adapter, verify a signed reconnect, and check manual Discord fallback only for linked Hybrid participants. Preserve the existing route. |
| Uninstall and rollback | Run keep-data uninstall in the disposable guest. Compare the database, profiles, backups and artifact hashes. Reinstall and verify the same results. To roll back use the guest snapshot or the verified pre-upgrade backup with its matching prior binary. Never run the old binary against a newer ledger. |

## Live checks after candidate verification

- Use a disposable organizer database, synthetic identities and two approved test destinations. Record the exact candidate hash at each endpoint. Back up the test database before upgrade and check the ledger and SQLite integrity before enabling communication.
- Reconnect from Offline after changing one submission status without changing the row count. A prior approval must fail. Reload the review and approve again. Verify restart releases only enabled destinations. Inspect actual outgoing traffic for all 16 ordered mode pairs, including sleep and wake.
- Use Tailscale Funnel with an independent client connection. Verify one-use codes, registration, a dropped acknowledgement, organizer restart, expired authorization during upload, and revocation. Repeat using a supported custom HTTPS route when available. Keep Cloudflare on hold.
- Verify a private support exchange and an explicitly public chat message from different devices. Disconnect Discord, retry after recovery, and verify a single public delivery. Confirm no public exposure of a private reply.
- Run the four-night scenario with ten synthetic participants. Compare 40 latest round results with projected totals and a signed Reader update, then compare live Discord standings. Check both correction retries and verify old revisions remain available.
- Repeat the folder and manual-picker paths on each target platform. Keep desktop installation, OS credential storage, sleep, IPv6 and cross-platform pairing results separate from simulated checks.

## Direct publication gates

Use an approved Direct event with no Discord connection. Confirm stale standings cannot close the event. Refresh signed standings as an enrolled participant and close the event. Verify an eligible appeal and decision are private. Require a fresh signed closed-event snapshot and expiry of the appeal window before archive. Verify archival removes participant access. Repeat Discord and Hybrid closeout using their existing publication requirements.

## Result record

Use one row per scenario and platform. Leave unobserved checks open. A local fixture cannot close a guest or a live test.

| Scenario | Candidate SHA | Package SHA-256 | OS and snapshot | Expected vs observed | Evidence reference | Status |
|---|---|---|---|---|---|---|
| Clean install and first launch | aecd3d6 | A | Windows 11 VM | Wizard, PROCESS_RUNNING, loopback and restored registration | local.json | PASSED |
| Upgrade, second startup and rollback | d5cd57d | D | Windows 11 VM | 0107, 0109 and 0110 rollback boots. 0111 data restoration only | guest/run-new-f004aea4.log | PASSED in stated scope |
| Keep-data uninstall and reinstall | d5cd57d | D | Windows 11 VM | Markers preserved and loopback recovered | guest/run-new-f004aea4.log | PASSED |
| Reader, route, session and provider recovery | aecd3d6 | A + R | Windows 11 VM and host | Cellular drop and recovery in VM. Separate host Reader survived organizer process restart | local.json and combined.json | PASSED with substitutes |
| Mixed tournament and signed publication | aecd3d6 | A + R | Host and VM Discord | 40 original and 40 revised Excel matches, two signed imports, one Discord message | combined.json | PASSED in stated scope |
| R11 offline tournament | aecd3d6 | A | Isolated Windows host installation | One selected Discord publication after reviewed reconnect. No excluded or repeat delivery | r11.json | PASSED |

Package SHA-256 keys

- A — organizer db2b372d0361e08cb472fbbc7f358b5b3ebb7a9f5a92017ee327deb23564261f
- R — Reader 766e28926c00d90eb79ba5d566106270b15f8d0bd62abef14253d3411ffce218
- D — earlier organizer 3be549297e3ca9ea663377c2bd52f2fdd69b4bf8fc7e41e0d46bddbe4cea313b

JSON receipts are in build/receipts/Step8-aecd3d6. Guest logs are relative to .tmp-test-db/acceptance-d5cd57d. The VM was DWBOT-Win11-Clean on B14-before-guest-acceptance. The older upgrade results remain specific to D. See docs/MASTER_PLAN.md Step 8 for the limits of each scenario.

## Closeout

Record each result, exact commit, hashes, guest OS, build configuration, counts and anonymized failures. Keep private text, tokens, user directories, addresses and raw logs out of receipts. Confirm that temporary public routes were removed and prior VM networking restored. Keep external delivery, installer acceptance and platform results open until independently observed.
