# Consolidation preparation for 733e7f6

Remote main is 07671d60ad1b504b63a6195628eb64bd08b61c04. Remote codex/organizer-log-review is 733e7f639174205debff37e46f8fd097f33d5543. The candidate contains main, with 70 commits ahead and zero behind. A fast-forward is possible if the refs stay at these values. The branch comparison covers 176 files. Consolidation remains pending.

Workflow 130 passed all five jobs. The isolated Windows installer checks passed. See VERIFICATION_733E7F6.md and CHECKPOINT_B_733E7F6.md.

## Live replay-to-standings status

Pending a shareable game-generated replay that matches bird_boy’s linked game account and test round. The synthetic fixture has no game packets. Prior checks independently showed live Discord intake, local production parsing, and scoring with standings. There is no evidence tying those results to one live submission. The watcher slash command and Discord tournament intake have distinct destinations. Acceptance requires following one tournament receipt through parser output, organizer approval, score revision and bird_boy’s standings.

The working-tree diff fingerprint is 70823ad78b67580beba3c41c8ac4fbe90865e66b. Existing policy edits are outside the candidate.

## Linked synthetic Discord exercise

On 733e7f6, the existing authorized private test webhook posted the Polar fixture for the bird_boy-linked intake fixture. Gateway message 1583398326412255325 yielded one review_required submission d58ab729-5173-40e7-b55c-feaaeecdc25a. The Gateway made zero history requests after posting. The review harness reused that ID and the actual retained file bytes in a separate isolated database. Simulated parser metadata and a matching synthetic log yielded 37,194 approved damage and 2,000 calculated points. All four fixture tests passed. The webhook exercised Gateway delivery. A bird_boy interactive submission, production decoding and an updated live standings response were not exercised in this run.

Evidence lives in .tmp-test-db/b14/discord-polar-linked.log and .tmp-test-db/b14/discord-polar-review.log.
- SHA-256 A6BFAE5BFCFCC604BF7F6793E58AB7EA8B544348BDD95120394E51AF31F2603B discord-polar-linked.log
- SHA-256 85D76ACD7A1DBE12860B7EDAA9E9AFB88D4F7BAB84598093FD73A65CB18EA758 discord-polar-review.log

## Real replay acceptance preflight

Owner authorized uploading a matching real replay in tournament-chat. Read all 30 local game replay headers and checked eight workspace replay files. No readable header matched brave_tha_waves. No upload was made. Source inspection on 733e7f6 also confirmed that /submit-replay archives the file and writes a post-match command receipt for its scoreboard. It does not create a participant scoring submission or assignment. A full acceptance run must exercise tournament intake separately with the same replay or add an explicit handoff.

## Local test alias workaround

Four checks passed using the original Bremen replay, the production organizer occurrence parser and a temporary participant called brave_tha_waves. The isolated fixture supplied the parsed owner's account ID as its test link and used the parsed map, mode and time. A synthetic log with that arena and 37,194 damage yielded 2,000 test points. This verifies the fixture flow only. No real account relinking, upload or published standings. Test log .tmp-test-db/b14/alias.log.

## Live Bremen slash submission

On 733e7f6 the approved, unmodified Bremen replay was attached to /submit-replay in tournament-chat by bird_boy in the Windows VM. GhostFace returned the private response “Tournament replay results unavailable. Check the arena, replay and game build.” The isolated real-parser listener connected but logged no parsed arena or successful receipt. The earlier organizer was still online. A competing response is possible, but the failing responder was not identified. No organizer review, scoring or updated standings were attributed to this interaction. The earlier local alias test remains separate. The read-only VM share was detached and the temporary listener was asked to close.

## Bremen retry on 733e7f6 — isolated Discord verification

The first test listener filtered the wrong channel. Corrected its filter to tournament-chat 1578904167429312664 and stopped the earlier organizer PID 20148 before starting the isolated candidate listener PID 11288. VM bird_boy submitted Bremen.wowsreplay with /submit-replay. The download matched the original byte for byte, SHA-256 16B3F78EE8A3BBBBB9E3CF2F3342EC433311AA26C5D7147FDAAB2C0F6F963E41. Production ReplayShark returned complete arena 1617636805085649 with 14 players. GhostFace sent a scoreboard and stored one command receipt.

Test-only handoff. The organizer review harness used the downloaded bytes in a separate in-memory fixture. It linked the replay owner to test alias brave_tha_waves, generated a matching synthetic log with 37,194 Damage and exercised organizer approval and scoring. Four checks passed. The score was 2,000. The test listener supplied isolated membership and a one-row projection using the exported calculated result. The live private /standings BREMEN733 response changed from empty at 08:31:21 UTC to #1 brave_tha_waves · TEST · 2000.000000 at 08:31:37 UTC. Verified visually as bird_boy. This exercises the real slash command paths with test adapters. Automatic watcher-to-tournament handoff, persistent tournament publication and genuine owner scoring remain unverified.

