# DWBOT privacy notice

**Version:** 0.1.14 pre-release source
**Last reviewed:** 2026-12-08
**Microsoft Store publisher display name:** dwbot
**Store product:** [DWBOT](https://apps.microsoft.com/detail/9NSSNWPV16DV) (9NSSNWPV16DV)
**Store package:** `dwbot.dwbot`

This notice describes the DWBOT Windows local client based on its current source and packaging configuration. The publisher has designated the contact below for privacy and technical support. Applicable publisher legal details and MSIX data handling remain subject to release review before public distribution.

## Information DWBOT stores

DWBOT stores the information an organizer or participant enters or imports to operate an event. Depending on enabled features, this can include event and tournament settings, participant names and game/Discord identifiers, schedules, submitted results, score inputs and calculations, review and correction history, screenshots or other evidence, application logs, and local backups. The application also stores operational state needed to resume work.

The existing EXE installer defaults to `%LOCALAPPDATA%\Programs\DWBOT`; portable copies run from their extracted location. The planned Microsoft Store MSIX installation uses a Windows-managed program directory. The local database and evidence are stored under `%LOCALAPPDATA%\DWBOT\data`. Runtime startup logs are stored under `%LOCALAPPDATA%\DWBOT\data\logs`, capped at 5 MiB per file with up to three files per stream. Installer transcripts are stored separately under `%LOCALAPPDATA%\DWBOT\logs` and may include local paths or setup error details. Rolling backups are stored separately under `%LOCALAPPDATA%\DWBOT\backups`. Exports are created only when an organizer requests an export. The organizer web interface binds to the local loopback address and opens in the default browser. Normal installation and use do not require administrator privileges.

Credentials used by configured integrations are stored through Windows Credential Manager. They are not intended to be written into application configuration files or included in backups. **DWBOT data and backup files are not encrypted by the application.** Protect the Windows account and backup locations accordingly. A person with access to the Windows profile or an exported backup may be able to read its contents.

The Participant Reader stores text drafts in browser storage for up to 24 hours. If a participant enables local recovery and starts a replay upload, the pending replay file can also be stored in browser IndexedDB and the Reader's local disk outbox until it is confirmed or removed. These local copies are not encrypted by DWBOT. A selected `python.log` is scanned locally only to find the configured score metric; unrelated lines are not decoded or retained, and DWBOT receives the score value, not the log file. The participant's original game file is not changed.

At startup, the Reader removes app-managed saved uploads containing an older full `python.log`, including combined replay-and-log uploads. Separate replay-only uploads are preserved. A participant may need to select the original replay again after a combined upload is removed; this avoids changing an uncertain delivery under its old receipt or creating a duplicate. If cleanup fails, evidence recovery is paused and the Reader reports the problem instead of retrying an old full-log upload. DWBOT's separate local operational logs record application diagnostics; they do not store participant `python.log` contents. Runtime logs are rotated automatically; installer transcripts are created per run and may remain until removed by the user.

## Information sent to other services

DWBOT is local-first. Network transmission depends on the integrations and event features the organizer configures. When enabled, the application may communicate with Discord services to validate or use a bot credential, read configured event/server information, and perform explicitly requested event actions such as publishing. The administrator screen also makes a non-blocking request to the DWBOT GitHub Releases API to check for a newer stable version; that request sends standard network metadata such as the computer’s IP address, but no event data or credentials. If the organizer completes and confirms a participant gateway route, participants’ browsers can connect through the selected HTTPS host or tunnel. The gateway returns only the event’s approved public participant view after the participant uses a one-time invitation; it does not expose the local database, private evidence, logs, or administrator controls. The organizer’s tunnel provider may process connection metadata. Signed updates shared through Discord contain only the configured public participant view. The application also makes local loopback requests between its own processes and browser; those requests remain local unless the organizer separately confirms a remote route.

Do not enter participant or event information unless you have permission to process and share it with the selected services. Check the privacy terms of any service to which you choose to send information. The application source does not implement a first-party analytics or advertising feature; this statement is limited to the application code and is not a guarantee about third-party services, dependencies, or Windows itself.

## Retention and deletion

For the existing unpackaged installer, event data remains on the computer until the organizer deletes it or chooses the data-removal option during uninstall. Uninstalling while keeping data leaves the local data directory in place. Microsoft Store MSIX app reset or uninstall may delete package-managed or virtualized data; persistence of the DWBOT database, WAL, evidence, logs, and backups across MSIX reset or uninstall has not yet been verified. Before resetting, uninstalling, or changing distribution channels, close DWBOT cleanly and use its backup/export functions to save a recoverable copy in a user-controlled location outside the package-managed data directories. Verify that the backup can be restored before removing the installation. Requested participant roster exports are saved to Desktop, then Documents, with `%LOCALAPPDATA%\DWBOT\Exports` as the fallback when Windows blocks the first locations. Backups are retained according to the local backup policy and may contain readable copies of application records. Deleting a local record does not delete copies already exported, backed up, or sent to an external service.

## Security and access

Use a password-protected Windows account, keep Windows and DWBOT updated, restrict access to the profile and backup folders, and keep backups in a location you control. Do not share installer logs or diagnostic bundles without checking them for personal or event information.

## Contact and release review

The Microsoft Store publisher display name is `dwbot`. The publisher's Store listing is https://apps.microsoft.com/detail/9NSSNWPV16DV. The Store listing is not itself a privacy-policy or support contact URL. For privacy questions, requests concerning personal information, or technical support, email dwbot.support@gmail.com. Do not include passwords, bot tokens, or private event records in an initial message. Before public release, verify the updated notice at its public URL, applicable retention, jurisdiction, legal entity (where applicable), and actual MSIX data persistence and uninstall behavior. This notice remains under release review.

**Public privacy policy:** https://github.com/pbrau014/dwbot2/blob/main/PRIVACY.md (canonical publication location; this updated revision is not yet merged to main)

**Monitored privacy/support contact:** [dwbot.support@gmail.com](mailto:dwbot.support@gmail.com)

**Applicable publisher legal entity and jurisdiction:** [USER-SUPPLIED: confirmed publisher legal details]
