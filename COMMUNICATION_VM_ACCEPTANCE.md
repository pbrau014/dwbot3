# Communication changes — installer and Windows VM acceptance

This procedure prepares a future candidate. No installer was built or installed in the local development pass. Use a verified commit that includes migrations 0108 and 0109. Neither 17ccf62 nor workflow 136 includes these changes.

## Package evidence

1. Match the full verified Git SHA to both Windows and Ubuntu job receipts. Record the Windows stage manifest version, application version, Node and Python pins, scoring hash and package SHA-256. Check the Node 26.15.0 project pin against the older 26.13.1 charter entry before release. Keep pins unchanged during acceptance.
2. After authorized staging, run the following read-only preflight from the project root with the pinned Node runtime. Supply the application stage directory and the full SHA as parameters.

   ```powershell
   node scripts/check-communication-stage.mjs $StagePath $VerifiedCommit
   ```

   The preflight checks 24 communication files against both the manifest bytes and committed source, allowing only line-ending normalization for the latter. It does not validate the entire installer. Inspect the dirty flag and account for any differences. Verify the full stage with the existing Windows packaging checks. Reject credentials, real databases, test drivers, invitations or original participant logs in the package.
3. Preserve the prior installer, its hash and an isolated populated 0107 fixture. Exclude customer data. Record the guest snapshot name, free disk space and prior NAT state. Keep the host organizer, existing public listener and real Discord workspace untouched.

## Guest matrix

| Check | Evidence required |
|---|---|
| Clean installation | Verified setup GUI in the isolated Windows guest. Confirm first launch, version, data directory, empty inbox, mode selection and no silent Discord provisioning. |
| Upgrade | Snapshot first. Use a populated 0107 profile with two participants, an assigned result, queued publication and custom HTTPS route. Check the automatic backup with SQLite integrity and foreign-key checks, original migration ledger, 0108 and 0109 tables, identities, scores, queued revisions, preferences and previous Reader profile. |
| Modes and recovery | Restart once in each mode. Check disabled channels stay inactive. Start Offline, change results, then choose Hybrid. Inspect every destination, change a revision, reject stale approval, restart while held and verify no publication. Approve current revisions and restart. Require one delivery per enabled target. |
| Installed helper | With a supported browser, select a synthetic game and battle ID. Choose a folder containing only synthetic logs. Check a missing log, a later matching zero score, cancellation, changed requirements, sign-out and denied access. Verify no network submission until explicit confirmation. Inspect the sent fields for the selected measurement only. Check the manual picker without folder access. |
| History and Hybrid chat | Open both Readers. Page beyond 50 messages, 20 private appeals, 10 submissions and 100 organizer inbox rows. Insert a new message between pages. Verify old results remain private after switching profiles. Use a test Discord workspace for explicit public sends and retries. Verify no mirroring of Reader-only drafts or private support to public channels. |
| Closed events | Compare an existing and a fresh invite. Check signed results, private history and appeals before and after the saved deadline. Verify chat, corrections, manual measurements, new replays and screenshots are blocked. Verify archived and withdrawn access fails. |
| Duplicate evidence | Send the same synthetic screenshot twice for one replay, once per channel. Reverse the order with a second replay. Verify one pending review per replay and stable receipts after review. Change the bytes on an existing upload ID and expect rejection. |
| Reader and case handling | Use two isolated browser profiles. Verify one-use enrollment, public chat, private organizer reply, duplicate retry, private appeal status and revocation. Confirm another participant cannot see support or decision text. Check an expired appeal and a changed retry. |
| Evidence and scoring | Use a synthetic log with private sentinels. Inspect the outbound measurement request for only event, submission, occurrence, arena, metric and value. Reject raw or rotated logs in attachment routes. Verify screenshot consent, optional replay upload, receipt recovery, correction, recalculation and ranking changes. |
| External acceptance | Only during an authorized live run, use Tailscale Funnel and compare the guest public path to the organizer’s actual egress. NAT with both sides using cellular does not establish separation. Interrupt and restore the guest adapter, verify a signed reconnect, and check manual Discord fallback only for linked Hybrid participants. Preserve the existing route. |
| Uninstall and rollback | Run keep-data uninstall in the disposable guest. Compare the database, profiles, backups and artifact hashes. Reinstall and verify the same results. To roll back use the guest snapshot or the verified pre-upgrade backup with its matching prior binary. Never run the old binary against a newer ledger. |

## Closeout

Record each result, exact commit, hashes, guest OS, build configuration, counts and anonymized failures. Keep private text, tokens, user directories, addresses and raw logs out of receipts. Confirm that temporary public routes were removed and prior VM networking restored. Keep external delivery, installer acceptance and platform results open until independently observed.