The test listener exited and the temporary VM share was detached.
The earlier organizer restarted as PID 7552. Discord rate limiting cleared and /api/health reported ready and Gateway connected. Reader listener resumed on port 59135.
- bremen-retry.out SHA-256 0E4AF9B602C8577F703B62E09B69E11A8DF15F28873ACDBC4FB0DFCB87A32376
- bremen-review.log SHA-256 3E69037E3A8228878B489D53982BFD70F66305A62E5D1DBF783589E6FDE0D948
- bremen-test-score.json SHA-256 7DEC04CAC9B0A1C10A5205C9F0877ED63FC8B98477473B737E5B8B5DF9232C60

## Local tournament handoff follow-up

Added optional event_code and game_id to /submit-replay. An event code selects existing authorized scoring intake and the accepted bytes feed the watcher. Without an event code the command provides a match preview. Supplying only a game ID returns guidance. Review and scoring still require organizer approval. The accepted receipt survives preview failure. Pinned Windows Node 26.15.0 passed 90 focused tests across five suites. This working-tree patch is outside the verified 733e7f6 candidate. Live registration, ordinary tournament publication and cross-platform verification of the patch remain pending.

## 65d3e6a follow-up on 2026-12-18

Supersedes the local patch status above. Pushed 65d3e6a2ccfc6e0e4381ab3247c968aa16b9cc9a to codex/organizer-log-review. Local origin/main comparison was 71 ahead and 0 behind. No merge. The 733e7f6 installer predates this fix.

- PASSED live Discord transport and tournament intake. With the earlier organizer stopped, bird_boy submitted Bremen.wowsreplay from the Windows VM in #tournament-chat using /submit-replay event_code BREMEN65. The scoped test gateway used the candidate handlers. ReplayShark returned a complete 14-player result for arena 1617636805085649 and Discord returned a private scoreboard.
- PASSED read-only SQLite and file checks after shutdown. One submission 37bf8062-ab8e-412f-b283-fc6de6c95504 for bird joined to artifact 89c14cc1-a261-4042-8fcb-55be7f307ca3. The stored digest and retained file matched the original SHA-256 16B3F78EE8A3BBBBB9E3CF2F3342EC433311AA26C5D7147FDAAB2C0F6F963E41.
- TEST-ONLY approval and scoring. Node 26.15.0 --test .tmp-test-db/b14/review65.test.mjs passed 4/4. A separate in-memory database reused the ID and bytes with an isolated brave_tha_waves alias, synthetic frozen occurrence and synthetic python.log. Organizer evidence approval returned approved_for_round_scoring. The workbook scorer mapped 37,194 Damage to 2,000 points. The score JSON SHA-256 was 7DEC04CAC9B0A1C10A5205C9F0877ED63FC8B98477473B737E5B8B5DF9232C60.
- PASSED live /standings display using a test projection. At 08:43:10 UTC bird_boy saw no standings. After the score JSON was supplied to the projection, at 08:43:23 UTC Discord displayed #1 brave_tha_waves · TEST · 2000.000000. The projection supplied rank and team.
- NOT VERIFIED ordinary organizer publication. The original intake DB had zero game_opening_snapshots and remained review_required. A new run needs a game frozen before upload, a verified roster link and matching evidence, then approval, scoring and publication in the same database. Never backfill a frozen game or treat synthetic damage as real.
- Windows focused Node tests passed 100/100. Local evidence under .tmp-test-db/b14 includes 65.out, review65.log, bremen65-score.json and handoff-final.log (SHA-256 8EEE306C6EE7955A4B3B624D574E01F66C9784548A168873DE2682C057D2BBAA).
- RESTORED stopped the isolated gateway, removed the transient BremenTest share and restarted the earlier organizer. GET /api/health reported ready and Discord connected after registration retries. Tailscale Funnel GET /healthz returned HTTP 200. The tracked diff fingerprint stayed 70823ad78b67580beba3c41c8ac4fbe90865e66b.

## Workflow 131 — PASSED

