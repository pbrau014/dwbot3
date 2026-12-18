# Source communication index

Static scan of 449 tracked src entries at 13db75c. File counts by extension: {"js":321,"py":8,"xlsm":1,"txt":1,"pdf":1,"html":4,"zip":1,"json":1,"css":2,"sql":107,"ps1":2}. Scanned text code, configuration and schema files. PDF, workbook, ZIP and text resources were inventoried by name only. No participant data was scanned.

## Route and command anchors

These are source excerpts for dispatch, validation and command construction. They can include disabled code, repeated checks and URL validation. A match does not establish reachability. For multi-line patterns follow the source link. See the [matrix](README.md) for runtime distinctions.

| Source | Expression (first 195 characters) |
|---|---|
| [discord/discord-rest-client.js:395](../../../src/discord/discord-rest-client.js#L395) | `const command = { name: 'dwbot-view', description: 'Get a one-use code for the read-only tournament viewer.', type: 1,` |
| [discord/discord-rest-client.js:404](../../../src/discord/discord-rest-client.js#L404) | `const command = { name: 'my-score', description: 'Privately check your own DWBOT submission score and status.', type: 1,` |
| [discord/discord-rest-client.js:416](../../../src/discord/discord-rest-client.js#L416) | `const command = { name: 'status', description: 'Privately check your event status, current round, or next scheduled session.', type: 1,` |
| [discord/discord-rest-client.js:424](../../../src/discord/discord-rest-client.js#L424) | `const command = { name: 'dwbot-health', description: 'Privately check the tournament database connection.',` |
| [discord/discord-rest-client.js:433](../../../src/discord/discord-rest-client.js#L433) | `const command = { name: 'receipt', description: 'Privately show your latest submission receipt and available file checksums.', type: 1 };` |
| [discord/discord-rest-client.js:441](../../../src/discord/discord-rest-client.js#L441) | `const command = { name: 'my-submissions', description: 'Privately list your recent DWBOT submissions and score status.', type: 1,` |
| [discord/discord-rest-client.js:450](../../../src/discord/discord-rest-client.js#L450) | `const command = { name: 'my-appeals', description: 'Privately check the status of your own tournament appeals.', type: 1,` |
| [discord/discord-rest-client.js:459](../../../src/discord/discord-rest-client.js#L459) | `const command = { name: 'my-events', description: 'Privately list your DWBOT tournaments and event codes.', type: 1 };` |
| [discord/discord-rest-client.js:467](../../../src/discord/discord-rest-client.js#L467) | `const command = { name: 'reader-update', description: 'Get a private signed update to import in the DWBOT Participant Reader.', type: 1,` |
| [discord/discord-rest-client.js:477](../../../src/discord/discord-rest-client.js#L477) | `const command = { name: 'report-values', description: 'Privately submit host-selected manual values for administrator review.', type: 1,` |
| [discord/discord-rest-client.js:492](../../../src/discord/discord-rest-client.js#L492) | `const command = { name: 'correct-result', description: 'Privately request a correction to your own result.', type: 1,` |
| [discord/discord-rest-client.js:507](../../../src/discord/discord-rest-client.js#L507) | `const command = { name: 'support-request', description: 'Privately send a structured request to the tournament administrator.', type: 1,` |
| [discord/discord-rest-client.js:535](../../../src/discord/discord-rest-client.js#L535) | `const command = { name: 'submit-result', description: 'Privately submit allowed replay evidence.', type: 1,` |
| [discord/discord-rest-client.js:548](../../../src/discord/discord-rest-client.js#L548) | `const command = { name: 'submit-screenshot', description: 'Privately attach a selected result-screen screenshot as evidence.', type: 1,` |
| [discord/discord-rest-client.js:567](../../../src/discord/discord-rest-client.js#L567) | `const command = { name: 'standings', description: 'Privately view the approved current tournament standings.', type: 1,` |
| [discord/discord-rest-client.js:577](../../../src/discord/discord-rest-client.js#L577) | `const command = { name: 'event-status', description: 'Privately view the approved current event status.', type: 1,` |
| [discord/discord-rest-client.js:586](../../../src/discord/discord-rest-client.js#L586) | `const command = { name: 'schedule', description: 'Privately view the approved event schedule.', type: 1,` |
| [discord/participant-viewer-gateway.js:245](../../../src/discord/participant-viewer-gateway.js#L245) | `const command = interaction.data?.name;` |
| [discord/participant-viewer-gateway.js:687](../../../src/discord/participant-viewer-gateway.js#L687) | `const command = interaction.data.name;` |
| [discord/participant-viewer-gateway.js:723](../../../src/discord/participant-viewer-gateway.js#L723) | `const serviceMethod = commandName === 'status' ? 'getLiveStatus' : commandName === 'event-status' ? 'getEventStatus' : 'getSchedule';` |
| [discord/participant-viewer-gateway.js:726](../../../src/discord/participant-viewer-gateway.js#L726) | `? await participantStatusService[serviceMethod]({ discordUserId: userId, eventCode, ...(commandName === 'schedule' ? { page } : {}) }) : null;` |
| [discord/participant-viewer-gateway.js:727](../../../src/discord/participant-viewer-gateway.js#L727) | `const content = commandName === 'status' ? participantLiveStatusReply(result)` |
| [discord/participant-viewer-gateway.js:728](../../../src/discord/participant-viewer-gateway.js#L728) | `: commandName === 'event-status' ? participantEventStatusReply(result) : participantScheduleReply(result);` |
| [feed/public-feed-server.js:85](../../../src/feed/public-feed-server.js#L85) | `if (url.pathname === '/healthz' && request.method === 'GET') { reply(response, 200, { status: 'ok' }); return; }` |
| [feed/public-feed-server.js:86](../../../src/feed/public-feed-server.js#L86) | `const publishMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/snapshot$/.exec(url.pathname);` |
| [feed/public-feed-server.js:87](../../../src/feed/public-feed-server.js#L87) | `const codeMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/viewer-codes$/.exec(url.pathname);` |
| [feed/public-feed-server.js:88](../../../src/feed/public-feed-server.js#L88) | `const readMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/snapshot$/.exec(url.pathname);` |
| [feed/public-feed-server.js:89](../../../src/feed/public-feed-server.js#L89) | `const replayMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/replay-submissions$/.exec(url.pathname);` |
| [feed/public-feed-server.js:90](../../../src/feed/public-feed-server.js#L90) | `const screenshotMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/screenshot-evidence$/.exec(url.pathname);` |
| [feed/public-feed-server.js:91](../../../src/feed/public-feed-server.js#L91) | `const participantOperationsMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/participant-operations$/.exec(url.pathname);` |
| [feed/public-feed-server.js:92](../../../src/feed/public-feed-server.js#L92) | `const participantOperationCapabilitiesMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/participant-operations\/capabilities$/.exec(url.pathname);` |
| [feed/public-feed-server.js:93](../../../src/feed/public-feed-server.js#L93) | `const participantOperationStatusMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/participant-operations\/(act_[A-Fa-f0-9]{32})$/.exec(url.pathname);` |
| [feed/public-feed-server.js:94](../../../src/feed/public-feed-server.js#L94) | `const participantOperationCancelMatch = /^\/v1\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/participant-operations\/(act_[A-Fa-f0-9]{32})\/cancel$/.exec(url.pathname);` |
| [feed/public-feed-server.js:95](../../../src/feed/public-feed-server.js#L95) | `const ownerOperationResultMatch = /^\/v1\/owner\/participant-operations\/(act_[A-Fa-f0-9]{32})\/result$/.exec(url.pathname);` |
| [feed/public-feed-server.js:96](../../../src/feed/public-feed-server.js#L96) | `const ownerOperationHealthMatch = /^\/v1\/owner\/events\/([A-Z0-9][A-Z0-9_-]{0,39})\/participant-operations\/health$/.exec(url.pathname);` |
| [feed/public-feed-server.js:154](../../../src/feed/public-feed-server.js#L154) | `if (url.pathname === '/v1/owner/participant-operations/claim' && request.method === 'POST') {` |
| [feed/public-feed-server.js:216](../../../src/feed/public-feed-server.js#L216) | `if (url.pathname === '/v1/viewer-sessions' && request.method === 'POST') {` |
| [feed/public-feed-server.js:225](../../../src/feed/public-feed-server.js#L225) | `if (url.pathname === '/v1/viewer-sessions' && request.method === 'DELETE') {` |
| [participant-viewer/server.js:489](../../../src/participant-viewer/server.js#L489) | `const publicRead = url.pathname === '/api/config' &#124;&#124; (url.pathname === '/api/snapshot' && !url.search);` |
| [participant-viewer/server.js:490](../../../src/participant-viewer/server.js#L490) | `if (request.method === 'GET' && url.pathname.startsWith('/api/') && !publicRead &&` |
| [participant-viewer/server.js:494](../../../src/participant-viewer/server.js#L494) | `if (request.method === 'GET' && url.pathname === '/api/connection-check') {` |
| [participant-viewer/server.js:497](../../../src/participant-viewer/server.js#L497) | `if (request.method === 'GET' && (url.pathname === '/api/heartbeat' &#124;&#124; (url.pathname === '/api/snapshot' && url.searchParams.get('cached') === '1'))) {` |
| [participant-viewer/server.js:519](../../../src/participant-viewer/server.js#L519) | `if (url.pathname === '/api/heartbeat') send(response, 200, { ...state, ...(recoveryRevision ? { recoveryRevision } : {}), eventCode: activeProfileCode,` |
| [participant-viewer/server.js:528](../../../src/participant-viewer/server.js#L528) | `if (!PARTICIPANT_LIVE_GATEWAY_ENABLED && (url.pathname === '/api/exchange' &#124;&#124; url.pathname === '/api/logout')) {` |
| [participant-viewer/server.js:531](../../../src/participant-viewer/server.js#L531) | `const optedInReplayUpload = request.method === 'POST' && url.pathname === '/api/replay-submissions' &&` |
| [participant-viewer/server.js:533](../../../src/participant-viewer/server.js#L533) | `if (isReadOnlyWriteRoute(url.pathname) && !optedInReplayUpload) {` |
| [participant-viewer/server.js:536](../../../src/participant-viewer/server.js#L536) | `if (url.pathname === '/api/diagnostics/export' && request.method === 'GET') {` |
| [participant-viewer/server.js:544](../../../src/participant-viewer/server.js#L544) | `if (url.pathname === '/api/diagnostics' && request.method === 'POST') {` |
| [participant-viewer/server.js:585](../../../src/participant-viewer/server.js#L585) | `if (url.pathname === '/' && (request.method === 'GET' &#124;&#124; request.method === 'HEAD')) { response.writeHead(302, { location: '/viewer', 'cache-control': 'no-store' }); response.end(); ret` |
| [participant-viewer/server.js:586](../../../src/participant-viewer/server.js#L586) | `if (url.pathname === '/api/config' && request.method === 'GET') { send(response, 200, { eventCode: activeProfileCode, eventPreconfigured: profiles.size === 1, signedUpdateAvailable: Boolean(getPr` |
| [participant-viewer/server.js:587](../../../src/participant-viewer/server.js#L587) | `if (url.pathname === '/api/protocol-v1/pair' && request.method === 'POST') {` |
| [participant-viewer/server.js:679](../../../src/participant-viewer/server.js#L679) | `if (url.pathname === '/api/protocol-v1/disconnect' && request.method === 'POST') {` |
| [participant-viewer/server.js:686](../../../src/participant-viewer/server.js#L686) | `if (url.pathname === '/api/event-profiles' && request.method === 'GET') {` |
| [participant-viewer/server.js:689](../../../src/participant-viewer/server.js#L689) | `if (['/api/reader-recovery','/api/reader-recovery/export'].includes(url.pathname) && ['GET','POST'].includes(request.method)) {` |
| [participant-viewer/server.js:694](../../../src/participant-viewer/server.js#L694) | `const result = url.pathname.endsWith('/export') ? await eventProfileStore.exportRecovery() : { ...await eventProfileStore.recoveryReport(), startupRecovery };` |
| [participant-viewer/server.js:697](../../../src/participant-viewer/server.js#L697) | `if (url.pathname.endsWith('/export')) { send(response, 405, { error: 'method_not_allowed' }); return; }` |
| [participant-viewer/server.js:721](../../../src/participant-viewer/server.js#L721) | `if (url.pathname === '/api/reader-backup-status' && request.method === 'GET') {` |
| [participant-viewer/server.js:726](../../../src/participant-viewer/server.js#L726) | `if (url.pathname === '/api/reader-save' && request.method === 'POST') {` |
| [participant-viewer/server.js:735](../../../src/participant-viewer/server.js#L735) | `if (url.pathname === '/api/reader-restore-last-good' && request.method === 'POST') {` |
| [participant-viewer/server.js:758](../../../src/participant-viewer/server.js#L758) | `if (url.pathname === '/api/event-profiles' && request.method === 'POST') {` |
| [participant-viewer/server.js:774](../../../src/participant-viewer/server.js#L774) | `if (url.pathname === '/api/select-event' && request.method === 'POST') {` |
| [participant-viewer/server.js:787](../../../src/participant-viewer/server.js#L787) | `const profileDeleteMatch = /^\/api\/event-profiles\/([A-Z0-9][A-Z0-9_-]{0,39})$/.exec(url.pathname);` |
| [participant-viewer/server.js:798](../../../src/participant-viewer/server.js#L798) | `const asset = ASSETS.get(url.pathname);` |
| [participant-viewer/server.js:812](../../../src/participant-viewer/server.js#L812) | `if (PARTICIPANT_RESOURCES.has(url.pathname) && (request.method === 'GET' &#124;&#124; request.method === 'HEAD')) {` |
| [participant-viewer/server.js:813](../../../src/participant-viewer/server.js#L813) | `try { sendParticipantResource(response, await loadParticipantResource(url.pathname), request.method); }` |
| [participant-viewer/server.js:817](../../../src/participant-viewer/server.js#L817) | `if (url.pathname === '/api/import-signed-update' && request.method === 'POST') {` |
| [participant-viewer/server.js:865](../../../src/participant-viewer/server.js#L865) | `if (url.pathname === '/api/exchange' && request.method === 'POST') {` |
| [participant-viewer/server.js:898](../../../src/participant-viewer/server.js#L898) | `if (url.pathname === '/api/snapshot' && request.method === 'GET') {` |
| [participant-viewer/server.js:936](../../../src/participant-viewer/server.js#L936) | `if (url.pathname === '/api/participant-operations/capabilities' && request.method === 'GET') {` |
| [participant-viewer/server.js:949](../../../src/participant-viewer/server.js#L949) | `if (url.pathname === '/api/participant-operations' && request.method === 'POST') {` |
| [participant-viewer/server.js:971](../../../src/participant-viewer/server.js#L971) | `const participantOperationStatusMatch = /^\/api\/participant-operations\/(act_[A-Fa-f0-9]{32})$/.exec(url.pathname);` |
| [participant-viewer/server.js:989](../../../src/participant-viewer/server.js#L989) | `const participantOperationCancelMatch = /^\/api\/participant-operations\/(act_[A-Fa-f0-9]{32})\/cancel$/.exec(url.pathname);` |
| [participant-viewer/server.js:1006](../../../src/participant-viewer/server.js#L1006) | `const replayCancellationMatch = /^\/api\/replay-submissions\/([A-Za-z0-9_-]{16,100})$/.exec(url.pathname);` |
| [participant-viewer/server.js:1007](../../../src/participant-viewer/server.js#L1007) | `const pendingReplayList = url.pathname === '/api/replay-submissions/pending';` |
| [participant-viewer/server.js:1039](../../../src/participant-viewer/server.js#L1039) | `if (url.pathname === '/api/replay-submissions' && request.method === 'POST') {` |
| [participant-viewer/server.js:1102](../../../src/participant-viewer/server.js#L1102) | `if (url.pathname === '/api/screenshot-evidence' && request.method === 'POST') {` |
| [participant-viewer/server.js:1132](../../../src/participant-viewer/server.js#L1132) | `if (url.pathname === '/api/logout' && request.method === 'POST') {` |
| [runtime/direct-communication-server.js:20](../../../src/runtime/direct-communication-server.js#L20) | `origin.pathname !== '/' &#124;&#124; origin.search &#124;&#124; origin.hash) {` |
| [runtime/direct-communication-server.js:111](../../../src/runtime/direct-communication-server.js#L111) | `if (request.method === 'GET' && url.pathname === '/v1/enrollment-status' && !url.search && !url.hash) {` |
| [runtime/direct-communication-server.js:122](../../../src/runtime/direct-communication-server.js#L122) | `const rotationRequest = request.method === 'POST' && url.pathname === '/v1/rotate';` |
| [runtime/direct-communication-server.js:123](../../../src/runtime/direct-communication-server.js#L123) | `if (request.method !== 'POST' &#124;&#124; (!rotationRequest && url.pathname !== ENROLLMENT_PATH) &#124;&#124; url.search &#124;&#124; url.hash) {` |
| [runtime/http-server.js:502](../../../src/runtime/http-server.js#L502) | `if (savedRoute.schemaVersion === 1 && parsed.protocol === 'https:' && !parsed.username && !parsed.password && parsed.pathname === '/' && !parsed.search && !parsed.hash && !parsed.port) {` |
| [runtime/http-server.js:1209](../../../src/runtime/http-server.js#L1209) | `if (!PARTICIPANT_LIVE_GATEWAY_ENABLED && url.pathname.startsWith('/api/setup/participant-gateway/')) {` |
| [runtime/http-server.js:1212](../../../src/runtime/http-server.js#L1212) | `const staticAsset = STATIC_ASSETS.get(url.pathname);` |
| [runtime/http-server.js:1223](../../../src/runtime/http-server.js#L1223) | `if (url.pathname === '/api/admin/update-check' && ['GET', 'POST'].includes(request.method)) {` |
| [runtime/http-server.js:1241](../../../src/runtime/http-server.js#L1241) | `if (url.pathname === '/api/admin/support-bundle' && request.method === 'GET') {` |
| [runtime/http-server.js:1261](../../../src/runtime/http-server.js#L1261) | `/^\/api\/admin\/direct-comms\/devices\/(dev_[A-Za-z0-9_-]{1,80})\/revoke$/.exec(url.pathname);` |
| [runtime/http-server.js:1263](../../../src/runtime/http-server.js#L1263) | `/^\/api\/admin\/direct-comms\/devices\/(dev_[A-Za-z0-9_-]{1,80})\/(approve&#124;suspend&#124;reinstate)$/.exec(url.pathname);` |
| [runtime/http-server.js:1265](../../../src/runtime/http-server.js#L1265) | `/^\/api\/admin\/direct-comms\/devices\/(dev_[A-Za-z0-9_-]{1,80})\/rotation-challenge$/.exec(url.pathname);` |
| [runtime/http-server.js:1267](../../../src/runtime/http-server.js#L1267) | `/^\/api\/admin\/direct-comms\/devices\/(dev_[A-Za-z0-9_-]{1,80})\/rotate$/.exec(url.pathname);` |
| [runtime/http-server.js:1268](../../../src/runtime/http-server.js#L1268) | `if (url.pathname === '/api/admin/direct-comms/status' && request.method === 'GET' &#124;&#124;` |
| [runtime/http-server.js:1269](../../../src/runtime/http-server.js#L1269) | `url.pathname === '/api/admin/direct-comms/kill-switch' && request.method === 'POST') {` |
| [runtime/http-server.js:1319](../../../src/runtime/http-server.js#L1319) | `if (url.pathname === '/api/admin/direct-comms/devices' && request.method === 'GET' &#124;&#124;` |
| [runtime/http-server.js:1320](../../../src/runtime/http-server.js#L1320) | `url.pathname === '/api/admin/direct-comms/invites' && request.method === 'POST' &#124;&#124;` |
| [runtime/http-server.js:1429](../../../src/runtime/http-server.js#L1429) | `const resultAction = /^\/api\/admin\/post-match-replays\/([1-9][0-9]{0,39})\/(merge&#124;decision&#124;archive)(?:\/([a-zA-Z0-9_.-]+))?$/.exec(url.pathname);` |
| [runtime/http-server.js:1451](../../../src/runtime/http-server.js#L1451) | `if (url.pathname === '/api/admin/post-match-replays' && request.method === 'GET') {` |
| [runtime/http-server.js:1468](../../../src/runtime/http-server.js#L1468) | `if (url.pathname === '/api/admin/backups' && request.method === 'GET' &#124;&#124;` |
| [runtime/http-server.js:1469](../../../src/runtime/http-server.js#L1469) | `['/api/admin/backups/save-copy', '/api/admin/backups/restore-copy', '/api/admin/backups/secondary'].includes(url.pathname) && request.method === 'POST') {` |
| [runtime/http-server.js:1480](../../../src/runtime/http-server.js#L1480) | `if (url.pathname === '/api/admin/backups/save-copy' && hasOnlyKeys(body, ['destinationDirectory'])) {` |
| [runtime/http-server.js:1482](../../../src/runtime/http-server.js#L1482) | `} else if (url.pathname === '/api/admin/backups/restore-copy' && hasOnlyKeys(body, ['bundlePath'])) {` |
| [runtime/http-server.js:1484](../../../src/runtime/http-server.js#L1484) | `} else if (url.pathname === '/api/admin/backups/secondary' && hasOnlyKeys(body, ['enabled', 'destinationDirectory'])) {` |
| [runtime/http-server.js:1495](../../../src/runtime/http-server.js#L1495) | `if (url.pathname === '/api/health' && request.method === 'GET') {` |
| [runtime/http-server.js:1538](../../../src/runtime/http-server.js#L1538) | `if (url.pathname === '/api/session' && request.method === 'POST') {` |
| [runtime/http-server.js:1572](../../../src/runtime/http-server.js#L1572) | `if (url.pathname === '/api/session/resume' && request.method === 'POST') {` |
| [runtime/http-server.js:1607](../../../src/runtime/http-server.js#L1607) | `if (url.pathname === '/api/submissions' && request.method === 'POST') {` |
| [runtime/http-server.js:1680](../../../src/runtime/http-server.js#L1680) | `if (url.pathname === '/api/score-collections' && request.method === 'POST') {` |
| [runtime/http-server.js:1748](../../../src/runtime/http-server.js#L1748) | `const mapModeCorroborationMatch = /^\/api\/submissions\/([A-Za-z0-9_-]{1,80})\/replay-runs\/([A-Za-z0-9_-]{1,80})\/map-mode-corroboration$/.exec(url.pathname);` |
| [runtime/http-server.js:1793](../../../src/runtime/http-server.js#L1793) | `const eventItemMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})$/.exec(url.pathname);` |
| [runtime/http-server.js:1794](../../../src/runtime/http-server.js#L1794) | `const eventParticipantExportMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participants\/export$/.exec(url.pathname);` |
| [runtime/http-server.js:1795](../../../src/runtime/http-server.js#L1795) | `const eventParticipantsMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participants$/.exec(url.pathname);` |
| [runtime/http-server.js:1796](../../../src/runtime/http-server.js#L1796) | `const attendanceMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participants\/([A-Za-z0-9_-]{1,80})\/attendance$/.exec(url.pathname);` |
| [runtime/http-server.js:1797](../../../src/runtime/http-server.js#L1797) | `const participationLimitsMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participation-limits$/.exec(url.pathname);` |
| [runtime/http-server.js:1798](../../../src/runtime/http-server.js#L1798) | `const linkEventParticipantMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participants\/link$/.exec(url.pathname);` |
| [runtime/http-server.js:1799](../../../src/runtime/http-server.js#L1799) | `const viewerInviteMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participants\/([A-Za-z0-9_-]{1,100})\/viewer-invites$/.exec(url.pathname);` |
| [runtime/http-server.js:1800](../../../src/runtime/http-server.js#L1800) | `const participantViewerPackageMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participant-viewer-package$/.exec(url.pathname);` |
| [runtime/http-server.js:1801](../../../src/runtime/http-server.js#L1801) | `const participantEventProfileMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participant-event-profile$/.exec(url.pathname);` |
| [runtime/http-server.js:1802](../../../src/runtime/http-server.js#L1802) | `const participantViewerUpdateMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participant-viewer-update$/.exec(url.pathname);` |
| [runtime/http-server.js:1803](../../../src/runtime/http-server.js#L1803) | `const evidenceMatch = /^\/api\/submissions\/([A-Za-z0-9_-]{1,100})\/evidence$/.exec(url.pathname);` |
| [runtime/http-server.js:1804](../../../src/runtime/http-server.js#L1804) | `const screenshotReviewMatch = /^\/api\/screenshot-evidence\/([A-Za-z0-9_-]{16,100})\/review$/.exec(url.pathname);` |
| [runtime/http-server.js:1805](../../../src/runtime/http-server.js#L1805) | `const screenshotQueueMatch = url.pathname === '/api/screenshot-evidence' && request.method === 'GET';` |
| [runtime/http-server.js:1806](../../../src/runtime/http-server.js#L1806) | `const participantRewardClaimReviewMatch = /^\/api\/participant-reward-claims\/([A-Za-z0-9_-]{1,100})\/review$/.exec(url.pathname);` |
| [runtime/http-server.js:1807](../../../src/runtime/http-server.js#L1807) | `const pythonLogCandidateReconcileMatch = /^\/api\/python-log-candidates\/([A-Za-z0-9_-]{1,100})\/reconcile$/.exec(url.pathname);` |
| [runtime/http-server.js:1808](../../../src/runtime/http-server.js#L1808) | `const participantRewardClaimQueueMatch = url.pathname === '/api/participant-reward-claims' && request.method === 'GET';` |
| [runtime/http-server.js:1809](../../../src/runtime/http-server.js#L1809) | `const artifactContentMatch = /^\/api\/artifacts\/([A-Fa-f0-9-]{36})\/content$/.exec(url.pathname);` |
| [runtime/http-server.js:1810](../../../src/runtime/http-server.js#L1810) | `if (url.pathname === '/api/setup/application-preferences' && ['GET','POST'].includes(request.method)) {` |
| [runtime/http-server.js:1849](../../../src/runtime/http-server.js#L1849) | `if (url.pathname === '/api/setup/application-readiness' && request.method === 'GET') {` |
| [runtime/http-server.js:1863](../../../src/runtime/http-server.js#L1863) | `if (url.pathname === '/api/setup/pilot/backup' && request.method === 'POST') {` |
| [runtime/http-server.js:1874](../../../src/runtime/http-server.js#L1874) | `if (['/api/setup/pilot','/api/setup/pilot/start','/api/setup/pilot/revise','/api/setup/pilot/new'].includes(url.pathname)) {` |
| [runtime/http-server.js:1878](../../../src/runtime/http-server.js#L1878) | `const createNext = url.pathname.endsWith('/new');` |
| [runtime/http-server.js:1879](../../../src/runtime/http-server.js#L1879) | `const start = url.pathname.endsWith('/start');` |
| [runtime/http-server.js:1880](../../../src/runtime/http-server.js#L1880) | `const revise = url.pathname.endsWith('/revise');` |
| [runtime/http-server.js:1911](../../../src/runtime/http-server.js#L1911) | `if (url.pathname === '/api/setup/pilot-starter/complete' && request.method === 'POST') {` |
| [runtime/http-server.js:1925](../../../src/runtime/http-server.js#L1925) | `if (url.pathname === '/api/setup/questionnaire' && request.method === 'GET') {` |
| [runtime/http-server.js:1953](../../../src/runtime/http-server.js#L1953) | `if (['/api/setup/questionnaire', '/api/setup/questionnaire/reset'].includes(url.pathname) && request.method === 'POST') {` |
| [runtime/http-server.js:1970](../../../src/runtime/http-server.js#L1970) | `if (url.pathname.endsWith('/reset')) {` |
| [runtime/http-server.js:1998](../../../src/runtime/http-server.js#L1998) | `if (url.pathname === '/api/setup/questionnaire/review' && request.method === 'POST') {` |
| [runtime/http-server.js:2037](../../../src/runtime/http-server.js#L2037) | `if (url.pathname === '/api/setup/readiness' && request.method === 'GET') {` |
| [runtime/http-server.js:2051](../../../src/runtime/http-server.js#L2051) | `if (url.pathname === '/api/setup/participant-gateway/verify-route' && request.method === 'POST') {` |
| [runtime/http-server.js:2075](../../../src/runtime/http-server.js#L2075) | `if (url.pathname === '/api/setup/participant-gateway/prepare-external-check' && request.method === 'POST') {` |
| [runtime/http-server.js:2099](../../../src/runtime/http-server.js#L2099) | `if (url.pathname === '/api/setup/participant-gateway/confirm-external-check' && request.method === 'POST') {` |
| [runtime/http-server.js:2129](../../../src/runtime/http-server.js#L2129) | `if (url.pathname === '/api/setup/participant-gateway/tunnel-command' && request.method === 'GET') {` |
| [runtime/http-server.js:2159](../../../src/runtime/http-server.js#L2159) | `if (url.pathname === '/api/setup/participant-gateway/cloudflared-availability' && request.method === 'GET') {` |
| [runtime/http-server.js:2180](../../../src/runtime/http-server.js#L2180) | `if (url.pathname === '/api/setup/participant-gateway/tailscale-availability' && request.method === 'GET') {` |
| [runtime/http-server.js:2201](../../../src/runtime/http-server.js#L2201) | `if (url.pathname === '/api/setup/participant-gateway/local-network-preflight' && request.method === 'GET') {` |
| [runtime/http-server.js:2229](../../../src/runtime/http-server.js#L2229) | `if (url.pathname === '/api/setup/participant-gateway/direct-guidance' && request.method === 'POST') {` |
| [runtime/http-server.js:2259](../../../src/runtime/http-server.js#L2259) | `if (url.pathname === '/api/setup/participant-gateway/tunnel/start' && request.method === 'POST') {` |
| [runtime/http-server.js:2314](../../../src/runtime/http-server.js#L2314) | `if (url.pathname === '/api/setup/participant-gateway/tunnel/stop' && request.method === 'POST') {` |
| [runtime/http-server.js:2339](../../../src/runtime/http-server.js#L2339) | `if (url.pathname === '/api/setup/participant-gateway/configure-route' && request.method === 'POST') {` |
| [runtime/http-server.js:2355](../../../src/runtime/http-server.js#L2355) | `if (parsed.protocol !== 'https:' &#124;&#124; parsed.username &#124;&#124; parsed.password &#124;&#124; parsed.pathname !== '/' &#124;&#124; parsed.search &#124;&#124; parsed.hash &#124;&#124; pa` |
| [runtime/http-server.js:2374](../../../src/runtime/http-server.js#L2374) | `if (url.pathname === '/api/admin/interface-preferences' && ['GET', 'PUT'].includes(request.method)) {` |
| [runtime/http-server.js:2400](../../../src/runtime/http-server.js#L2400) | `if (url.pathname === '/api/admin/submission-quarantine' && ['GET', 'POST'].includes(request.method)) {` |
| [runtime/http-server.js:2433](../../../src/runtime/http-server.js#L2433) | `if (url.pathname === '/api/admin/evidence-retention' && ['GET','POST'].includes(request.method)) {` |
| [runtime/http-server.js:2455](../../../src/runtime/http-server.js#L2455) | `if (url.pathname === '/api/setup/credentials' && request.method === 'GET') {` |
| [runtime/http-server.js:2466](../../../src/runtime/http-server.js#L2466) | `if (url.pathname === '/api/setup/credentials' && request.method === 'POST') {` |
| [runtime/http-server.js:2507](../../../src/runtime/http-server.js#L2507) | `if (url.pathname === '/api/setup/readiness/confirm' && request.method === 'POST') {` |
| [runtime/http-server.js:2537](../../../src/runtime/http-server.js#L2537) | `if (url.pathname === '/api/setup/discord-authorization' && request.method === 'POST') {` |
| [runtime/http-server.js:2574](../../../src/runtime/http-server.js#L2574) | `if (url.pathname === '/api/setup/discord-workspace' && request.method === 'GET') {` |
| [runtime/http-server.js:2593](../../../src/runtime/http-server.js#L2593) | `if (url.pathname === '/api/setup/discord-information-channel' && request.method === 'GET') {` |
| [runtime/http-server.js:2617](../../../src/runtime/http-server.js#L2617) | `if (url.pathname === '/api/setup/discord-workspace' && request.method === 'POST') {` |
| [runtime/http-server.js:2661](../../../src/runtime/http-server.js#L2661) | `const correctionMatch = /^\/api\/reconciled-records\/([A-Za-z0-9_-]{1,100})\/fields\/([A-Za-z][A-Za-z0-9]{0,39})\/corrections$/.exec(url.pathname);` |
| [runtime/http-server.js:2662](../../../src/runtime/http-server.js#L2662) | `const publicationStatusMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-status$/.exec(url.pathname);` |
| [runtime/http-server.js:2663](../../../src/runtime/http-server.js#L2663) | `const publicationPreviewMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-preview$/.exec(url.pathname);` |
| [runtime/http-server.js:2664](../../../src/runtime/http-server.js#L2664) | `const publicationRefreshMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-refresh$/.exec(url.pathname);` |
| [runtime/http-server.js:2665](../../../src/runtime/http-server.js#L2665) | `const publicationTargetMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-targets$/.exec(url.pathname);` |
| [runtime/http-server.js:2666](../../../src/runtime/http-server.js#L2666) | `const publicationTargetActionMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-targets\/([A-Za-z0-9_-]{1,100})$/.exec(url.pathname);` |
| [runtime/http-server.js:2710](../../../src/runtime/http-server.js#L2710) | `const publicationReconciliationMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-reconciliation$/.exec(url.pathname);` |
| [runtime/http-server.js:2898](../../../src/runtime/http-server.js#L2898) | `if (url.pathname === '/api/submissions/search' && request.method === 'GET') {` |
| [runtime/http-server.js:2935](../../../src/runtime/http-server.js#L2935) | `if (url.pathname === '/api/participant-action-receipts' && request.method === 'GET') {` |
| [runtime/http-server.js:2971](../../../src/runtime/http-server.js#L2971) | `if (url.pathname === '/api/participant-operation-health' && request.method === 'GET') {` |
| [runtime/http-server.js:3005](../../../src/runtime/http-server.js#L3005) | `if (url.pathname === '/api/admin/repair' && ['GET','POST'].includes(request.method)) {` |
| [runtime/http-server.js:3034](../../../src/runtime/http-server.js#L3034) | `if (url.pathname === '/api/admin/recent-logs' && request.method === 'GET') {` |
| [runtime/http-server.js:3060](../../../src/runtime/http-server.js#L3060) | `if (url.pathname === '/api/admin/audit-history' && request.method === 'GET') {` |
| [runtime/http-server.js:3101](../../../src/runtime/http-server.js#L3101) | `if (url.pathname === '/api/events' && request.method === 'GET') {` |
| [runtime/http-server.js:3121](../../../src/runtime/http-server.js#L3121) | `if (url.pathname === '/api/events' && request.method === 'POST') {` |
| [runtime/http-server.js:3192](../../../src/runtime/http-server.js#L3192) | `const gameAccountMatch = /^\/api\/participants\/([A-Za-z0-9_-]{1,80})\/game-account\/(verify&#124;revoke)$/.exec(url.pathname);` |
| [runtime/http-server.js:3207](../../../src/runtime/http-server.js#L3207) | `const roundCalculateMatch=/^\/api\/events\/([A-Za-z0-9_-]{1,80})\/rounds\/([1-9][0-9]{0,5})\/calculate$/.exec(url.pathname);` |
| [runtime/http-server.js:3217](../../../src/runtime/http-server.js#L3217) | `const roundPreviewMatch=/^\/api\/events\/([A-Za-z0-9_-]{1,80})\/rounds\/([1-9][0-9]{0,5})\/scoring-preview$/.exec(url.pathname);` |
| [runtime/http-server.js:3230](../../../src/runtime/http-server.js#L3230) | `const roundCoefficientMatch=/^\/api\/events\/([A-Za-z0-9_-]{1,80})\/rounds\/([1-9][0-9]{0,5})\/scoring-coefficients(?:\/(preview&#124;save))?$/.exec(url.pathname);` |
| [runtime/http-server.js:3254](../../../src/runtime/http-server.js#L3254) | `const roundReadinessMatch=/^\/api\/events\/([A-Za-z0-9_-]{1,80})\/rounds\/([1-9][0-9]{0,5})\/scoring-readiness$/.exec(url.pathname);` |
| [runtime/http-server.js:3262](../../../src/runtime/http-server.js#L3262) | `const scoringTimeMatch=/^\/api\/games\/([A-Za-z0-9_-]{1,80})\/scoring-time$/.exec(url.pathname);` |
| [runtime/http-server.js:3263](../../../src/runtime/http-server.js#L3263) | `const scoringTimeAssignmentsMatch=/^\/api\/games\/([A-Za-z0-9_-]{1,80})\/scoring-inputs$/.exec(url.pathname);` |
| [runtime/http-server.js:3283](../../../src/runtime/http-server.js#L3283) | `const eventGamesMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/games$/.exec(url.pathname);` |
| [runtime/http-server.js:3284](../../../src/runtime/http-server.js#L3284) | `const eventPrizePoolSummaryMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/scoring-pools$/.exec(url.pathname);` |
| [runtime/http-server.js:3285](../../../src/runtime/http-server.js#L3285) | `const eventPhasePoolMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/scoring-pools\/phases\/([A-Za-z0-9_-]{1,80})(?:\/(preview&#124;save))?$/.exec(url.pathname);` |
| [runtime/http-server.js:3286](../../../src/runtime/http-server.js#L3286) | `const eventSideAwardsMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/side-awards$/.exec(url.pathname);` |
| [runtime/http-server.js:3287](../../../src/runtime/http-server.js#L3287) | `const eventStatusMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/status$/.exec(url.pathname);` |
| [runtime/http-server.js:3288](../../../src/runtime/http-server.js#L3288) | `const eventAppealsMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/appeals$/.exec(url.pathname);` |
| [runtime/http-server.js:3289](../../../src/runtime/http-server.js#L3289) | `const appealCaseStatusMatch = /^\/api\/appeals\/(apl_[A-Fa-f0-9]{32})\/status$/.exec(url.pathname);` |
| [runtime/http-server.js:3290](../../../src/runtime/http-server.js#L3290) | `const appealImplementationMatch = /^\/api\/appeals\/(apl_[A-Fa-f0-9]{32})\/implementation$/.exec(url.pathname);` |
| [runtime/http-server.js:3291](../../../src/runtime/http-server.js#L3291) | `const sideAwardFulfillmentMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/side-awards\/([A-Za-z0-9_-]{1,100})\/fulfillment$/.exec(url.pathname);` |
| [runtime/http-server.js:3292](../../../src/runtime/http-server.js#L3292) | `const gameEvidencePolicyMatch = /^\/api\/games\/([A-Za-z0-9_-]{1,80})\/evidence-policy$/.exec(url.pathname);` |
| [runtime/http-server.js:3293](../../../src/runtime/http-server.js#L3293) | `const reviseNightMatch = /^\/api\/games\/([A-Za-z0-9_-]{1,80})\/schedule$/.exec(url.pathname);` |
| [runtime/http-server.js:3294](../../../src/runtime/http-server.js#L3294) | `const gameStatusMatch = /^\/api\/games\/([A-Za-z0-9_-]{1,80})\/status$/.exec(url.pathname);` |
| [runtime/http-server.js:3295](../../../src/runtime/http-server.js#L3295) | `const gameAssignmentMatch = /^\/api\/submissions\/([A-Za-z0-9_-]{1,80})\/game-assignment$/.exec(url.pathname);` |
| [runtime/http-server.js:3333](../../../src/runtime/http-server.js#L3333) | `const decisionRoute = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/governance(\/preview)?$/.exec(url.pathname);` |
| [runtime/http-server.js:3345](../../../src/runtime/http-server.js#L3345) | `const fixtureRoute = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/fixtures$/.exec(url.pathname);` |
| [runtime/http-server.js:3357](../../../src/runtime/http-server.js#L3357) | `const completionRoute = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/completion$/.exec(url.pathname);` |
| [runtime/http-server.js:3472](../../../src/runtime/http-server.js#L3472) | `const eventConfigMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/configuration$/.exec(url.pathname);` |
| [runtime/http-server.js:3499](../../../src/runtime/http-server.js#L3499) | `if (url.pathname === '/api/scoring/preview' && request.method === 'POST') {` |
| [runtime/http-server.js:3824](../../../src/runtime/http-server.js#L3824) | `const organizerLogMatch = /^\/api\/submissions\/([A-Za-z0-9_-]{1,80})\/organizer-log-evidence$/.exec(url.pathname);` |
| [runtime/http-server.js:3851](../../../src/runtime/http-server.js#L3851) | `const organizerLogApproval = /^\/api\/submissions\/([A-Za-z0-9_-]{1,80})\/organizer-log-evidence\/approve$/.exec(url.pathname);` |
| [runtime/http-server.js:3874](../../../src/runtime/http-server.js#L3874) | `const logApprovalMatch = /^\/api\/reconciled-records\/([A-Za-z0-9_-]{1,80})\/(approve-log-result&#124;replace-log-assignment)$/.exec(url.pathname);` |
| [runtime/participant-read-only-gateway-server.js:74](../../../src/runtime/participant-read-only-gateway-server.js#L74) | `const replayUpload = request.method === 'POST' && /^\/v1\/events\/[A-Z0-9][A-Z0-9_-]{0,39}\/replay-submissions$/.test(url.pathname);` |
| [runtime/participant-read-only-gateway-server.js:81](../../../src/runtime/participant-read-only-gateway-server.js#L81) | `outcome = await gateway.dispatch({ method: request.method, pathname: url.pathname, headers: request.headers, body,` |

## Boundary references by file

Line numbers are lexical leads for the review. Columns cover route references, network clients and listeners, Discord and relay identity, subprocess and browser bridges, and evidence or file exchange. Computed calls may be in the caller or adapter. This is not a count of endpoints.

| File | HTTP routes | Transport | Discord and relay | Bridge or OS | Evidence and transfer |
|---|---|---|---|---|---|
| [application/corrections.js](../../../src/application/corrections.js) | — | — | 93, 98 | — | — |
| [application/credential-setup.js](../../../src/application/credential-setup.js) | 50 | — | 6, 8, 46, 48, 50, 51 | — | — |
| [application/direct-communication-protocol.js](../../../src/application/direct-communication-protocol.js) | 556, 566, 580 | 609 | — | — | — |
| [application/direct-communication-session.js](../../../src/application/direct-communication-session.js) | — | 342 | — | 284 | — |
| [application/direct-port-forward-guidance.js](../../../src/application/direct-port-forward-guidance.js) | — | 1, 33, 36, 37, 38 | — | — | — |
| [application/discord-install-authorization.js](../../../src/application/discord-install-authorization.js) | — | 17 | — | — | — |
| [application/discord-participant-status.js](../../../src/application/discord-participant-status.js) | — | — | 8, 14, 16, 20, 36, 38, 41, 77, 78, 79, 101, 102, 105, 131, 132, 133, 146, 147, 149, 167, 169, 183, 184, 187, 207, 208, 211, 212, 237, 239 | — | — |
| [application/discord-replay-intake.js](../../../src/application/discord-replay-intake.js) | — | 114, 144 | 84, 95, 101, 123, 168 | — | 30, 33, 38, 77, 132, 133, 140, 159 |
| [application/discord-submissions.js](../../../src/application/discord-submissions.js) | — | 132, 245, 410 | 77, 91, 100, 107, 262, 274, 278, 280, 387, 396, 398 | — | 225, 226, 299, 300, 338, 339 |
| [application/discord-workspace-provisioner.js](../../../src/application/discord-workspace-provisioner.js) | — | 133 | 4, 7, 91, 116, 118, 128, 129, 130, 133, 136, 137, 138, 139, 140, 148, 149, 157, 161, 174, 188, 196, 209, 210, 211, 214, 215, 216, 218, 220, 223 | — | — |
| [application/events.js](../../../src/application/events.js) | — | — | 75, 76, 78, 82, 90, 93, 94, 104, 105, 107, 111, 114, 153, 156, 157, 175 | — | — |
| [application/evidence-retention.js](../../../src/application/evidence-retention.js) | — | — | — | — | 80 |
| [application/log-result-review.js](../../../src/application/log-result-review.js) | — | — | — | — | 48 |
| [application/organizer-log-evidence.js](../../../src/application/organizer-log-evidence.js) | — | — | — | — | 10, 50, 60, 72, 88, 103, 192 |
| [application/organizer-setup-prerequisites.js](../../../src/application/organizer-setup-prerequisites.js) | — | — | 27, 114, 216, 217, 218, 219, 220 | — | 219 |
| [application/participant-gateway-route-readiness.js](../../../src/application/participant-gateway-route-readiness.js) | 3, 12, 143 | 107 | — | — | — |
| [application/participant-log-score-intake.js](../../../src/application/participant-log-score-intake.js) | — | — | 17, 38 | — | — |
| [application/participant-manual-reward-claim-review.js](../../../src/application/participant-manual-reward-claim-review.js) | — | — | — | — | 80, 130, 137 |
| [application/participant-read-only-gateway.js](../../../src/application/participant-read-only-gateway.js) | 184, 209, 234 | — | — | — | 183, 202, 203 |
| [application/participant-reader-update.js](../../../src/application/participant-reader-update.js) | — | — | 4, 17, 19, 20, 26 | — | — |
| [application/participant-replay-delivery.js](../../../src/application/participant-replay-delivery.js) | — | — | 49, 50, 108, 109 | — | 39, 42, 56, 60 |
| [application/participant-screenshot-evidence.js](../../../src/application/participant-screenshot-evidence.js) | — | — | — | — | 36, 79 |
| [application/participant-tournament-chat.js](../../../src/application/participant-tournament-chat.js) | — | — | 174, 177, 193, 224, 227, 266, 268, 289, 344, 386, 397, 444, 457, 465 | — | — |
| [application/participant-tunnel-command-guidance.js](../../../src/application/participant-tunnel-command-guidance.js) | — | 5 | — | — | — |
| [application/participant-tunnel-control.js](../../../src/application/participant-tunnel-control.js) | — | 58 | — | — | — |
| [application/participant-viewer-code-service.js](../../../src/application/participant-viewer-code-service.js) | — | — | 12 | — | — |
| [application/participant-viewer-package-export.js](../../../src/application/participant-viewer-package-export.js) | 108 | — | — | — | — |
| [application/pilot-setup.js](../../../src/application/pilot-setup.js) | — | — | 27, 36, 437, 438 | — | 107, 158, 215, 248 |
| [application/pilot-starter-preparation.js](../../../src/application/pilot-starter-preparation.js) | — | — | 54 | — | — |
| [application/public-tournament-projection.js](../../../src/application/public-tournament-projection.js) | — | — | — | — | 103 |
| [application/python-log-candidate-reconciliation.js](../../../src/application/python-log-candidate-reconciliation.js) | — | — | — | — | 16, 22, 24, 25, 55, 61, 62, 72 |
| [application/reader-discord-history.js](../../../src/application/reader-discord-history.js) | 45 | — | — | — | — |
| [application/reader-runs.js](../../../src/application/reader-runs.js) | 18, 79 | — | — | — | — |
| [application/replay-submissions.js](../../../src/application/replay-submissions.js) | — | — | — | — | 29, 62, 76, 81, 85, 90, 96, 101, 114, 118, 125, 240, 243, 257, 258, 260, 285, 374, 402, 456, 550 |
| [application/submission-evidence.js](../../../src/application/submission-evidence.js) | — | — | — | — | 116, 175, 191, 207 |
| [application/tournament-completion.js](../../../src/application/tournament-completion.js) | — | — | 11, 158 | — | — |
| [application/tournament-governance.js](../../../src/application/tournament-governance.js) | — | — | 56 | — | — |
| [application/tournament-publication-worker.js](../../../src/application/tournament-publication-worker.js) | — | — | 7, 36, 56, 79, 82 | — | — |
| [context/tournament-clock.js](../../../src/context/tournament-clock.js) | — | 14 | — | — | — |
| [discord/discord-guild-directory.js](../../../src/discord/discord-guild-directory.js) | — | 1, 12 | — | 54, 56 | — |
| [discord/discord-rest-client.js](../../../src/discord/discord-rest-client.js) | — | 7, 55, 120 | 382, 384, 385, 388, 389, 390, 600, 620 | — | 539 |
| [discord/participant-viewer-gateway.js](../../../src/discord/participant-viewer-gateway.js) | — | 8, 212, 783 | 10, 245, 247, 250, 308, 310, 312, 344, 346, 359, 367, 379, 451, 459, 469, 472, 473, 474, 479, 480, 495, 496, 502, 509, 510, 542, 545, 575, 578, 600, 604, 608, 611, 624, 630, 638, 642, 644, 652, 656, 659, 668, 675, 686, 687, 699, 703, 704, 707, 715, 716, 720, 721, 726, 736, 747, 789, 849, 908, 916 | 758 | 506, 507, 548 |
| [discord/post-match-publication.js](../../../src/discord/post-match-publication.js) | — | — | 44 | 1, 10 | — |
| [discord/response-json.js](../../../src/discord/response-json.js) | — | — | — | — | 20 |
| [domain/evidence-retention.js](../../../src/domain/evidence-retention.js) | — | — | — | — | 41, 66 |
| [domain/manual-metric-claims.js](../../../src/domain/manual-metric-claims.js) | — | — | — | — | 6 |
| [domain/pilot-setup.js](../../../src/domain/pilot-setup.js) | — | — | 107 | — | 8, 14, 36, 84, 98, 271 |
| [domain/pilot-starter-defaults.js](../../../src/domain/pilot-starter-defaults.js) | — | — | — | — | 95, 97, 100 |
| [domain/questionnaire-derived-artifacts.js](../../../src/domain/questionnaire-derived-artifacts.js) | — | — | — | — | 26, 236, 246, 265 |
| [domain/reader-contract.js](../../../src/domain/reader-contract.js) | 38 | — | — | — | — |
| [domain/replay-contract.js](../../../src/domain/replay-contract.js) | — | — | — | — | 10 |
| [domain/replay-submission-package.js](../../../src/domain/replay-submission-package.js) | — | — | — | — | 10, 11, 13, 14, 15, 30, 63, 66 |
| [domain/reward-breakdown.js](../../../src/domain/reward-breakdown.js) | — | — | — | — | 13 |
| [feed/discord-replay-relay.js](../../../src/feed/discord-replay-relay.js) | 18 | 6, 56, 92, 176 | 7, 15, 17, 18, 20, 22, 30, 34, 37, 38, 56, 58, 59, 90, 92, 99, 104, 137, 151, 175, 176, 178, 182, 190 | — | 44, 69, 77, 85, 89, 101, 106, 119, 125, 140, 172 |
| [feed/json-snapshot-store.js](../../../src/feed/json-snapshot-store.js) | — | — | — | — | 153 |
| [feed/participant-operation-relay.js](../../../src/feed/participant-operation-relay.js) | — | 297, 320, 325, 342, 351, 364, 380, 391, 400, 418 | — | — | 12, 196, 198 |
| [feed/public-feed-client.js](../../../src/feed/public-feed-client.js) | 58, 77, 81, 103, 119 | 26, 38, 48 | — | — | 14 |
| [feed/public-feed-contract.js](../../../src/feed/public-feed-contract.js) | — | — | — | — | 45 |
| [feed/public-feed-server.js](../../../src/feed/public-feed-server.js) | 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 154, 216, 225 | 1, 83, 84, 250, 255 | 58, 188 | — | — |
| [feed/public-view-policy.js](../../../src/feed/public-view-policy.js) | — | — | — | — | 26 |
| [image/opencv-region-proposer.js](../../../src/image/opencv-region-proposer.js) | — | — | — | 1, 13 | — |
| [image/poppler-pdf-rasterizer.js](../../../src/image/poppler-pdf-rasterizer.js) | — | — | — | 1, 36 | — |
| [ocr/adapters/azure-document-intelligence.js](../../../src/ocr/adapters/azure-document-intelligence.js) | 51, 94 | 102, 208, 254 | — | — | — |
| [ocr/adapters/native-tesseract.js](../../../src/ocr/adapters/native-tesseract.js) | — | — | — | 1, 51, 53 | — |
| [ocr/adapters/ocr-space.js](../../../src/ocr/adapters/ocr-space.js) | 110 | 5, 156, 208 | — | — | 133 |
| [ocr/adapters/python-bridge.js](../../../src/ocr/adapters/python-bridge.js) | — | — | — | 1, 13, 15 | — |
| [ocr/provider-artifact-download.js](../../../src/ocr/provider-artifact-download.js) | — | 43, 62 | — | — | 33 |
| [participant-viewer/browser-diagnostics.js](../../../src/participant-viewer/browser-diagnostics.js) | 52, 55 | 91 | — | — | — |
| [participant-viewer/evidence-policy.js](../../../src/participant-viewer/evidence-policy.js) | — | — | — | — | 6, 7 |
| [participant-viewer/evidence-recovery.js](../../../src/participant-viewer/evidence-recovery.js) | — | — | — | — | 71, 72, 82, 84, 89, 90, 194, 227, 231 |
| [participant-viewer/evidence-tab-sync.js](../../../src/participant-viewer/evidence-tab-sync.js) | — | 35 | — | 12, 14, 17 | — |
| [participant-viewer/log-score-extract.js](../../../src/participant-viewer/log-score-extract.js) | — | — | — | — | 9, 26, 43, 52 |
| [participant-viewer/protocol-v1-reader-client.js](../../../src/participant-viewer/protocol-v1-reader-client.js) | 85 | 248, 402 | — | 344, 567 | — |
| [participant-viewer/resources/There_Is_No_Team_It_Is_A_YOLO_Slideshow_7s_Rules_and_Tactics_Controls_Fixed.html](../../../src/participant-viewer/resources/There_Is_No_Team_It_Is_A_YOLO_Slideshow_7s_Rules_and_Tactics_Controls_Fixed.html) | — | 49, 65, 74, 76, 84, 86, 94, 96, 104, 106, 114, 116, 124, 126, 134, 136, 144, 146, 154, 156, 164, 166, 175, 187, 188, 189, 190, 191, 192, 193, 194, 195, 196, 197 | — | — | — |
| [participant-viewer/resources/Three-Class-Playbook.html](../../../src/participant-viewer/resources/Three-Class-Playbook.html) | — | 83 | — | — | — |
| [participant-viewer/server.js](../../../src/participant-viewer/server.js) | 103, 104, 233, 256, 291, 437, 467, 489, 490, 494, 497, 519, 528, 531, 533, 536, 544, 585, 586, 587, 679, 686, 689, 694, 697, 721, 726, 735, 758, 774, 787, 798, 812, 813, 817, 865, 884, 898, 936, 941, 949, 955, 971, 977, 989, 995, 1006, 1007, 1039, 1102, 1132 | 2, 32, 199, 233, 238, 256, 437, 467, 479, 482, 1139, 1140 | 457, 476 | 646 | 95, 239 |
| [participant-viewer/session-recovery.js](../../../src/participant-viewer/session-recovery.js) | — | 27, 55, 60, 69 | — | 18 | — |
| [participant-viewer/stable-origin-port.js](../../../src/participant-viewer/stable-origin-port.js) | — | 2, 45, 54 | — | — | — |
| [participant-viewer/viewer.html](../../../src/participant-viewer/viewer.html) | — | — | — | — | 254, 268 |
| [participant-viewer/viewer.js](../../../src/participant-viewer/viewer.js) | 112, 198, 202, 218, 223, 226, 307, 322, 340, 357, 393, 427, 433, 446, 461, 473, 509, 532, 545, 810, 950, 952, 961, 1245, 1290, 1315, 1346, 1378, 1405, 1524, 1550, 1628, 1664, 1709, 1740, 1897, 1999, 2133, 2265, 2297, 2340, 2382, 2400, 2425, 2498 | 939, 1897, 1999, 2133, 2265 | — | 238, 739, 1750, 2178, 2179 | 113, 204, 213, 598, 599, 600, 601, 754, 767, 772, 847, 853, 1781, 1808, 1809, 2015, 2188, 2225, 2227 |
| [persistence/accepted-fixture-result-reader.js](../../../src/persistence/accepted-fixture-result-reader.js) | — | — | — | — | 26 |
| [persistence/accepted-python-log-provenance.js](../../../src/persistence/accepted-python-log-provenance.js) | — | — | — | — | 23, 28, 44, 47, 75 |
| [persistence/admin-audit-repository.js](../../../src/persistence/admin-audit-repository.js) | — | — | 4 | — | — |
| [persistence/application-preferences.js](../../../src/persistence/application-preferences.js) | — | — | — | — | 5 |
| [persistence/corrections-repository.js](../../../src/persistence/corrections-repository.js) | — | — | 35, 85 | — | 62, 161, 175, 178 |
| [persistence/database.js](../../../src/persistence/database.js) | — | — | 28, 29, 221, 228, 243, 244 | — | — |
| [persistence/discord-gateway-outages-repository.js](../../../src/persistence/discord-gateway-outages-repository.js) | — | — | 20, 24, 25, 26, 27 | — | — |
| [persistence/discord-gateway-sessions-repository.js](../../../src/persistence/discord-gateway-sessions-repository.js) | — | — | 14, 16, 17, 20 | — | — |
| [persistence/discord-workspaces-repository.js](../../../src/persistence/discord-workspaces-repository.js) | — | — | 24, 41, 44, 67 | — | — |
| [persistence/event-games-repository.js](../../../src/persistence/event-games-repository.js) | — | — | — | — | 84, 134, 135, 144, 148, 154, 198, 336, 348, 365, 370 |
| [persistence/events-repository.js](../../../src/persistence/events-repository.js) | — | — | 52, 53, 56, 61, 74, 80, 131, 132, 137, 139, 153, 155, 169, 189, 190, 195, 196, 241, 244, 485, 488 | — | — |
| [persistence/evidence-retention-repository.js](../../../src/persistence/evidence-retention-repository.js) | — | — | — | — | 79, 80, 83 |
| [persistence/fixture-log-metric-preview.js](../../../src/persistence/fixture-log-metric-preview.js) | — | — | — | — | 40 |
| [persistence/fixture-log-policy-authority.js](../../../src/persistence/fixture-log-policy-authority.js) | — | — | — | — | 6, 28, 56, 59 |
| [persistence/frozen-admission-policy.js](../../../src/persistence/frozen-admission-policy.js) | — | — | — | — | 4, 68 |
| [persistence/image-artifacts-repository.js](../../../src/persistence/image-artifacts-repository.js) | — | — | — | — | 280, 322 |
| [persistence/migrations/0002_events_and_participants.sql](../../../src/persistence/migrations/0002_events_and_participants.sql) | — | — | 3 | — | — |
| [persistence/migrations/0007_discord_interactions.sql](../../../src/persistence/migrations/0007_discord_interactions.sql) | — | — | 9 | — | — |
| [persistence/migrations/0010_indexes.sql](../../../src/persistence/migrations/0010_indexes.sql) | — | — | 1, 19 | — | — |
| [persistence/migrations/0014_provider_request_lineage.sql](../../../src/persistence/migrations/0014_provider_request_lineage.sql) | — | 4 | — | — | — |
| [persistence/migrations/0019_discord_workspaces.sql](../../../src/persistence/migrations/0019_discord_workspaces.sql) | — | — | 4 | — | — |
| [persistence/migrations/0020_participant_action_receipts.sql](../../../src/persistence/migrations/0020_participant_action_receipts.sql) | — | — | 10, 13, 14 | — | — |
| [persistence/migrations/0023_participant_support_operation_receipts.sql](../../../src/persistence/migrations/0023_participant_support_operation_receipts.sql) | — | — | 10, 13, 14, 19, 20 | — | — |
| [persistence/migrations/0024_participant_correction_operations.sql](../../../src/persistence/migrations/0024_participant_correction_operations.sql) | — | — | 10, 14, 15, 16, 22, 23 | — | — |
| [persistence/migrations/0040_participant_manual_reward_claims.sql](../../../src/persistence/migrations/0040_participant_manual_reward_claims.sql) | — | — | 10, 14, 15, 16, 17, 23, 24 | — | — |
| [persistence/migrations/0042_occurrence_evidence_policy.sql](../../../src/persistence/migrations/0042_occurrence_evidence_policy.sql) | — | — | — | — | 15, 16, 21 |
| [persistence/migrations/0046_python_log_field_candidates.sql](../../../src/persistence/migrations/0046_python_log_field_candidates.sql) | — | — | — | — | 1, 32, 33, 35, 36, 38, 41, 42, 44 |
| [persistence/migrations/0049_reconciled_python_log_candidate_lineage.sql](../../../src/persistence/migrations/0049_reconciled_python_log_candidate_lineage.sql) | — | — | — | — | 2, 5, 10, 11, 12, 14, 15, 16, 22, 28, 31 |
| [persistence/migrations/0053_core_metric_manual_fallbacks.sql](../../../src/persistence/migrations/0053_core_metric_manual_fallbacks.sql) | — | — | — | — | 2 |
| [persistence/migrations/0054_python_log_candidate_configuration_provenance.sql](../../../src/persistence/migrations/0054_python_log_candidate_configuration_provenance.sql) | — | — | — | — | 1, 3, 5, 7, 9, 11, 14, 15 |
| [persistence/migrations/0060_discord_appeal_closeout.sql](../../../src/persistence/migrations/0060_discord_appeal_closeout.sql) | — | — | 7 | — | — |
| [persistence/migrations/0067_discord_gateway_sessions.sql](../../../src/persistence/migrations/0067_discord_gateway_sessions.sql) | — | — | 1 | — | — |
| [persistence/migrations/0071_discord_gateway_outages.sql](../../../src/persistence/migrations/0071_discord_gateway_outages.sql) | — | — | 1, 8, 9, 10, 11 | — | — |
| [persistence/migrations/0092_application_evidence_defaults.sql](../../../src/persistence/migrations/0092_application_evidence_defaults.sql) | — | — | — | — | 1 |
| [persistence/participant-action-receipts-repository.js](../../../src/persistence/participant-action-receipts-repository.js) | — | — | 23, 37, 72, 77, 78, 79, 81, 90, 97 | — | — |
| [persistence/participant-appeal-cases-repository.js](../../../src/persistence/participant-appeal-cases-repository.js) | — | — | 29, 144, 145, 149, 152 | — | — |
| [persistence/participant-manual-metric-claims-repository.js](../../../src/persistence/participant-manual-metric-claims-repository.js) | — | — | 25, 38, 164, 165 | — | 126, 135 |
| [persistence/participant-manual-reward-claims-repository.js](../../../src/persistence/participant-manual-reward-claims-repository.js) | — | — | 118, 122, 123, 144 | — | — |
| [persistence/physical-evidence-integrity.js](../../../src/persistence/physical-evidence-integrity.js) | — | — | — | — | 53, 86, 90 |
| [persistence/python-log-candidates-repository.js](../../../src/persistence/python-log-candidates-repository.js) | — | — | — | — | 31, 35, 38, 40, 64, 66, 67, 68, 77, 82, 84, 89, 95, 100, 104, 118, 135, 136 |
| [persistence/reconciliations-repository.js](../../../src/persistence/reconciliations-repository.js) | — | — | 154, 155 | — | 46, 55, 86, 125, 140, 142, 158, 161, 164, 165, 167, 169, 174, 192, 193, 205 |
| [persistence/replay-artifacts-repository.js](../../../src/persistence/replay-artifacts-repository.js) | — | — | — | — | 13, 180 |
| [persistence/scoring-roster.js](../../../src/persistence/scoring-roster.js) | — | — | 10 | — | — |
| [persistence/submission-evidence-repository.js](../../../src/persistence/submission-evidence-repository.js) | — | — | — | — | 18 |
| [persistence/submissions-repository.js](../../../src/persistence/submissions-repository.js) | — | — | 108, 194, 316, 317, 318 | — | — |
| [persistence/windows-data-permissions.js](../../../src/persistence/windows-data-permissions.js) | — | — | — | 1 | — |
| [replay/parser.js](../../../src/replay/parser.js) | — | — | — | 1, 105, 205 | — |
| [replay/post-match-watcher.js](../../../src/replay/post-match-watcher.js) | — | — | — | — | 186, 251, 305, 392, 488 |
| [replay/python-log-candidate-parser.js](../../../src/replay/python-log-candidate-parser.js) | — | — | — | 1, 218 | 98, 99, 101, 105, 110, 116, 121, 128, 140, 167, 171, 173, 176, 177, 185, 214, 226, 233, 239, 243, 261 |
| [replay/python/battle_log_candidates.py](../../../src/replay/python/battle_log_candidates.py) | — | — | — | — | 1, 160, 179, 183, 193, 194, 196, 198, 200, 205, 212, 230, 270 |
| [replay/python/battle_log_candidates_bridge.py](../../../src/replay/python/battle_log_candidates_bridge.py) | — | — | — | — | 1, 13, 19, 45, 57, 58, 59, 60, 61, 62, 63, 64 |
| [replay/python/replay_parser_bridge.py](../../../src/replay/python/replay_parser_bridge.py) | — | 31 | — | — | 166, 243 |
| [replay/python/wows_ingestion.py](../../../src/replay/python/wows_ingestion.py) | — | — | — | 85, 88, 89, 90, 123, 202 | 104 |
| [replay/replay-artifact-storage.js](../../../src/replay/replay-artifact-storage.js) | — | — | — | — | 44, 81 |
| [replay/toolkit-results.js](../../../src/replay/toolkit-results.js) | — | — | — | 1, 13 | — |
| [runtime/active-session-sleep-guard.js](../../../src/runtime/active-session-sleep-guard.js) | — | — | — | 1, 40 | — |
| [runtime/cloudflare-ddns-adapter.js](../../../src/runtime/cloudflare-ddns-adapter.js) | — | 1, 5, 91 | — | — | — |
| [runtime/cloudflare-tunnel-lifecycle.js](../../../src/runtime/cloudflare-tunnel-lifecycle.js) | 18 | 1, 22 | — | — | — |
| [runtime/cloudflared-availability-checker.js](../../../src/runtime/cloudflared-availability-checker.js) | — | — | — | 1, 19 | — |
| [runtime/direct-communication-server.js](../../../src/runtime/direct-communication-server.js) | 7, 20, 111, 122, 123 | 1, 100, 109, 212, 243 | — | — | — |
| [runtime/discord-bot-token-validator.js](../../../src/runtime/discord-bot-token-validator.js) | — | 1, 46 | — | — | — |
| [runtime/external-vantage-http-adapter.js](../../../src/runtime/external-vantage-http-adapter.js) | — | 1, 54 | — | — | — |
| [runtime/http-server.js](../../../src/runtime/http-server.js) | 502, 1209, 1212, 1223, 1241, 1261, 1263, 1265, 1267, 1268, 1269, 1319, 1320, 1429, 1451, 1468, 1469, 1480, 1482, 1484, 1495, 1538, 1572, 1607, 1680, 1748, 1793, 1794, 1795, 1796, 1797, 1798, 1799, 1800, 1801, 1802, 1803, 1804, 1805, 1806, 1807, 1808, 1809, 1810, 1849, 1863, 1874, 1878, 1879, 1880, 1911, 1925, 1953, 1970, 1998, 2037, 2051, 2075, 2099, 2129, 2159, 2180, 2201, 2229, 2259, 2314, 2339, 2355, 2374, 2400, 2433, 2455, 2466, 2507, 2537, 2574, 2593, 2617, 2661, 2662, 2663, 2664, 2665, 2666, 2710, 2898, 2935, 2971, 3005, 3034, 3060, 3101, 3121, 3192, 3207, 3217, 3230, 3254, 3262, 3263, 3283, 3284, 3285, 3286, 3287, 3288, 3289, 3290, 3291, 3292, 3293, 3294, 3295, 3333, 3345, 3357, 3472, 3499, 3824, 3851, 3874 | 17, 1172, 1189, 2284, 3946, 3974 | 47, 561, 562, 717, 718, 722, 747, 848, 870, 1090, 1157, 1497, 1524, 1525, 2655, 2684, 3029, 3691, 3692 | — | 336, 337, 3607, 3752 |
| [runtime/https-edge-policy.js](../../../src/runtime/https-edge-policy.js) | — | 1, 4 | — | — | — |
| [runtime/instance-lock.js](../../../src/runtime/instance-lock.js) | — | — | — | 4, 35 | — |
| [runtime/launcher.js](../../../src/runtime/launcher.js) | 104 | — | — | 1, 10, 45, 166 | — |
| [runtime/owner-interface-activation.js](../../../src/runtime/owner-interface-activation.js) | — | 2, 38, 85 | — | 112 | — |
| [runtime/owner-watchdog.js](../../../src/runtime/owner-watchdog.js) | — | — | — | 1, 12, 24 | — |
| [runtime/participant-read-only-gateway-server.js](../../../src/runtime/participant-read-only-gateway-server.js) | 74, 81 | 1, 65, 71, 109, 128 | 81 | — | 82 |
| [runtime/participant-viewer-package-builder.js](../../../src/runtime/participant-viewer-package-builder.js) | — | — | — | 1, 49 | — |
| [runtime/provider-process-supervisor.js](../../../src/runtime/provider-process-supervisor.js) | — | — | — | 1, 86, 147 | — |
| [runtime/publication-credential-runtime.js](../../../src/runtime/publication-credential-runtime.js) | — | 33 | 15, 22, 99, 109, 110, 111, 123, 124, 137, 144, 147, 171, 185, 203, 204, 210, 230, 234, 245, 248, 252, 267, 274, 281, 334, 335, 339, 340, 349, 350, 351, 355, 356, 365, 367, 388, 395, 399, 400, 403, 405, 408, 418, 433, 434, 440, 449, 451, 452, 453, 470, 474 | — | 51 |
| [runtime/start.js](../../../src/runtime/start.js) | 74 | 74 | — | 42, 50, 67, 94, 95 | — |
| [runtime/support-bundle.js](../../../src/runtime/support-bundle.js) | — | — | 62, 87 | — | — |
| [runtime/tailscale-availability-checker.js](../../../src/runtime/tailscale-availability-checker.js) | — | — | — | 1, 23 | — |
| [runtime/tailscale-funnel-command-runner.js](../../../src/runtime/tailscale-funnel-command-runner.js) | — | — | — | 1, 11 | — |
| [runtime/update-check.js](../../../src/runtime/update-check.js) | — | 1, 2, 69 | — | — | — |
| [runtime/websocket-transport.js](../../../src/runtime/websocket-transport.js) | — | — | — | 73, 100 | — |
| [runtime/windows-account-context.js](../../../src/runtime/windows-account-context.js) | — | — | — | 2, 36 | — |
| [runtime/windows-credential-helper.ps1](../../../src/runtime/windows-credential-helper.ps1) | — | — | 78 | — | — |
| [runtime/windows-credential-store.js](../../../src/runtime/windows-credential-store.js) | — | — | 16 | 1, 45 | — |
| [runtime/windows-startup-preference.js](../../../src/runtime/windows-startup-preference.js) | — | — | — | 1, 26, 31 | — |
| [scoring/metric-catalog.js](../../../src/scoring/metric-catalog.js) | — | — | — | — | 88, 91, 101, 114 |
| [scoring/round-input-mapping.js](../../../src/scoring/round-input-mapping.js) | — | — | — | — | 60 |
| [ui/admin-appeal-cases-view.js](../../../src/ui/admin-appeal-cases-view.js) | 35, 65, 75 | 35, 65, 75 | — | — | — |
| [ui/admin-audit-history-view.js](../../../src/ui/admin-audit-history-view.js) | — | — | 3 | — | — |
| [ui/admin-game-view.js](../../../src/ui/admin-game-view.js) | — | — | — | — | 32 |
| [ui/admin-health-view.js](../../../src/ui/admin-health-view.js) | — | — | 73, 119, 120, 123, 124, 125, 126, 127 | — | — |
| [ui/admin-manual-claim-review-view.js](../../../src/ui/admin-manual-claim-review-view.js) | 116 | 116 | — | — | 49, 51, 53, 55, 57, 80, 107, 126 |
| [ui/admin-ocr-evidence-view.js](../../../src/ui/admin-ocr-evidence-view.js) | — | — | — | — | 145 |
| [ui/admin-publication-refresh-view.js](../../../src/ui/admin-publication-refresh-view.js) | — | — | 102, 139 | — | — |
| [ui/admin-python-log-candidate-reconciliation-view.js](../../../src/ui/admin-python-log-candidate-reconciliation-view.js) | 62, 67 | 62, 67 | — | — | 9, 13, 29, 40, 43, 47 |
| [ui/admin-state-preservation.js](../../../src/ui/admin-state-preservation.js) | 102, 124 | 102, 124 | — | — | — |
| [ui/admin-submission-quarantine.js](../../../src/ui/admin-submission-quarantine.js) | 1 | 47, 61 | — | — | — |
| [ui/app.js](../../../src/ui/app.js) | 174, 182, 232, 258, 283, 301, 321, 376, 405, 441, 493, 534, 620, 647, 1018, 1026, 1050, 1082, 1141, 1161, 1169, 1309, 1331, 1355, 1399, 1432, 1445, 1471, 1481, 1566, 1643, 1751, 1779, 1858, 1870, 1892, 1934, 1972, 1993, 2011, 2061, 2084, 2109, 2134, 2206, 2231, 2252, 2267, 2276, 2304, 2308, 2356, 2443, 2497, 2517, 2591, 2617, 2672, 2743, 2794, 2797, 2799, 2802, 2805, 2858, 2883, 2910, 3044, 3064, 3081, 3107, 3199, 3311, 3381, 3408, 3461, 3512, 3545, 3589, 3613, 3631, 3649, 3704, 3772, 3774, 3870, 3885, 3907, 3985, 4064, 4097, 4120, 4145, 4181, 4202, 4225, 4241, 4292, 4293, 4294, 4295, 4296, 4297, 4300, 4301, 4319, 4331, 4349, 4360, 4371, 4374, 4385, 4409, 4430, 4450, 4479 | 173, 194, 232, 258, 283, 301, 321, 376, 405, 441, 493, 534, 620, 647, 1018, 1026, 1050, 1082, 1141, 1161, 1169, 1309, 1331, 1359, 1375, 1399, 1432, 1446, 1471, 1481, 1566, 1643, 1751, 1779, 1858, 1870, 1892, 1934, 1972, 1993, 2011, 2061, 2084, 2109, 2134, 2206, 2231, 2252, 2267, 2276, 2304, 2308, 2355, 2443, 2497, 2517, 2591, 2617, 2672, 2743, 2794, 2799, 2802, 2805, 2858, 2883, 2910, 3044, 3064, 3081, 3124, 3143, 3199, 3311, 3339, 3351, 3381, 3408, 3461, 3512, 3545, 3589, 3613, 3631, 3649, 3704, 3774, 3805, 3826, 3870, 3885, 3907, 3985, 4064, 4097, 4120, 4145, 4181, 4202, 4225, 4241, 4292, 4293, 4294, 4295, 4296, 4297, 4300, 4302, 4303, 4319, 4331, 4349, 4360, 4371, 4374, 4385, 4409, 4430, 4450, 4479 | 1497, 1502, 1503, 1504, 1506, 1507, 1508, 1509, 2373, 2375, 2376, 2392, 2524, 3451 | 467, 756, 761, 991, 1805, 1954, 1955, 2150, 2151, 3484, 3931, 4021, 4022 | 266, 389, 412, 452, 629, 655, 681, 723, 724, 766, 3008, 3355, 3449, 3593, 3702, 3750, 3792, 3794, 4032, 4102, 4174, 4203, 4217, 4241, 4295, 4300, 4318, 4325, 4342, 4371, 4374 |
| [ui/event-side-awards-controller.js](../../../src/ui/event-side-awards-controller.js) | 37, 78, 86 | 37, 97 | — | — | 32 |
| [ui/fetch-with-timeout.js](../../../src/ui/fetch-with-timeout.js) | — | 1, 4, 14 | — | — | — |
| [ui/four-night-organizer.js](../../../src/ui/four-night-organizer.js) | 80, 103, 277, 289, 295, 299, 301, 320, 326, 423, 428, 593 | — | — | — | 12, 343, 552, 558 |
| [ui/index.html](../../../src/ui/index.html) | — | 89, 127, 247 | 161, 162, 609 | — | 151, 177, 188, 194 |
| [ui/organizer-setup-view.js](../../../src/ui/organizer-setup-view.js) | — | — | — | — | 220, 275, 277, 284 |
| [ui/pilot-setup.js](../../../src/ui/pilot-setup.js) | 135, 408, 443, 501, 592, 652, 658, 668, 690, 750, 752, 757, 759, 799, 800, 815, 816, 819, 824 | — | 415 | — | 194, 201, 206, 707, 796 |
| [ui/post-match-results.js](../../../src/ui/post-match-results.js) | 21, 52, 97 | 21, 97 | — | — | 83, 99 |
| [ui/replay-folder-picker.js](../../../src/ui/replay-folder-picker.js) | — | — | — | — | 7 |
| [ui/single-night-organizer.js](../../../src/ui/single-night-organizer.js) | 79, 102, 341, 346, 480 | — | — | — | 11, 274, 436, 446 |
| [ui/submission-evidence-view.js](../../../src/ui/submission-evidence-view.js) | — | — | — | — | 80, 93, 94, 96 |
| [ui/submission-upload.js](../../../src/ui/submission-upload.js) | 49 | 8 | — | 65 | 9, 46 |