GitHub commit-scoped push lookup for 65d3e6a2ccfc6e0e4381ab3247c968aa16b9cc9a returned [run 50258886256](https://github.com/pbrau014/dwbot3/actions/runs/50258886256) with conclusion success. All five jobs passed. Windows passed protocol-contracts (including Node regression and integration), python-regression and windows-read-only-diagnostics. Ubuntu passed protocol-contracts and python-regression.

## BREMEN131 — same-database live test PASSED, 2026-12-18 UTC

This run supersedes the split-database limitation for the isolated test. Candidate 65d3e6a ran through a scoped Discord gateway with the normal organizer services, SQLite repositories, publication worker and participant projection. Setup used a synthetic one-player pilot, a historical game window matching the real replay, and the approved test alias. Organizer review used service calls under a test administrator, without exercising desktop UI authentication. This test does not establish real account ownership or actual battle Damage.

1. Game 3f6839a4-a336-4d7a-bf18-746ac708cbb6 was frozen at 09:04:05.057 before upload. The VM Discord session as bird_boy in #tournament-chat showed brave_tha_waves at 0.000000.
2. /submit-replay with event_code BREMEN131 created submission 372e3979-36a5-495a-8f61-cf049e9c7495 at 09:04:50.837 and artifact 5be18565-5ddc-4f4e-98f4-f7f0b88a9dca. The file matched the original Bremen SHA-256 above. ReplayShark returned complete arena 1617636805085649 with 14 players and one watcher receipt.
3. The organizer imported a synthetic python.log keyed to that arena (audit 44abba88-0ffd-4278-8caf-3d59427161a7) and approved 37,194 Damage (audit d228b715-2fc3-4738-81b4-3f95a8847018). The submission advanced from review_required to completed via administrator_assignment. The game closed.
4. Round calculation at 09:05:13.482 persisted one score c9368afc-e338-4d92-a6a3-7fe42621fdf9. Its structured result contains the live submission ID. The stored 2,000,000,000 microunits equal 2,000 points. Input SHA-256 2b17b129fceb1826243c22febe0fdc2b9551780763c2ee4617d6e70739ff9256.
5. The normal outbox worker published the [Discord participant hub](https://discord.com/channels/1559037347939749960/1578904167429312664/1583409795405189143) at 09:05:14.192. Source and published versions both equaled 5 with no error. The VM showed the live /standings response for BREMEN131 at the calculation timestamp, #1 brave_tha_waves · 2000.000000. No score file or substituted projection was used.

Local execution used pinned Node 26.15.0 with .tmp-test-db/b14/one.mjs live. The closed %TEMP%/dwbot-bremen131-one-live/db/dwbot.sqlite3 SHA-256 was 7DF4F06621DB063A57CB71D15AB168725FE5A5DC2991F82395D704C1B1E4D1EF. Read-only SQLite queries verified the game assignment, submission lineage, score and publication. PRAGMA integrity_check returned ok and foreign_key_check returned no rows. Local one.out SHA-256 14720760426AF781864C448044AF8BA768EA753C31951A6A2F59C6B8C7CAE731.
Cleanup verified. The scoped gateway stopped, the transient BremenTest share was removed, and the earlier organizer returned ready with Discord connected after rate-limit retries. The public Tailscale Funnel health check returned 200. No merge or installer rebuild performed.

## Pre-merge verification for 65d3e6a

git ls-remote origin confirmed main at 07671d60ad1b504b63a6195628eb64bd08b61c04 and codex/organizer-log-review at 65d3e6a2ccfc6e0e4381ab3247c968aa16b9cc9a. Local refs matched. git merge-base --is-ancestor succeeded. The candidate is 71 commits ahead, zero behind, with 176 changed files. A fast-forward is possible at these refs. Recheck before updating main.

Recomputed all nine SHA-256 entries in CHECKPOINT_B_65D3E6A.md successfully. Workflow 131 and live BREMEN131 results above apply to this candidate. The installer is unsigned. Both receipts are local and untracked.

git diff --check main HEAD flagged whitespace in docs/architecture/b04-02-versioned-policy-reader.md and src/participant-viewer/resources/README.txt. Left these committed files intact. The candidate includes earlier committed development protocol history. The current four unstaged edits are separate and excluded. No staged changes. No merge, push, release or branch update performed.

## Main consolidation authorization

{"gate":"GATE_3_IMPLEMENTATION_AUTHORIZED","approved_by":"user","approved_at":"2026-12-18T09:16:02.8886258Z","scope":"Fast-forward main to 65d3e6a and push it to GitHub. Verify and record consolidation. Preserve four unstaged edits and locked files.","note":"Single operation only. No additional commits or force push."}

## Main consolidation — PASSED

On 2026-12-18 UTC, git merge-base --is-ancestor verified the fast-forward from 07671d60ad1b504b63a6195628eb64bd08b61c04 to 65d3e6a2ccfc6e0e4381ab3247c968aa16b9cc9a. git update-ref advanced the local main ref with the expected old SHA. A normal git push of the exact commit to refs/heads/main succeeded (07671d6..65d3e6a). No force push or merge commit.

git ls-remote origin refs/heads/main independently returned 65d3e6a2ccfc6e0e4381ab3247c968aa16b9cc9a. Local main, origin/main and HEAD matched, with zero divergence. The checkout stayed on codex/organizer-log-review. The one-operation pipeline entry was removed by restoring the original file bytes. No staged edits. The four tracked edits retained diff fingerprint 70823ad78b67580beba3c41c8ac4fbe90865e66b. Locked files were untouched.

The verified candidate passed workflow 131. Post-push [workflow 132](https://github.com/pbrau014/dwbot3/actions/runs/50264514871) completed successfully on 65d3e6a2ccfc6e0e4381ab3247c968aa16b9cc9a. All five jobs passed. Windows and Ubuntu each passed python-regression and protocol-contracts, including the full Node.js regression and Track 1-3 integration step. Windows also passed read-only Pester diagnostics. GitHub main, local main and origin/main still matched the tested commit. Consolidation verification is complete. This receipt remains local.
