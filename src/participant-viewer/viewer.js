import { allowsPairedReplayUpload, buildEvidencePolicyInstructions, evidenceChecklistEntries, evidenceItemsForOccurrence, hasScreenshotEvidenceChoice } from './evidence-policy.js';
import { clearAllParticipantDrafts, loadParticipantDraft, saveParticipantDraft, monitorReaderConnection } from './session-recovery.js';
import { scoreDeliveryFailure, buildReplayUpload, clearPendingEvidence, decodeReplayUploadPackage, loadPendingEvidence, loadPendingEvidenceQueue, markPendingEvidenceQueued, savePendingEvidence } from './evidence-recovery.js';
import { waitForBattleMeasurement, monitoringAdvice, measurementLabels, extractBattleMeasurements, extractScoreFromLog } from './log-score-extract.js';
import { installParticipantBrowserDiagnostics } from './browser-diagnostics.js';
import { createEvidenceTabSync } from './evidence-tab-sync.js';
import { standingColumns, visiblePublicStandingFields, formatScore, submissionScore } from './public-standings.js';

const statusNode = document.querySelector('#status');
const connectionIndicator = document.querySelector('#connection-indicator');
const access = document.querySelector('#access');
const dashboard = document.querySelector('#dashboard');
const readOnlyGatewayNotice = document.querySelector('#read-only-gateway-notice');
const form = document.querySelector('#access-form');
const refreshButton = document.querySelector('#refresh');
const connectFeedButton = document.querySelector('#connect-feed');
const protocolV1Reader = document.querySelector('#protocol-v1-reader');
const protocolV1PairForm = document.querySelector('#protocol-v1-pair-form');
const protocolV1PairingData = document.querySelector('#protocol-v1-pairing-data');
const protocolV1PairButton = document.querySelector('#protocol-v1-pair');
const protocolV1DisconnectButton = document.querySelector('#protocol-v1-disconnect');
const protocolV1PairStatus = document.querySelector('#protocol-v1-pair-status');
const replayRecoveryStatus = document.querySelector('#replay-recovery-status');
const signoutButton = document.querySelector('#signout');
const chooseReplayButton = document.querySelector('#choose-replay');
const replayFileInput = document.querySelector('#replay-file');
const saveEvidenceForRecovery = document.querySelector('#save-evidence-for-recovery');
const retrySavedEvidenceButton = document.querySelector('#retry-saved-evidence');
const clearSavedEvidenceButton = document.querySelector('#clear-saved-evidence');
const replayStatus = document.querySelector('#replay-upload-status');
const replayReceiptCard = document.querySelector('#replay-receipt-card');
const replayReceiptTrace = document.querySelector('#replay-receipt-trace');
const replayReceiptTime = document.querySelector('#replay-receipt-time');
const replayReceiptRound = document.querySelector('#replay-receipt-round');
const replayReceiptHashes = document.querySelector('#replay-receipt-hashes');
const copyReplayInstructionsButton = document.querySelector('#copy-replay-instructions');
const copyReplayReceiptButton = document.querySelector('#copy-replay-receipt');
const replayInstructions = document.querySelector('#replay-instructions');
const rulesSlideshowToggle = document.querySelector('#rules-slideshow-toggle');
const rulesSlideshowFrame = document.querySelector('#rules-slideshow-frame');
function setSlideshowExpanded(expanded) {
  if (!rulesSlideshowToggle) return;
  rulesSlideshowToggle.setAttribute('aria-expanded', String(expanded));
  rulesSlideshowFrame?.classList.toggle('rules-slideshow-frame--expanded', expanded);
  rulesSlideshowToggle.textContent = expanded ? 'Show compact view' : 'Show larger';
}
const slideshowSetting = 'dwbot-reader-expanded-slideshow';
try { setSlideshowExpanded(localStorage.getItem(slideshowSetting) === 'true'); } catch { /* Browser storage disabled. */ }
window.addEventListener('storage', event => {
  if (event.key === slideshowSetting || event.key === null) setSlideshowExpanded(event.newValue === 'true');
});
rulesSlideshowToggle?.addEventListener('click', () => {
  const expanded = rulesSlideshowToggle.getAttribute('aria-expanded') !== 'true';
  setSlideshowExpanded(expanded);
  try { localStorage.setItem(slideshowSetting, String(expanded)); } catch { /* Keep the current page setting. */ }
});
const participantChatForm = document.querySelector('#participant-chat-form');
const participantChatMessage = document.querySelector('#participant-chat-message');
const participantChatSend = document.querySelector('#participant-chat-send');
const participantChatCancel = document.querySelector('#participant-chat-cancel');
const participantChatStatus = document.querySelector('#participant-chat-status');
const participantSupportForm = document.querySelector('#participant-support-form');
const participantSupportCategory = document.querySelector('#participant-support-category');
const participantSupportReference = document.querySelector('#participant-support-reference');
const participantSupportMessage = document.querySelector('#participant-support-message');
const participantSupportSend = document.querySelector('#participant-support-send');
const participantSupportCancel = document.querySelector('#participant-support-cancel');
const participantSupportStatus = document.querySelector('#participant-support-status');
const participantCorrectionForm = document.querySelector('#participant-correction-form');
const participantCorrectionSubmission = document.querySelector('#participant-correction-submission');
const participantCorrectionField = document.querySelector('#participant-correction-field');
const participantCorrectionValue = document.querySelector('#participant-correction-value');
const participantCorrectionReason = document.querySelector('#participant-correction-reason');
const participantCorrectionSend = document.querySelector('#participant-correction-send');
const participantCorrectionCancel = document.querySelector('#participant-correction-cancel');
const participantCorrectionStatus = document.querySelector('#participant-correction-status');
const participantRewardForm = document.querySelector('#participant-reward-form');
const participantRewardSubmission = document.querySelector('#participant-reward-submission');
const participantRewardCheck = document.querySelector('#participant-reward-check');
const participantRewardRequirements = document.querySelector('#participant-reward-requirements');
const participantRewardAcknowledge = document.querySelector('#participant-reward-acknowledge');
const participantManualMetricFields = document.querySelector('#participant-manual-metric-fields');
const participantRewardInputs = Object.freeze({
  credits: document.querySelector('#participant-reward-credits'),
  ship_xp: document.querySelector('#participant-reward-ship-xp'),
  freeXp: document.querySelector('#participant-reward-free-xp'),
  base_xp: document.querySelector('#participant-reward-base-xp'),
});
const participantRewardReason = document.querySelector('#participant-reward-reason');
const participantRewardSend = document.querySelector('#participant-reward-send');
const participantRewardCancel = document.querySelector('#participant-reward-cancel');
const participantRewardStatus = document.querySelector('#participant-reward-status');
const participantResultForm = document.querySelector('#participant-result-form');
const participantResultSubmission = document.querySelector('#participant-result-submission');
const participantResultCheck = document.querySelector('#participant-result-check');
const participantResultStatus = document.querySelector('#participant-result-status');
const participantResultDetails = document.querySelector('#participant-result-details');
const participantResultSummary = document.querySelector('#participant-result-summary');
const participantActiveScoring = document.querySelector('#participant-active-scoring');
const participantResultScore = document.querySelector('#participant-result-score');
const participantResultFields = document.querySelector('#participant-result-fields');
const launchParameters = new URLSearchParams(location.hash.slice(1));
const launchToken = launchParameters.get('launch') || '';
if (launchParameters.get('temporary-address') === '1') {
  document.querySelector('#temporary-address-notice').hidden = false;
}
const participantDiagnostics = installParticipantBrowserDiagnostics({ launchToken });
document.querySelector('#reader-download-diagnostics').addEventListener('click', async () => {
  const feedback = document.querySelector('#reader-diagnostics-status');
  try {
    await participantDiagnostics.flush();
    const report = await api('/api/diagnostics/export');
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'dwbot-reader-diagnostics.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    feedback.textContent = 'Exported ' + report.participantViewerEvents.length + ' redacted events.';
  } catch { feedback.textContent = 'Diagnostics are unavailable. Reopen the local Reader and try again.'; }
});
const eventCodeInput = document.querySelector('#event-code');
const evidenceChecklistItems = document.querySelector('#evidence-checklist-items');
const evidenceChecklistScope = document.querySelector('#evidence-checklist-scope');
const evidenceChecklistLimit = document.querySelector('#evidence-checklist-limit');
const replayRecordIds = new Map();
const screenshotEvidenceCard = document.querySelector('#screenshot-evidence-card');
const screenshotEvidenceForm = document.querySelector('#screenshot-evidence-form');
const screenshotEvidenceKind = document.querySelector('#screenshot-evidence-kind');
const evidenceOccurrence = document.querySelector('#evidence-occurrence');
const screenshotEvidenceFile = document.querySelector('#screenshot-evidence-file');
const screenshotEvidenceAck = document.querySelector('#screenshot-evidence-private-ack');
const screenshotEvidenceSend = document.querySelector('#screenshot-evidence-send');
const screenshotEvidenceStatus = document.querySelector('#screenshot-evidence-status');
const signedUpdateImport = document.querySelector('#signed-update-import');
const signedUpdateFile = document.querySelector('#signed-update-file');
const signedUpdateText = document.querySelector('#signed-update-text');
const signedUpdateImportStatus = document.querySelector('#signed-update-import-status');
const eventProfileSelect = document.querySelector('#event-profile-select');
const eventProfileFile = document.querySelector('#event-profile-file');
function hasPendingReaderImport() {
  return Boolean(eventProfileFile.files.length || signedUpdateFile.files.length || signedUpdateText.value.trim());
}
function warnBeforeLeavingWithPendingImport(event) {
  if (!hasPendingReaderImport()) return;
  event.preventDefault();
  event.returnValue = '';
}
function updateReaderImportWarning() {
  if (hasPendingReaderImport()) window.addEventListener('beforeunload', warnBeforeLeavingWithPendingImport);
  else window.removeEventListener('beforeunload', warnBeforeLeavingWithPendingImport);
}
for (const input of [eventProfileFile, signedUpdateFile, signedUpdateText]) input.addEventListener('input', updateReaderImportWarning);
const eventProfileTrust = document.querySelector('#event-profile-trust');
const eventProfileStatus = document.querySelector('#event-profile-status');
const selectEventProfileButton = document.querySelector('#select-event-profile');
const removeEventProfileButton = document.querySelector('#remove-event-profile');
const readerSaveButton = document.querySelector('#reader-save-settings');
const readerRestoreButton = document.querySelector('#reader-restore-last-good');
const readerRecoveryStatus = document.querySelector('#reader-recovery-status');
const recoveryReport = document.querySelector('#portable-recovery-report');
const recoveryInput = document.querySelector('#reader-backup-file');
function describeRecovery(report) {
  const details = report.events.map(event => {
    const missing = [!event.scheduledRounds && 'schedule', !event.standings && 'standings', !event.results && 'published results',
      !event.receipts && 'submission receipts'].filter(Boolean);
    const gaps = event.missingSequences.slice(0, 8).map(([first,last]) => first === last ? String(first) : first + '–' + last);
    return event.eventCode + ' — ' + event.updates + ' signed updates, ' + event.receipts + ' saved receipts. ' +
      (missing.length ? 'Unavailable in saved records: ' + missing.join(', ') + '. ' : '') +
      (gaps.length ? 'Missing update sequences: ' + gaps.join(', ') + (event.missingSequences.length > gaps.length ? ' and more' : '') + '. ' : '') +
      (event.discord ? (event.discord.complete ? 'Reached the beginning of available Discord history.' : 'Older Discord pages remain unchecked.') +
      ' Unreadable updates: ' + event.discord.skipped + '.' : 'Discord history has not been checked.');
  });
  return [report.replacementDevice && 'Restored on a different Reader installation.', report.startupRecovery === 'unavailable' &&
    'Discord history is unavailable. The Reader can retry while connected or import a matching recovery file.',
    ...details, !details.length && 'No tournament history is saved on this computer.'].filter(Boolean).join(' ');
}
if (recoveryReport) void api('/api/reader-recovery').then(report => { recoveryReport.textContent = describeRecovery(report); })
  .catch(() => { recoveryReport.textContent = 'The Reader could not load recovery details. Refresh the page and try again.'; });
document.querySelector('#export-reader-backup')?.addEventListener('click', async () => {
  try {
    const backup = await api('/api/reader-recovery/export');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2) + '\n'], { type: 'application/json' }));
    link.download = 'dwbot-reader-backup-' + backup.createdAt.slice(0, 10) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    recoveryReport.textContent = 'Portable backup downloaded for ' + backup.events.length + ' tournament(s).';
  } catch { recoveryReport.textContent = 'The Reader could not export this backup.'; }
});
document.querySelector('#import-reader-backup')?.addEventListener('click', () => recoveryInput?.click());
recoveryInput?.addEventListener('change', async () => {
  const file = recoveryInput.files[0];
  if (!file) return;
  try {
    if (file.size > 32 * 1024 * 1024) throw new Error('oversize');
    const backup = JSON.parse(await file.text());
    const library = await api('/api/event-profiles');
    const newEvents = backup.events.filter(event => !library.profiles.some(profile => profile.eventCode === event.profile.eventCode));
    const trustNewProfiles = newEvents.length > 0;
    if (trustNewProfiles && !window.confirm('Trust these new tournament profiles from this file? Verify each signing key with the organizer.\n' +
      newEvents.map(event => event.profile.eventCode + ' · ' + (event.profile.snapshotKeyId || event.profile.feedUrl || event.profile.gatewayUrl)).join('\n'))) return;
    const result = await api('/api/reader-recovery', { method: 'POST', body: JSON.stringify({ backup, trustNewProfiles }) });
    await loadEventProfiles(result.activeEventCode);
    if (result.activeEventCode) {
      const saved = await api('/api/snapshot').catch(() => null);
      if (saved?.snapshot) { currentEvent = result.activeEventCode; dashboard.hidden = false; render(saved.snapshot, saved.lastRefreshedAt, saved.stale, saved.source, saved.staleReason); }
    }
    recoveryReport.textContent = describeRecovery(result);
  } catch { recoveryReport.textContent = 'Import failed. Check the backup format, event signing key, and update history.'; }
  finally { recoveryInput.value = ''; }
});
const discordNextStepsText = document.querySelector('#discord-next-steps-text');
const discordNextStepsStatus = document.querySelector('#discord-next-steps-status');
let liveGatewayAvailable = false;
document.querySelector('#copy-discord-next-steps')?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(discordNextStepsText.value);
    discordNextStepsStatus.textContent = 'Instructions copied. Open your tournament Discord server and follow the steps above.';
  } catch {
    discordNextStepsText.focus();
    discordNextStepsText.select();
    const copied = document.execCommand('copy');
    discordNextStepsStatus.textContent = copied
      ? 'Instructions copied. Open your tournament Discord server and follow the steps above.'
      : 'Instructions are selected. Copy them, then follow the steps in your tournament Discord server.';
  }
});
let readOnlyGatewayMode = false;
let replayUploadAvailable = false;
let protocolV1Enabled = false;
let protocolV1Available = false;
let protocolV1State = 'DISABLED';
const replayUploadCard = document.querySelector('.replay-upload-card');
function setReadOnlyGatewayMode(enabled) {
  readOnlyGatewayMode = Boolean(enabled);
  if (readOnlyGatewayNotice) readOnlyGatewayNotice.hidden = !enabled;
  if (participantDraftNotice) participantDraftNotice.textContent = enabled
    ? 'Use the enabled Reader controls below for reports, messages and evidence. Choose a replay only if required and confirm before uploading. Keep python.log on this device.'
    : 'Draft text and unresolved requests are kept in this browser profile for up to 24 hours. If you opt in below, selected battle files are saved unencrypted in this browser and on this PC until the private intake confirms delivery. Choose “Select replay for organizer parsing” and confirm the upload. The original python.log stays on this device. Sign-out clears text drafts but keeps unconfirmed uploads for recovery; clearing browser data removes the browser copy.';
  for (const selector of ['.participant-chat-card', '.participant-support-card', '.participant-reward-card',
    '.participant-correction-card', '.participant-result-card', '#screenshot-evidence-card']) {
    const node = document.querySelector(selector);
    if (node) node.hidden = Boolean(enabled);
  }
}
import {bindReaderValues} from './reader-values.js';
import {bindReaderMatch,sessionFolder} from './reader-match.js';
import {containsLog, requestedEvidenceAvailable} from './match-request.js';
const directValues=bindReaderValues({
  el:id=>document.getElementById('direct-'+id),
  getSession:()=>directSession,
  call:(path,method,data)=>api('/api/reader-'+path.slice(4),{method,body:JSON.stringify(data)}),
  clearRecent:()=>document.querySelector('#direct-history').click(),
  loadParser:()=>import('./log-score-extract.js')
});
let directSession=null;
const matchReports=bindReaderMatch({
  root:document.getElementById('reader-match'),
  request:(current,data)=>{
    if(current!==directSession || current.eventCode!==data.eventCode)throw Error('session_changed');
    return api('/api/reader-match-reports',{method:'POST',body:JSON.stringify(data),signal:AbortSignal.timeout(20000)});
  },
  loadParser:()=>import('./log-score-extract.js'),
  openRequests:()=>{
    document.getElementById('reader-tab-support').click();
    directInbox.open=true;
    document.getElementById('direct-refresh').click();
  },
  openEvidence:match=>{
    const choice=document.getElementById('evidence-occurrence');
    if([...choice.options].some(o=>o.value===match.gameId)){
      choice.value=match.gameId;choice.dispatchEvent(new Event('change'));
    }
    replayFileInput.focus();replayFileInput.scrollIntoView({block:'center'});
  },
  openCorrection:submissionId=>{
    const form=document.getElementById('direct-correction');
    if(form.inert || (document.getElementById('direct-correct-value').value&&!window.confirm('Discard your unsent correction?')))return;
    document.getElementById('reader-tab-support')?.click();
    directInbox.open=true;
    form.reset();directValues.resetCorrection();
    document.getElementById('direct-correct-record').value=submissionId;
    form.parentElement.open=true;
    document.getElementById('direct-correct-field').focus();
  }
});
const directInbox=document.querySelector('#direct-inbox');
let inboxGeneration=0, inboxEvent='', inboxCursor, inboxRetry;
function syncInbox(code){
  if(!directInbox||code===inboxEvent)return;
  matchReports.reset();
  directValues.reset();directSession=null;
  inboxEvent=code; inboxGeneration++; inboxCursor=inboxRetry=undefined;
  directInbox.hidden=!code;
  directInbox.open=false;
  directInbox.querySelector('form').reset();
  directInbox.querySelector('form').elements.reference.required=false;
  directInbox.querySelector('form').inert=false;
  directInbox.querySelector('ol').replaceChildren();
  document.querySelector('#direct-results').replaceChildren();
  document.querySelector('#direct-more').hidden=true;
  document.querySelector('#direct-more').onclick=null;
  document.querySelector('#direct-history-status').textContent='';
  directInbox.querySelector('p').textContent='';
  for(const id of ['direct-reference','direct-public','direct-older'])document.querySelector('#'+id).hidden=true;
}
if(directInbox){
  const form=directInbox.querySelector('form'), fields=form.elements, notice=directInbox.querySelector('p');
  const older=document.querySelector('#direct-older'), list=directInbox.querySelector('ol');
  let page=0, historyPage=0;
  const more=document.querySelector('#direct-more'), historyStatus=document.querySelector('#direct-history-status');
  async function historyForEvent(before){
    const generation=inboxGeneration, request=++historyPage;
    try{
      const result=await api('/api/reader-submissions',{method:'POST',body:JSON.stringify({eventCode:inboxEvent,before})});
      if(generation!==inboxGeneration||request!==historyPage)return;
      const entries=document.querySelector('#direct-results');
      if(!before)entries.replaceChildren();
      for(const item of result.items){
        const row=document.createElement('li');
        row.textContent=[new Date(item.receivedAt).toLocaleString(),item.submissionId,item.submissionStatus.replaceAll('_',' '),
          submissionScore(item)].join(' · ');
        if(directSession&&item.submissionStatus==='completed'){
          const use=document.createElement('button');
          use.type='button';
          use.textContent='Use for correction';
          use.onclick=()=>{
            const correction=document.getElementById('direct-correction');
            if(!directSession||generation!==inboxGeneration||correction.inert)return;
            if(document.getElementById('direct-correct-value').value&&!window.confirm('Discard your unsent correction?'))return;
            correction.reset();
            directValues.resetCorrection();
            document.getElementById('direct-correct-record').value=item.submissionId;
            correction.parentElement.open=true;
            document.getElementById('direct-correct-field').focus();
          };
          row.append(use);
        }
        entries.append(row);
      }
      more.hidden=!result.before;
      more.onclick=()=>historyForEvent(result.before);
      historyStatus.textContent=result.items.length?'':'No submissions yet.';
    }catch{if(generation===inboxGeneration&&request===historyPage)historyStatus.textContent='Could not load submissions. Retry.';}
  }
  document.querySelector('#direct-history').onclick=()=>historyForEvent();
  const send=data=>api('/api/reader-messages',{method:'POST',body:JSON.stringify({eventCode:inboxEvent,...data})});
  async function load(before){
    const generation=inboxGeneration, request=++page;
    try{
      const data=await send({before});
      if(generation!==inboxGeneration||request!==page)return;
      const rows=[...data.appeals,...data.messages];
      if(!before)list.replaceChildren();
      for(const row of data.requests||[]){
        const li=document.createElement('li'),choose=document.createElement('button');
        choose.type='button';
        choose.textContent='Prepare '+row.kind.replaceAll('_',' ')+' · Round '+row.round+' · Game '+row.game+(row.field?' · '+row.field:'');
        choose.onclick=async()=>{
          if(generation!==inboxGeneration || inboxEvent!==currentEvent || screenshotUploadInProgress)return;
          let latest;
          try{latest=await send({});}
          catch{notice.textContent='Reconnect to verify the request before choosing a file.';return;}
          if(generation!==inboxGeneration || inboxEvent!==currentEvent || screenshotUploadInProgress || !choose.isConnected)return;
          if(!requestedEvidenceAvailable(row,latest)){
            li.remove();notice.textContent='This request has changed or is complete. Refresh messages.';return;
          }
          const items=evidenceItemsForOccurrence(currentEvidencePolicy,row.gameId||'tournament_wide');
          if(!items?.some(item=>item.id===row.kind && item.status==='required')){
            notice.textContent='Refresh the event to load the required screenshot category.';return;
          }
          if(screenshotEvidenceFile.files?.length&&!window.confirm('Clear the current file selection and prepare this request?'))return;
          evidenceOccurrence.value=row.gameId||'tournament_wide';
          evidenceOccurrence.dispatchEvent(new Event('change'));
          screenshotEvidenceKind.value=row.kind;screenshotEvidenceFile.value='';
          screenshotEvidenceAck.checked=false;screenshotUploadId=null;
          replayRecordIds.set(currentEvent+':'+row.gameId,row.submissionId);
          requestedScreenshot={row,refresh:()=>load(),eventCode:currentEvent,generation};
          screenshotEvidenceStatus.textContent='Choose the requested screenshot for submission '+row.submissionId+' and review it before sending.';
          document.getElementById('reader-tab-submissions')?.click();
          for(let parent=screenshotEvidenceForm.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
          screenshotEvidenceFile.focus();
        };
        li.append(choose);list.append(li);
      }
      for(const row of rows){
        const li=document.createElement('li');
        li.textContent=row.status?'Appeal '+row.id+' · '+row.reference+' · '+row.status+(row.decision?' · '+row.decision:''):
          row.kind+' · '+row.author+' · '+row.content+(row.reply?' · Organizer reply: '+row.reply:'');
        list.append(li);
      }
      document.querySelector('#direct-public').hidden=!data.discordChat;
      inboxCursor=data.before; older.hidden=!inboxCursor;
      notice.textContent=rows.length||data.requests?.length?'Messages refreshed.':'No messages yet.';
    }catch{if(generation===inboxGeneration&&request===page)notice.textContent='Messages unavailable. Check your connection and refresh.';}
  }
  document.querySelector('#direct-refresh').onclick=()=>load();
  older.onclick=()=>load(inboxCursor);
  directInbox.ontoggle=()=>{if(directInbox.open)void load();};
  fields.audience.onchange=()=>{
    const appeal=fields.audience.value==='appeal';
    document.querySelector('#direct-reference').hidden=!appeal;
    fields.reference.required=appeal;
  };
  form.oninput=()=>{inboxRetry=undefined;};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(form.inert||!inboxEvent)return;
    const generation=inboxGeneration,kind=fields.audience.value;
    if(containsLog(fields.content.value)||(kind==='appeal'&&containsLog(fields.reference.value))){
      notice.textContent='Remove copied log records. Use the local measurement picker for python.log.';return;
    }
    form.inert=true;
    try{
      inboxRetry??=crypto.randomUUID();
      const result=await send({kind,content:fields.content.value,retryKey:inboxRetry,
        ...(kind==='appeal'?{reference:fields.reference.value}:{})});
      if(generation!==inboxGeneration)return;
      if(!result.id){notice.textContent='Declined. '+String(result.declined);return;}
      inboxRetry=undefined;form.reset();fields.audience.onchange();
      await load();
      if(generation===inboxGeneration)notice.textContent='Received · '+result.id;
    }catch{if(generation===inboxGeneration)notice.textContent='Delivery unconfirmed. Check for copied logs or retry unchanged.';}
    finally{if(generation===inboxGeneration)form.inert=false;}
  };
}
function updateGatewaySessionControls(sessionActive) {
  if(!sessionActive){stopBattleWatch();watchFolder.clear();}
  syncInbox(sessionActive?currentEvent:'');
  const writable=sessionActive&&replayUploadAvailable&&currentEvent;
  if(!writable||directSession?.eventCode!==currentEvent){
    directValues.reset();
    directSession=writable?{eventCode:currentEvent,replayUploadAvailable:true}:null;
  }
  document.getElementById('direct-values').hidden=!directSession;
  void matchReports.sync(directSession);
  const directConnected = protocolV1State === 'CONNECTED';
  const canConnect = liveGatewayAvailable && Boolean(eventProfileSelect?.value) && !sessionActive && !directConnected;
  if (connectFeedButton) connectFeedButton.hidden = !canConnect;
  if (signoutButton) signoutButton.hidden = !sessionActive;
}
function updateProtocolV1Controls(update = {}) {
  if (typeof update.enabled === 'boolean') protocolV1Enabled = update.enabled;
  if (typeof update.available === 'boolean') protocolV1Available = update.available;
  if (typeof update.protocolV1Enabled === 'boolean') protocolV1Enabled = update.protocolV1Enabled;
  if (typeof (update.protocolV1State ?? update.state) === 'string') protocolV1State = update.protocolV1State ?? update.state;
  if (protocolV1Reader) protocolV1Reader.hidden = !(protocolV1Enabled && protocolV1Available);
  const active = ['CONNECTED', 'ENROLLING', 'CONNECTING', 'PENDING_APPROVAL', 'SUSPENDED', 'RECONNECTING', 'ROTATING'].includes(protocolV1State);
  if (protocolV1PairButton) protocolV1PairButton.disabled = active || !launchToken;
  if (protocolV1PairingData) protocolV1PairingData.disabled = active;
  if (protocolV1DisconnectButton) protocolV1DisconnectButton.hidden = !active;
  if (protocolV1PairStatus) {
    const messages = {
      CONNECTED: 'Connected with protocol-v1. The verified snapshot is read-only.',
      PENDING_APPROVAL: 'Waiting for the organizer to approve this device. No live access has been granted.',
      SUSPENDED: 'The organizer suspended this device. Live access is blocked until reinstated.',
      RECONNECTING: 'Connection interrupted. Retrying with the existing unexpired credential.',
      ROTATING: 'Replacing the device credential after administrator authorization.',
      EXPIRED: 'The Reader credential expired. Ask the organizer for a new one-use pairing object.',
      CONNECTING: 'Establishing the authorized direct connection.',
      ENROLLING: 'Submitting this Reader for enrollment.',
      REVOKED: 'This Reader pairing was revoked or rejected. Ask the organizer for a new one-use pairing object.',
      DISCONNECTED: 'Direct connection is off. The saved signed snapshot and existing HTTP Reader path remain available.',
      ERROR: 'Direct pairing failed safely. Check the pairing object or continue using signed updates and the existing HTTP path.',
      CLOSED: 'Direct connection closed. The last verified snapshot remains available.',
    };
    protocolV1PairStatus.textContent = messages[protocolV1State] ||
      'Direct connection is opt-in. The existing signed-update and HTTP Reader paths remain available.';
  }
}
const retryConnectionCheck = document.querySelector('#retry-connection-check');
async function checkReaderConnection() {
  const label = document.querySelector('#reader-connection-check');
  retryConnectionCheck.disabled = true;
  try {
    const result = await api('/api/connection-check', { signal: AbortSignal.timeout(7000) });
    const messages = {
      reachable: 'Discord is reachable. Use /my-events in your tournament server to find your event.',
      rate_limited: 'Discord is busy. Wait a minute before checking again.',
      service_unavailable: 'Discord returned a service error. Try again later or open a saved update.',
      unreachable: 'Discord could not be reached. Check your internet connection or open a saved update.',
    };
    label.textContent = 'Local Reader connected. ' + messages[result.discord];
  } catch {
    label.textContent = 'Local Reader check unavailable. Reopen the Reader from its launcher and check again.';
  } finally { retryConnectionCheck.disabled = false; }
}
retryConnectionCheck.addEventListener('click', checkReaderConnection);
if (launchToken) void checkReaderConnection();
else document.querySelector('#reader-connection-check').textContent = 'Open the Reader from its launcher to check the connection.';
api('/api/config', { signal: AbortSignal.timeout(10000) }).then((config) => {
  liveGatewayAvailable = config?.liveGatewayAvailable === true;
  updateProtocolV1Controls({ enabled: config?.protocolV1Enabled === true, state: config?.protocolV1State });
  if (config?.eventCode && eventCodeInput) eventCodeInput.value = config.eventCode;
  currentEvent = config?.viewerSessionActive === true ? config.eventCode || '' : '';
  setReadOnlyGatewayMode(true);
  if (config?.signedUpdateAvailable && signedUpdateImport) signedUpdateImport.hidden = false;
  updateGatewaySessionControls(config?.viewerSessionActive === true);
  if (form) form.hidden = true;
  if (!launchToken) status('Open the Reader from its launcher to load your saved tournament view.', true);
}).catch(() => {
  status('The participant viewer could not connect to its local service. Reload this page or reopen the viewer.', true);
});
let readerProfileOperationBusy=false;
let readerProfileLoadVersion=0;
async function loadEventProfiles(preferredCode = null) {
  const version=++readerProfileLoadVersion;
  try {
    const body = await api('/api/event-profiles');
    if(version!==readerProfileLoadVersion)return null;
    activeReaderProfile = body.activeEventCode;
    if (!body.activeEventCode || renderedSnapshot?.eventCode !== body.activeEventCode) renderReaderIdentifiers(body.activeEventCode);
    const profiles = Array.isArray(body.profiles) ? body.profiles : [];
    eventProfileSelect.replaceChildren(new Option(profiles.length ? 'Choose a saved tournament' : 'No tournaments added yet', ''));
    for (const item of profiles) eventProfileSelect.add(new Option(`${item.displayName} · ${item.eventCode}${item.updateSequence ? ' · update ' + item.updateSequence : ''}`, item.eventCode));
    const selected = preferredCode || body.activeEventCode || '';
    if (selected && profiles.some((item) => item.eventCode === selected)) eventProfileSelect.value = selected;
    selectEventProfileButton.disabled = !eventProfileSelect.value;
    removeEventProfileButton.disabled = !eventProfileSelect.value;
    if (eventCodeInput && eventProfileSelect.value) eventCodeInput.value = eventProfileSelect.value;
    const active = profiles.find((item) => item.eventCode === body.activeEventCode);
    if (signedUpdateImport) signedUpdateImport.hidden = !active?.signedUpdateAvailable;
    liveGatewayAvailable = active?.gatewayAvailable === true;
    if (connectFeedButton) connectFeedButton.textContent = 'Connect to organizer';
    if (form && signoutButton?.hidden !== false) form.hidden = true;
    const config = await api('/api/config');
    if(version!==readerProfileLoadVersion)return null;
    updateProtocolV1Controls({
      enabled: config?.protocolV1Enabled === true,
      available: active?.protocolV1Available === true,
      state: config?.protocolV1State,
    });
    const sessionActive = config.viewerSessionActive === true && config.eventCode === body.activeEventCode;
    currentEvent = sessionActive ? config.eventCode : '';
    await loadReaderBackupStatus();
    setReadOnlyGatewayMode(true);
    updateGatewaySessionControls(sessionActive);
    if (form) form.hidden = true;
    return body;
  } catch { if(version===readerProfileLoadVersion)eventProfileStatus.textContent='Could not refresh the tournament list. Existing selections are retained; retry.'; return null; }
}
protocolV1PairForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!launchToken || !protocolV1Enabled || !protocolV1Available || !mayChangeReaderProfile()) return;
  let pairing;
  try { pairing = JSON.parse(protocolV1PairingData.value); }
  catch { protocolV1PairStatus.textContent = 'The pairing object is not valid JSON.'; return; }
  const keys = pairing && typeof pairing === 'object' && !Array.isArray(pairing)
    ? Object.keys(pairing).sort().join(',') : '';
  if (keys !== 'challenge,code,eventId,participantId' ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(pairing.eventId || '') ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(pairing.participantId || '') ||
      !/^[A-Za-z0-9_-]{40,64}$/.test(pairing.code || '') ||
      !/^[A-Za-z0-9_-]{40,64}$/.test(pairing.challenge || '')) {
    protocolV1PairingData.value = '';
    protocolV1PairStatus.textContent = 'The pairing object is missing required fields or has an invalid format.';
    return;
  }
  protocolV1PairButton.disabled = true;
  protocolV1PairStatus.textContent = 'Pairing the read-only Reader and verifying the signed snapshot…';
  try {
    const body = await api('/api/protocol-v1/pair', {
      method: 'POST',
      signal: AbortSignal.timeout(45_000),
      body: JSON.stringify({
        eventId: pairing.eventId,
        participantId: pairing.participantId,
        code: pairing.code,
        challenge: pairing.challenge,
      }),
    });
    participantSessionGeneration++;
    currentEvent = '';
    updateProtocolV1Controls(body);
    if (body.snapshot) {
      render(body.snapshot, body.lastRefreshedAt, false, body.source, null, false, false);
      showConnection('Connected with protocol-v1 · Showing a verified, read-only snapshot');
      status('The Reader is paired. Tournament data is verified and read-only.');
    } else {
      showConnection('Direct Reader awaiting authorization or reconnection · Last verified view retained');
    }
  } catch (error) {
    protocolV1PairStatus.textContent = error?.message === 'protocol_v1_disabled'
      ? 'Direct Reader pairing is disabled. Use the existing HTTP Reader or signed-update path.'
      : error?.message === 'protocol_v1_profile_unavailable'
        ? 'The selected tournament profile is missing its gateway or pinned signing key.'
        : 'Pairing failed safely. Verify the one-use object or continue using signed updates and the existing HTTP path.';
  } finally {
    protocolV1PairingData.value = '';
    protocolV1PairButton.disabled = ['CONNECTED', 'ENROLLING', 'CONNECTING', 'PENDING_APPROVAL', 'SUSPENDED', 'RECONNECTING', 'ROTATING'].includes(protocolV1State) || !launchToken;
  }
});
protocolV1DisconnectButton?.addEventListener('click', async () => {
  protocolV1DisconnectButton.disabled = true;
  try {
    const result = await api('/api/protocol-v1/disconnect', {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      body: '{}',
    });
    updateProtocolV1Controls(result);
    const snapshot = await api('/api/snapshot').catch(() => null);
    if (snapshot?.snapshot) render(snapshot.snapshot, snapshot.lastRefreshedAt, true,
      snapshot.source, 'protocol_v1_disconnected', false, false);
    showConnection('Direct Reader disconnected · Showing the last verified snapshot');
  } catch {
    protocolV1PairStatus.textContent = 'The direct Reader could not be disconnected cleanly. Close and reopen the local Reader.';
  } finally {
    protocolV1DisconnectButton.disabled = false;
  }
});
async function loadReaderBackupStatus() {
  if (!readerSaveButton || !readerRestoreButton) return;
  try {
    const backup = await api('/api/reader-backup-status');
    readerSaveButton.disabled = !(backup.profileCount > 0);
    readerRestoreButton.disabled = backup.lastGoodExists !== true;
    readerRecoveryStatus.textContent = backup.lastGoodExists
      ? `Last saved viewer settings: ${safeDate(backup.lastGoodSavedAt)}. This local copy includes tournament profiles and the most recently saved signed update.`
      : 'Your saved tournament profiles and signed update are stored on this computer. A restore point will be available after the first tournament profile is added.';
  } catch {
    readerSaveButton.disabled = true;
    readerRestoreButton.disabled = true;
    readerRecoveryStatus.textContent = 'Could not check the saved viewer settings on this computer.';
  }
}
readerSaveButton?.addEventListener('click', async () => {
  readerSaveButton.disabled = true;
  try {
    const result = await api('/api/reader-save', { method: 'POST', body: '{}' });
    readerRecoveryStatus.textContent = `Viewer settings saved on this computer at ${safeDate(result.savedAt)}.`;
    await loadReaderBackupStatus();
  } catch {
    readerRecoveryStatus.textContent = 'Could not save the viewer settings. Your current view has not changed.';
  } finally { readerSaveButton.disabled = !eventProfileSelect?.value; }
});
readerRestoreButton?.addEventListener('click', async () => {
  if (!mayChangeReaderProfile() || !window.confirm('Restore the last saved tournament profiles and signed update on this computer? Current settings will be replaced.')) return;
  readerRestoreButton.disabled = true;
  readerProfileOperationBusy=true;participantSessionGeneration++;
  try {
    const result = await api('/api/reader-restore-last-good', { method: 'POST', body: '{}' });
    resetParticipantSession();
    await loadEventProfiles(result.activeEventCode);
    if (result.snapshot?.snapshot) {
      currentEvent = result.activeEventCode;
      access.hidden = false; dashboard.hidden = false;
      refreshButton.disabled = false;
      render(result.snapshot.snapshot, result.snapshot.lastRefreshedAt, true, result.snapshot.source, 'viewer_not_connected');
      status('Restored the last saved tournament viewer settings on this computer. The signed update may be out of date; check Discord for a newer update.');
    } else {
      currentEvent = '';
      dashboard.hidden = true;
      access.hidden = false;
    }
    readerRecoveryStatus.textContent = 'The last saved viewer settings were restored.';
    await loadReaderBackupStatus();
  } catch {
    readerRecoveryStatus.textContent = 'No valid saved viewer settings could be restored. Your current settings were not changed.';
  } finally { readerProfileOperationBusy=false;await loadReaderBackupStatus();wakeReader?.(); }
});
eventProfileSelect?.addEventListener('change', () => {
  selectEventProfileButton.disabled = !eventProfileSelect.value;
  removeEventProfileButton.disabled = !eventProfileSelect.value;
});
eventProfileSelect?.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.repeat && !selectEventProfileButton.disabled) {
    event.preventDefault();
    selectEventProfileButton.click();
  }
});
selectEventProfileButton?.addEventListener('click', async () => {
  if (!eventProfileSelect.value || !mayChangeReaderProfile()) return;
  selectEventProfileButton.disabled = true;
  const selected=eventProfileSelect.value;
  readerProfileOperationBusy=true;participantSessionGeneration++;
  try {
    const body = await api('/api/select-event', { method: 'POST', body: JSON.stringify({ eventCode: selected }) });
    resetParticipantSession();
    eventCodeInput.value = body.activeEventCode; document.querySelector('#viewer-code').value = '';
    liveGatewayAvailable = body.profile?.gatewayAvailable === true;
    if (connectFeedButton) connectFeedButton.hidden = !liveGatewayAvailable;
    if (form) form.hidden = true;
    currentEvent = ''; dashboard.hidden = true; access.hidden = false;
    if (body.snapshot?.snapshot) {
      currentEvent = body.activeEventCode; access.hidden = false; dashboard.hidden = false; refreshButton.disabled = false; signoutButton.hidden = true;
      render(body.snapshot.snapshot, body.snapshot.lastRefreshedAt, body.snapshot.stale, body.snapshot.source, body.snapshot.staleReason);
    }
    await loadEventProfiles(body.activeEventCode);
    eventProfileStatus.textContent = liveGatewayAvailable
      ? `Selected ${body.profile.displayName}. Connect with the one-use code sent privately by the Tournament Administrator.`
      : `Selected ${body.profile.displayName}. Load its signed update file or paste signed update text from Discord.`;
  } catch { eventProfileStatus.textContent = 'That tournament profile could not be selected.'; }
  finally { readerProfileOperationBusy=false;selectEventProfileButton.disabled = !eventProfileSelect.value;wakeReader?.(); }
});
removeEventProfileButton?.addEventListener('click', async () => {
  const code = eventProfileSelect.value;
  if (!code || !mayChangeReaderProfile()) return;
  readerProfileOperationBusy=true;participantSessionGeneration++;
  try {
    const body = await api(`/api/event-profiles/${encodeURIComponent(code)}`, { method: 'DELETE' });
    if (currentEvent === code || renderedSnapshot?.eventCode===code || activeReaderProfile===code) resetParticipantSession();
    eventProfileStatus.textContent = `Removed ${code} from this computer.`;
    await loadEventProfiles(body.activeEventCode);
    eventCodeInput.value = body.activeEventCode || '';
  } catch { eventProfileStatus.textContent = 'The tournament profile could not be removed.'; }
  finally {readerProfileOperationBusy=false;wakeReader?.();}
});
document.querySelector('#import-event-profile')?.addEventListener('click', async () => {
  const file = eventProfileFile?.files?.[0];
  if (!file || file.size > 320 * 1024 || !eventProfileTrust?.checked) { eventProfileStatus.textContent = 'Choose a profile no larger than 320 KiB and confirm that it came from the tournament organizer.'; return; }
  try {
    const profile = JSON.parse(await file.text());
    const body = await api('/api/event-profiles', { method: 'POST', body: JSON.stringify({ profile, trustConfirmed: true }) });
    eventProfileTrust.checked = false; eventProfileFile.value = '';
    updateReaderImportWarning();
    await loadEventProfiles(body.profile.eventCode);
    eventProfileStatus.textContent = `Added ${body.profile.displayName}. Select it, then load a signed update file or paste signed update text shared in Discord.`;
  } catch { eventProfileStatus.textContent = 'This profile is invalid, conflicts with a saved version, or could not be read.'; }
});
void loadEventProfiles();
let currentEvent = '';
let currentEvidencePolicy = null;
let lastReplayReceipt = null;
let selectedGameFiles = null;
let evidenceRestorePromise = Promise.resolve();
let evidenceAutoRetryInFlight = false;
let evidenceAutoRetryBackoff = null;
let evidenceRecoveryEvent = '';
const evidenceTabSync = createEvidenceTabSync({ onChange: async (eventCode) => {
  if (eventCode !== currentEvent || replayUploadInProgress) return;
  const saved = await loadPendingEvidence(eventCode);
  if (eventCode !== currentEvent || replayUploadInProgress) return;
  if (saved) {
    await restorePendingEvidence(eventCode, saved);
    return;
  }
  selectedGameFiles = null;
  showSavedEvidenceControls(false);
  if (participantDraftNotice) participantDraftNotice.textContent = 'The saved submission was cleared in another Reader tab.';
} });
window.addEventListener('pagehide', (event) => { if (!event.persisted) evidenceTabSync.close(); });
let participantChatEnabled = false;
let participantChatRequestId = null;
let participantChatRetryEnvelope = null;
let participantSupportEnabled = false;
let participantSupportRequestId = null;
let participantSupportRetryEnvelope = null;
let participantCorrectionEnabled = false;
let participantCorrectionRequestId = null;
let participantCorrectionRetryEnvelope = null;
let participantRewardEnabled = false;
let participantRequiredRewardMetrics = new Set();
let participantAllowedRewardMetrics = new Set();
let participantManualMetricDefinitions = [];
const participantDynamicMetricInputs = new Map();
let localScoreContext = null;
const firstScoreForm = document.querySelector('#first-log-score-form');
const firstScoreGame = document.querySelector('#first-log-score-game');
const firstScoreSend = document.querySelector('#first-log-score-send');
const scoreSendLabel = firstScoreSend.textContent;
const firstScoreStatus = document.querySelector('#first-log-score-status');
const openGameFiles=document.querySelector('#open-game-files');
openGameFiles?.addEventListener('click',async()=>{
  const help=document.querySelector('#game-file-guidance');
  openGameFiles.disabled=true;
  try{
    const {replays,profile}=await api('/api/open-game-file-locations',{method:'POST',body:JSON.stringify({confirmed:true})});
    help.textContent=replays&&profile?'Opened the replays and profile folders. Choose a file below to review it.':
      (replays?'Opened replays. ':profile?'Opened profile. ':'')+'Use Choose File below to browse to the missing folder in your game installation.';
  }catch{help.textContent='Use Choose File to select a finished replay in replays or a local log in profile.';}
  finally{openGameFiles.disabled=false;}
});
let firstScoreDraft = null;
let firstScoreBusy = false;
function localScoreFileError(error, { manualEntry = false } = {}) {
  const advice = manualEntry ? ' Enter the value from the game result screen instead.' : ' Check the file and battle ID, then try again.';
  switch (error?.message) {
    case 'Choose a nonempty Python log (python.log or a rotated copy) no larger than 16 MiB.':
      return 'Choose python.log or a rotated log such as python_1.log, up to 16 MiB.';
    case 'The selected python.log is not valid UTF-8. Choose the original file.':
      return 'This python.log has invalid text encoding. Choose the original game log.' + advice;
    case 'The battle log contains an oversized record.':
      return 'This log contains a record too large to check.' + advice;
    case 'The battle log contains conflicting scores for this battle.':
      return 'This log has conflicting scores for that battle ID. Check the ID and the game result.' + advice;
    default:
      return 'The selected log could not be checked.' + advice;
  }
}
const watchBattle=document.querySelector('#watch-battle-log');
const watchFolder=sessionFolder(document.querySelector('#reuse-folder'));
const includeRotated=document.querySelector('#include-rotated');
let battleWatch, watchedGame;
function stopBattleWatch(){
  battleWatch?.abort();
  battleWatch=null; watchedGame=null;
  if(includeRotated)includeRotated.disabled=false;
  if(watchBattle)watchBattle.textContent='Watch a folder for this battle';
}
if(watchBattle && typeof window.showDirectoryPicker!=='function'){
  document.querySelector('#watch-battle-help').textContent='This browser does not support folder monitoring. Enter the battle ID, select the local file and choose Find score.';
}
if(watchBattle && typeof window.showDirectoryPicker==='function'){
  document.querySelector('#include-rotated-label').hidden=false;
  watchBattle.hidden=false;
  document.querySelector('#reuse-folder-label').hidden=false;
  window.addEventListener('pagehide',()=>{stopBattleWatch();watchFolder.clear();});
  watchBattle.onclick=async()=>{
    if(battleWatch){stopBattleWatch();firstScoreStatus.textContent='Monitoring stopped.';return;}
    if(firstScoreBusy||!currentEvent||!renderedSnapshot?.sessionActive||!replayUploadAvailable)return;
    const eventCode=currentEvent, gameId=firstScoreGame.value, generation=participantSessionGeneration;
    const arena=document.querySelector('#first-log-score-arena');
    const arenaId=arena.value.trim();
    const metric=availableScoreGames().find(game=>game.gameId===gameId)?.logScoreMetric;
    if(!['damage','kills'].includes(metric)||!/^\d{0,40}$/.test(arenaId)){
      firstScoreStatus.textContent='Choose a scoring game. Leave Battle ID blank to detect the next battle.';return;
    }
    clearFirstScoreDraft();
    watchedGame={eventCode,gameId,metric};
    const watch=battleWatch=new AbortController();
    watchBattle.textContent='Stop monitoring';
    try{
      const directory=await watchFolder.select(generation+':'+eventCode,watch.signal);
      if(watch.signal.aborted)return;
      if(includeRotated)includeRotated.disabled=true;
      firstScoreStatus.textContent='Waiting for final results. Checking selected logs locally every 10 seconds. Nothing will be sent automatically.';
      const values=await waitForBattleMeasurement(directory,arenaId,metric,watch.signal,undefined,true,{includeRotated:includeRotated?.checked===true});
      if(!values||watch.signal.aborted||generation!==participantSessionGeneration||eventCode!==currentEvent||
        !renderedSnapshot?.sessionActive||!replayUploadAvailable||arena.value.trim()!==arenaId||gameId!==firstScoreGame.value||
        availableScoreGames().find(game=>game.gameId===gameId)?.logScoreMetric!==metric)return;
      const battle=arenaId||values.arenaId;
      arena.value=battle;
      matchReports.applyMeasurements(gameId,battle,values);
      firstScoreDraft={eventCode,gameId,arenaId:battle,values:{[metric]:values[metric]},id:crypto.randomUUID()};
      firstScoreSend.disabled=false;
      const preview=Object.entries(values).filter(([key])=>Object.hasOwn(measurementLabels,key))
        .map(([key,value])=>measurementLabels[key]+': '+value).join(' · ');
      firstScoreStatus.textContent='Battle '+battle+' · '+preview+'. Monitoring stopped. Only '+measurementLabels[metric]+' will be sent. Review before sending.';
      updateEvidenceCloseWarning();
    }catch(error){
      if(!watch.signal.aborted){
        if(['NotAllowedError','SecurityError'].includes(error.name))watchFolder.clear();
        firstScoreStatus.textContent=monitoringAdvice(error);
      }
    }finally{if(battleWatch===watch)stopBattleWatch();}
  };
}
const clearFirstScoreDraft = () => {
  stopBattleWatch();
  firstScoreDraft = null;
  firstScoreSend.disabled = true;
  firstScoreSend.textContent = scoreSendLabel;
  firstScoreStatus.textContent = '';
  updateEvidenceCloseWarning();
};
firstScoreForm.addEventListener('input', event => {
  if (event.target.type==='checkbox') {
    if(battleWatch){
      stopBattleWatch();
      firstScoreStatus.textContent='Monitoring stopped. Start again to apply your folder choices.';
    }
    return;
  }
  stopBattleWatch();
  if (event.target !== firstScoreGame && !firstScoreBusy) clearFirstScoreDraft();
});
const headerGame = document.querySelector('#reader-game-choice');
const headerTournament = document.querySelector('#reader-tournament-id');
const headerGameId = document.querySelector('#reader-game-id');
const copyTournament = document.querySelector('#copy-tournament-id');
const copyGame = document.querySelector('#copy-game-id');
const copyStatus = document.querySelector('#reader-copy-status');
let headerEventCode = '';
let chosenHeaderGame = '';
let displayedHeaderGame = '';
let readingMaterialsEvent = '';
let readingMaterialsStatus = '';
const readingMaterials = document.querySelector('#reader-reading-materials');
const verifiedAt = document.querySelector('#reader-verified-at');
const snapshotFreshness = document.querySelector('#reader-snapshot-freshness');
function updateReaderVerification(timestamp, stale = false, source = null) {
  const date = typeof timestamp === 'string' ? new Date(timestamp) : null;
  const valid = date && Number.isFinite(date.valueOf());
  verifiedAt.textContent = valid ? safeDate(timestamp) : 'Not loaded';
  if (valid) verifiedAt.dateTime = date.toISOString();
  else verifiedAt.removeAttribute('datetime');
  snapshotFreshness.textContent = valid ? (stale ? 'Last accepted view · may be stale' : source === 'owner_local_gateway' ? 'Gateway integrity checked' : ['signed_package_snapshot','signed_discord_update'].includes(source) ? 'Signed update verified' : 'Snapshot integrity checked') : '';
  snapshotFreshness.dataset.state = valid ? (stale ? 'stale' : 'verified') : 'unknown';
}

function displayHeaderGame() {
  const option = headerGame.selectedOptions[0];
  displayedHeaderGame = option?.value || '';
  headerGameId.textContent = option?.value || (headerGame.options.length > 1 ? 'Choose a game' : 'Game ID not published');
  document.querySelector('#reader-game-label').textContent = option?.value ? option.text : '';
  copyGame.disabled = !option?.value;
}

function selectReaderGame(gameId, { remember = true } = {}) {
  const selected = [...headerGame.options].some(option => option.value === gameId) ? gameId : '';
  headerGame.value = selected;
  if (remember) chosenHeaderGame = selected;
  displayHeaderGame();
  copyStatus.textContent = '';
  const scoreGame = [...firstScoreGame.options].some(option => option.value === selected) ? selected : '';
  if (firstScoreGame.value !== scoreGame) firstScoreGame.value = scoreGame;
  if (firstScoreDraft && (firstScoreDraft.gameId !== scoreGame || firstScoreDraft.eventCode !== headerEventCode)) clearFirstScoreDraft();
  if (currentEvidencePolicy?.scope === 'per_occurrence_override') {
    const occurrence = [...evidenceOccurrence.options].some(option => option.value === selected) ? selected : '';
    if (evidenceOccurrence.value !== occurrence) {
      evidenceOccurrence.value = occurrence;
      screenshotUploadId = null;
      updateEvidencePolicyPresentation();
    }
  }
}

function renderReaderIdentifiers(eventCode, games = [], schedule = []) {
  const eventChanged = (eventCode || '') !== headerEventCode;
  const priorGame = displayedHeaderGame;
  if (eventChanged) { chosenHeaderGame = ''; copyStatus.textContent = ''; updateReaderVerification(null); }
  headerEventCode = eventCode || '';
  headerTournament.textContent = headerEventCode || 'No tournament open';
  copyTournament.disabled = !headerEventCode;
  const activeLabels = new Set(schedule.filter(item => item.status === 'active').map(item => item.title));
  const activeIds = [];
  headerGame.replaceChildren(new Option('Choose a game', ''));
  for (const game of games) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(game.gameId)) continue;
    const label = `Round ${game.roundNumber} · Game ${game.gameNumber}`;
    headerGame.add(new Option(label, game.gameId));
    if (activeLabels.has(label)) activeIds.push(game.gameId);
  }
  const published = [...headerGame.options].slice(1);
  document.querySelector('#reader-game-picker').hidden = published.length < 2;
  const retained = published.some(option => option.value === chosenHeaderGame) ? chosenHeaderGame : '';
  const automatic = activeIds.length === 1 ? activeIds[0] : published.length === 1 ? published[0].value : '';
  const scoreFile = document.querySelector('#first-log-score-file');
  const scoreArena = document.querySelector('#first-log-score-arena');
  const pendingScore = Boolean(firstScoreDraft || firstScoreBusy || scoreFile.files?.length || scoreArena.value.trim());
  const pendingScreenshot = Boolean(screenshotUploadInProgress || screenshotEvidenceFile.files?.length);
  const pendingGameEvidence = pendingScore || (currentEvidencePolicy?.scope === 'per_occurrence_override' && pendingScreenshot);
  const previousStillPublished = published.some(option => option.value === priorGame);
  const preserveGame = !eventChanged && pendingGameEvidence && previousStillPublished;
  const nextGame = preserveGame ? priorGame : retained || automatic;
  const invalidated = eventChanged || (priorGame && !previousStillPublished);
  if (invalidated && (pendingScore || pendingScreenshot)) {
    clearFirstScoreDraft();
    scoreFile.value = ''; scoreArena.value = '';
    screenshotEvidenceFile.value = ''; screenshotEvidenceAck.checked = false; screenshotUploadId = null;
    const notice = 'The tournament or game changed. Select evidence for the current game before sending.';
    firstScoreStatus.textContent = notice;
    screenshotEvidenceStatus.textContent = notice;
  }
  chosenHeaderGame = retained;
  selectReaderGame(nextGame, { remember: false });
  if (invalidated && (pendingScore || pendingScreenshot)) copyStatus.textContent = 'The previous game selection is no longer available. Select evidence again before sending.';
}

function changeReaderGame(gameId) {
  if (gameId === displayedHeaderGame) { selectReaderGame(gameId); return; }
  const restore = () => {
    headerGame.value = displayedHeaderGame;
    firstScoreGame.value = [...firstScoreGame.options].some(option => option.value === displayedHeaderGame) ? displayedHeaderGame : '';
    if (currentEvidencePolicy?.scope === 'per_occurrence_override') evidenceOccurrence.value = displayedHeaderGame;
  };
  if (firstScoreBusy || screenshotUploadInProgress || replayUploadInProgress) {
    restore(); copyStatus.textContent = 'Finish the current evidence operation before changing games.'; return;
  }
  const pendingScreenshot = currentEvidencePolicy?.scope === 'per_occurrence_override' && Boolean(screenshotEvidenceFile.files?.length);
  const scoreFile = document.querySelector('#first-log-score-file');
  const scoreArena = document.querySelector('#first-log-score-arena');
  const pendingScore = Boolean(firstScoreDraft || scoreFile.files?.length || scoreArena.value.trim());
  if ((pendingScore || pendingScreenshot) && !window.confirm('Change games and discard the unsent score or selected screenshot for the previous game?')) {
    restore(); return;
  }
  if (pendingScore) { clearFirstScoreDraft(); scoreFile.value = ''; scoreArena.value = ''; }
  if (pendingScreenshot) {
    screenshotEvidenceFile.value = ''; screenshotEvidenceAck.checked = false; screenshotUploadId = null;
    screenshotEvidenceStatus.textContent = 'Choose evidence for the newly selected game.';
  }
  selectReaderGame(gameId);
}
headerGame.addEventListener('change', () => changeReaderGame(headerGame.value));
firstScoreGame.addEventListener('change', () => changeReaderGame(firstScoreGame.value));
for (const [button, value, label] of [[copyTournament, headerTournament, 'Tournament ID'], [copyGame, headerGameId, 'Game ID']]) {
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(value.textContent);
      copyStatus.textContent = label + ' copied.';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(value);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      copyStatus.textContent = label + ' selected. Press Ctrl+C to copy.';
    }
  });
}

const availableScoreGames = () => currentEvidencePolicy?.scoreGames ||
  currentEvidencePolicy?.occurrences?.filter((game) => game.logScoreMetric && game.items?.some((item) =>
    item.id === 'python_log' && ['required', 'optional'].includes(item.status))) || [];
firstScoreForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (firstScoreBusy || !replayUploadAvailable || !renderedSnapshot?.sessionActive || !currentEvent) return;
  const generation=participantSessionGeneration;
  stopBattleWatch();
  firstScoreDraft = null;
  firstScoreSend.disabled = true;
  firstScoreSend.textContent = scoreSendLabel;
  const eventCode = currentEvent;
  const gameId = firstScoreGame.value;
  const game = availableScoreGames().find((item) => item.gameId === gameId);
  const metric = game?.logScoreMetric;
  const file = document.querySelector('#first-log-score-file');
  const arenaId = document.querySelector('#first-log-score-arena').value.trim();
  if (!['damage', 'kills'].includes(metric) || !file.files[0]) {
    firstScoreStatus.textContent = 'Choose a game with damage or kills scoring and select its local log.';
    return;
  }
  firstScoreBusy = true;
  const selectedFile = file.files[0];
  const arenaField = document.querySelector('#first-log-score-arena');
  for (const field of [file,arenaField,firstScoreGame]) field.disabled = true;
  updateEvidenceCloseWarning();
  try {
    const measurements = await extractBattleMeasurements(selectedFile, arenaId);
    const values = measurements && Object.hasOwn(measurements, metric)
      ? { [metric]: measurements[metric] } : null;
    if (!values || generation!==participantSessionGeneration || !replayUploadAvailable || eventCode !== currentEvent || gameId !== firstScoreGame.value) {
      firstScoreStatus.textContent = 'No score found for the current selection. Check the game and battle ID.';
      return;
    }
    firstScoreDraft = { eventCode, gameId, arenaId, values, id: crypto.randomUUID() };
    const preview = Object.entries(measurements)
      .map(([key, value]) => `${measurementLabels[key]}: ${value}`).join(' · ');
    firstScoreStatus.textContent = `${preview}. Only ${metric} will be sent as a score. Check this value before sending. To share manually, copy only this measurement: ${JSON.stringify({arenaId,metric,value:values[metric]})}`;
    firstScoreSend.disabled = false;
  } catch (error) {
    firstScoreStatus.textContent = localScoreFileError(error);
  } finally {
    firstScoreBusy = false;
    file.value = '';
    for (const field of [file,arenaField,firstScoreGame]) field.disabled = false;
    updateEvidenceCloseWarning();
  }
});
firstScoreSend.addEventListener('click', async () => {
  const draft = firstScoreDraft;
  if (firstScoreBusy || !replayUploadAvailable || !renderedSnapshot?.sessionActive || !draft || draft.eventCode !== currentEvent || draft.gameId !== firstScoreGame.value) return;
  const generation=participantSessionGeneration;
  const currentGame = availableScoreGames().find((item) => item.gameId === draft.gameId);
  if (!currentGame || !Object.hasOwn(draft.values, currentGame.logScoreMetric)) {
    clearFirstScoreDraft();
    firstScoreStatus.textContent = 'The scoring requirement changed. Choose the game and local log again before sending.';
    return;
  }
  firstScoreBusy = true;
  firstScoreSend.disabled = true;
  firstScoreSend.textContent = 'Sending reviewed value…';
  const scoreFields = [document.querySelector('#first-log-score-file'),document.querySelector('#first-log-score-arena'),firstScoreGame];
  for (const field of scoreFields) field.disabled = true;
  updateEvidenceCloseWarning();
  try {
    const receipt = await api('/api/replay-submissions', {
      method: 'POST',
      headers: {
        'content-type': 'application/vnd.dwbot.replay-package',
        'x-dwbot-event-code': draft.eventCode, 'x-dwbot-occurrence-id': draft.gameId,
        'x-dwbot-idempotency-key': draft.id,
      },
      body: buildReplayUpload(null, null, null, draft.gameId, draft.values, draft.arenaId),
    });
    if (receipt.status !== 'score_received') throw new Error('score_receipt_invalid');
    if (generation===participantSessionGeneration && firstScoreDraft === draft && currentEvent === draft.eventCode) {
      firstScoreDraft = null;
      scoreFields[0].value='';
      scoreFields[1].value='';
      firstScoreStatus.textContent = `Score received for review. Reference: ${receipt.recordId || receipt.submissionId}`;
    }
  } catch (error) {
    if (generation===participantSessionGeneration && firstScoreDraft === draft && currentEvent === draft.eventCode) {
      const failure = scoreDeliveryFailure(error, draft);
      if (failure.terminal) firstScoreDraft = null;
      firstScoreStatus.textContent = failure.message;
    }
  } finally {
    firstScoreBusy = false;
    for (const field of scoreFields) field.disabled = false;
    firstScoreSend.textContent = firstScoreDraft === draft ? 'Retry reviewed value' : scoreSendLabel;
  firstScoreSend.disabled = !firstScoreDraft || !replayUploadAvailable || !renderedSnapshot?.sessionActive;
    updateEvidenceCloseWarning();
  }
});
document.querySelector('#local-score-extract').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const status = document.querySelector('#local-score-status');
  const picker = document.querySelector('#local-score-file');
  const arenaId = document.querySelector('#local-score-arena').value.trim();
  const context = localScoreContext;
  const metric = context?.metric;
  const input = participantDynamicMetricInputs.get(metric)?.inputs[0];
  if (!input || context.submissionId !== participantRewardSubmission.value.trim() ||
      context.eventCode !== currentEvent || !participantRequiredRewardMetrics.has(metric) ||
      !/^[0-9]{1,40}$/.test(arenaId) || !picker.files[0]) {
    status.textContent = 'Check your submission, enter its battle ID, and choose a local log.';
    return;
  }
  button.disabled = true;
  try {
    const values = await extractScoreFromLog(picker.files[0], metric, arenaId);
    if (context !== localScoreContext || context.eventCode !== currentEvent ||
        context.submissionId !== participantRewardSubmission.value.trim() || !input.isConnected) {
      status.textContent = 'The active score form changed. Select the game again.';
    } else if (values) {
      input.value = String(values[metric]);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      status.textContent = 'Score filled. Check it against the result before submitting.';
    } else {
      status.textContent = 'No matching score was found. Check the battle ID or enter the value manually.';
    }
  } catch (error) {
    status.textContent = localScoreFileError(error, { manualEntry: true });
  } finally {
    picker.value = '';
    button.disabled = false;
  }
});
let participantRewardRequestId = null;
let participantRewardRetryEnvelope = null;
let participantStatusEnabled = false;
let screenshotUploadId = null;
let requestedScreenshot = null;
let screenshotUploadInProgress = false;
let replayUploadInProgress = false;

function warnBeforeLeavingWithPendingEvidence(event) {
  event.preventDefault();
  event.returnValue = '';
}

function updateEvidenceCloseWarning() {
  if (replayUploadInProgress || screenshotUploadInProgress || firstScoreBusy || firstScoreDraft || selectedGameFiles?.queued) {
    window.addEventListener('beforeunload', warnBeforeLeavingWithPendingEvidence);
  } else {
    window.removeEventListener('beforeunload', warnBeforeLeavingWithPendingEvidence);
  }
}
const evidenceInstructionsMarker = '\n\nCURRENT EVENT EVIDENCE CHECKLIST\n';
const participantDraftNotice = document.querySelector('#participant-draft-notice');
const participantDraftForms = [participantChatForm, participantSupportForm, participantCorrectionForm, participantRewardForm].filter(Boolean);
function participantDraftControls() {
  return participantDraftForms.flatMap((draftForm) => [...draftForm.querySelectorAll('input:not([type="file"]), textarea, select')]);
}

function persistParticipantDraft() {
  if (!currentEvent) return false;
  const fields = Object.fromEntries(participantDraftControls().filter((control) => control.id).map((control) => [
    control.id, control.type === 'checkbox' ? control.checked : control.value,
  ]));
  const saved = saveParticipantDraft(currentEvent, { fields, retries: {
    chat: participantChatRetryEnvelope, support: participantSupportRetryEnvelope,
    correction: participantCorrectionRetryEnvelope, reward: participantRewardRetryEnvelope,
  } });
  if (!saved && participantDraftNotice) participantDraftNotice.textContent = 'This browser could not save a recovery draft. Copy any important text before leaving this page.';
  return saved;
}

function restoreParticipantDraft() {
  const saved = loadParticipantDraft(currentEvent);
  if (!saved || !saved.fields || typeof saved.fields !== 'object') return;
  for (const control of participantDraftControls()) {
    if (!control.id || !Object.hasOwn(saved.fields, control.id)) continue;
    const value = saved.fields[control.id];
    if (control.type === 'checkbox' && typeof value === 'boolean') control.checked = value;
    else if (typeof value === 'string') control.value = value;
  }
  const retries = saved.retries && typeof saved.retries === 'object' ? saved.retries : {};
  const validRetry = (value) => value && typeof value === 'object' && typeof value.operationId === 'string' &&
    typeof value.idempotencyKey === 'string' && value.payload && typeof value.payload === 'object';
  participantChatRetryEnvelope = validRetry(retries.chat) ? retries.chat : null;
  participantSupportRetryEnvelope = validRetry(retries.support) ? retries.support : null;
  participantCorrectionRetryEnvelope = validRetry(retries.correction) ? retries.correction : null;
  participantRewardRetryEnvelope = validRetry(retries.reward) ? retries.reward : null;
  if (participantDraftNotice) participantDraftNotice.textContent = 'Draft text and unresolved requests were restored from this browser. If you opted in, saved battle files are restored on this device too. Signing out clears text drafts and keeps unconfirmed battle files.';
}

for (const draftForm of participantDraftForms) {
  draftForm.addEventListener('input', persistParticipantDraft);
  draftForm.addEventListener('change', persistParticipantDraft);
}

function status(message, stale = false) {
  if (statusNode.textContent !== message) statusNode.textContent = message;
  statusNode.classList.toggle('stale', stale);
}
async function api(path, options = {}) {
  const response = await fetch(path, { cache: 'no-store', ...options, headers: {
    ...(options.method === 'POST' ? { 'content-type': 'application/json' } : {}),
    ...(options.headers || {}), 'x-dwbot-viewer-launch-token': launchToken,
  } });
  let body = {}; try { body = await response.json(); } catch {}
  const trace_id = response.headers.get('x-dwbot-trace-id');
  if (!response.ok) {
    participantDiagnostics.record('reader_request_failed', { trace_id });
    throw Object.assign(new Error(body.error || 'viewer_request_failed'), { status: response.status, responseBody: body });
  }
  const route = path.split('?', 1)[0];
  if (route === '/api/snapshot' || route === '/api/import-signed-update') participantDiagnostics.record('reader_snapshot_received', { trace_id });
  if (options.method === 'POST' && /restore|recovery/.test(path)) participantDiagnostics.record('reader_recovery_completed', { trace_id });
  if (options.method && ['/api/select-event', '/api/import-signed-update', '/api/logout', '/api/exchange', '/api/reader-restore-last-good', '/api/event-profiles', '/api/protocol-v1/pair', '/api/protocol-v1/disconnect'].some(route => path === route || path.startsWith(route + '/'))) wakeReader?.();
  return body;
}
async function importSignedUpdate(source) {
  participantDiagnostics.record('signed_update_import_started');
  if (!launchToken) { signedUpdateImportStatus.textContent = 'The local viewer session is missing. Close and reopen this viewer package.'; return; }
  if(!mayChangeReaderProfile())return;
  readerProfileOperationBusy=true;participantSessionGeneration++;
  try {
    const body = await api('/api/import-signed-update', { method: 'POST', body: JSON.stringify(source) });
    if (source.envelope) signedUpdateFile.value = '';
    if (source.compactText) signedUpdateText.value = '';
    updateReaderImportWarning();
    resetParticipantSession();
    currentEvent = body.snapshot.event.eventCode;
    document.querySelector('#viewer-code').value = '';
    access.hidden = false; dashboard.hidden = false; refreshButton.disabled = false; signoutButton.hidden = true;
    render(body.snapshot, body.lastRefreshedAt, body.stale, body.source, body.staleReason);
    participantDiagnostics.record('signed_update_import_succeeded');
    status('Showing the signed update saved on this computer.');
    signedUpdateImportStatus.textContent = `Verified update v${body.snapshot.sourceVersion} for ${currentEvent}, data as of ${safeDate(body.snapshot.dataAsOf)}.${body.updateSequence ? ' For a smaller Discord update, use base_sequence ' + body.updateSequence + ' with /reader-update.' : ''}`;
  } catch (error) {
    participantDiagnostics.record('signed_update_import_failed');
    signedUpdateImportStatus.textContent = ({
      signed_update_full_snapshot_required: 'This update needs a different starting version. Ask /reader-update for a full update by leaving base_sequence blank.',
      signed_update_stale: 'The Reader already has a newer update. Get the latest file from your organizer.',
      signed_update_sequence_conflict: 'Two updates use the same version. Ask your organizer for a new full update.',
      snapshot_cache_write_failed: 'The Reader could not save this update. Check that your disk has free space, then retry.',
    })[error.message] || 'The Reader could not verify this update. Check that it came from your organizer and matches the tournament.';
  } finally {readerProfileOperationBusy=false;wakeReader?.();}
}
document.querySelector('#import-signed-update-file')?.addEventListener('click', async () => {
  const file = signedUpdateFile?.files?.[0];
  if (!file || file.size > 300 * 1024) {
    signedUpdateFile.setAttribute('aria-invalid', 'true');
    signedUpdateImportStatus.textContent = 'Choose a signed JSON update file no larger than 300 KiB.';
    signedUpdateFile.focus();
    return;
  }
  try { const envelope = JSON.parse(await file.text()); await importSignedUpdate({ envelope }); }
  catch { signedUpdateFile.setAttribute('aria-invalid', 'true'); signedUpdateImportStatus.textContent = 'That file is unreadable. Download the signed JSON file again from Discord.'; }
});
document.querySelector('#import-signed-update-text')?.addEventListener('click', async () => {
  const compactText = signedUpdateText?.value?.trim() || '';
  if (!compactText || compactText.length > 1800) {
    signedUpdateText.setAttribute('aria-invalid', 'true');
    signedUpdateImportStatus.textContent = 'Paste the complete update text from Discord, or choose the signed JSON file.';
    signedUpdateText.focus();
    return;
  }
  await importSignedUpdate({ compactText });
});
for (const input of [signedUpdateFile, signedUpdateText]) {
  input.setAttribute('aria-describedby', 'signed-update-import-status');
  input.addEventListener('input', () => input.removeAttribute('aria-invalid'));
}
function safeDate(value) { const date = new Date(value); return Number.isNaN(date.valueOf()) ? 'Time unavailable' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date); }
function staleSnapshotStatus(reason) {
  const messages = {
    feed_snapshot_rollback: 'The organizer’s gateway returned an older tournament snapshot. Your last verified view is still shown. Try Refresh again or contact the Tournament Administrator if this continues.',
    feed_snapshot_version_conflict: 'The organizer’s gateway changed tournament data without advancing its version. Your last verified view is still shown. Contact the Tournament Administrator.',
    feed_snapshot_integrity_invalid: 'The organizer’s gateway failed its data integrity check. Your last verified view is still shown. Try Refresh again or contact the Tournament Administrator.',
    feed_snapshot_invalid: 'The organizer’s gateway sent information that did not match this event. Your last verified view is still shown. Contact the Tournament Administrator.',
      snapshot_signing_unavailable: 'The organizer could not sign a fresh tournament update. Your last verified view is still shown; try again later or contact the Tournament Administrator.',
      snapshot_cache_write_failed: 'The fresh update could not be saved for offline recovery. Your last verified view remains available; contact the Tournament Administrator if this continues.',
    viewer_not_connected: 'You are viewing the last verified tournament update saved on this computer. Connect to the organizer’s gateway or import a newer signed update shared in Discord.',
    feed_unavailable: 'The organizer connection is unavailable. You can keep using the last verified update. Refresh later or import a newer update from Discord.',
  };
  return messages[reason] || 'A new tournament update could not be verified. Your last saved scores are still shown; try Refresh again or contact the Tournament Administrator.';
}
function snapshotStatusMessage(stale, source, staleReason) {
  if (stale) return staleSnapshotStatus(staleReason);
  if (source === 'owner_local_gateway') return 'Showing the latest verified tournament data from the organizer’s read-only gateway. This view refreshes automatically while connected.';
  if (source === 'signed_package_snapshot') return 'Showing the signed starting snapshot included by the Tournament Administrator. Check Discord and import a newer signed update when one is posted.';
  return 'Tournament view is current with the latest signed update imported on this computer.';
}
let connectionMessage = '';
let renderedSnapshot = null;
let activeReaderProfile;
let wakeReader;
function showConnection(nextMessage = connectionMessage) {
  connectionMessage = nextMessage;
  const message = nextMessage && !navigator.onLine
    ? (renderedSnapshot ? 'Offline · Showing the last verified view' : 'Offline · Local Reader only')
    : nextMessage;
  if (connectionIndicator.textContent !== message) connectionIndicator.textContent = message;
  connectionIndicator.hidden = !message;
}
function render(snapshot, lastRefreshedAt, stale, source = null, staleReason = null, sessionActive = false, canUploadReplay = false) {
  const previousOccurrence = renderedSnapshot?.eventCode === snapshot.event.eventCode ? evidenceOccurrence.value : '';
  renderedSnapshot = { eventCode: snapshot.event.eventCode, sourceVersion: snapshot.sourceVersion, lastRefreshedAt, sessionActive, stale };
  const closed=snapshot.event.status==='closed';
  replayUploadAvailable = sessionActive && canUploadReplay && !closed;
  if(directInbox){
    const compose=directInbox.querySelector('form');
    for(const option of compose.elements.audience.options)option.disabled=closed&&option.value!=='appeal';
    if(closed && compose.elements.audience.value!=='appeal'){
      compose.reset();inboxRetry=undefined;compose.elements.audience.value='appeal';compose.elements.audience.onchange();
    }
  }
  replayUploadCard.hidden = !replayUploadAvailable;
  if(!replayUploadAvailable)firstScoreSend.disabled=true;
  const event = snapshot.event;
  if (readingMaterialsEvent !== event.eventCode) {
    readingMaterials.open = event.status !== 'active';
    readingMaterialsEvent = event.eventCode;
  } else if (readingMaterialsStatus !== 'active' && event.status === 'active') readingMaterials.open = false;
  readingMaterialsStatus = event.status;
  if (evidenceRecoveryEvent !== event.eventCode) {
    if (replayRecoveryStatus) replayRecoveryStatus.textContent = '';
    if (lastReplayReceipt?.eventCode && lastReplayReceipt.eventCode !== event.eventCode) {
      lastReplayReceipt = null;
      replayReceiptCard.hidden = true;
      copyReplayReceiptButton.hidden = true;
    }
    evidenceRecoveryEvent = event.eventCode;
    evidenceRestorePromise = restorePendingEvidence(event.eventCode);
  }
  const pages = new Set(snapshot.view.pageIds);
  const visibleStandingFields = new Set(visiblePublicStandingFields(snapshot.view));
  document.querySelectorAll('[data-view-page]').forEach((node) => { node.hidden = !pages.has(node.dataset.viewPage); });
  document.querySelectorAll('[data-view-pages]').forEach((node) => { node.hidden = !node.dataset.viewPages.split(/\s+/).some((page) => pages.has(page)); });
  document.querySelectorAll('[data-public-field]').forEach((node) => {
    const field = node.dataset.publicField;
    node.hidden = !visibleStandingFields.has(field);
  });
  document.querySelector('#event-name').textContent = event.name || 'Tournament';
  document.querySelector('#event-meta').textContent = [event.eventCode, event.status, event.timezone].filter(Boolean).join(' · ');
  const scoringGuide = document.querySelector('#reader-score-explanation');
  const policy = snapshot.view.evidenceRequirements;
  const metrics = new Set((policy?.scoreGames || policy?.occurrences || []).map(game => game.logScoreMetric));
  const names = ['damage', 'kills'].filter(metric => metrics.has(metric)).map(metric => metric === 'damage' ? 'damage dealt' : 'ships destroyed');
  scoringGuide.textContent = (names.length ? 'For the games identified in this update, the organizer collects ' + names.join(' and ') + '. ' : '') +
    'Check the event rules for which games count and how points are added. If a result looks wrong, keep its receipt and contact the organizer.';
  const roundLabels=new Map();
  for(const entry of snapshot.schedule||[]){
    const match=/^(?:Night|Round) (\d+) · (?:Game \d+ · )?(.+)$/.exec(entry.title||'');
    if(match && !/^Game \d+$/.test(match[2]) && entry.status!=='cancelled')roundLabels.set(Number(match[1]),match[2]);
  }
  if(roundLabels.size && snapshot.standings.some(row=>row.roundScores?.length))
    scoringGuide.textContent+=' '+[...roundLabels].map(([round,label])=>'Round '+round+' · '+label).join(' / ');
  document.querySelector('#data-as-of').textContent = `Data as of ${safeDate(snapshot.dataAsOf)}`;
  document.querySelector('#last-refresh').textContent = `Last refreshed ${safeDate(lastRefreshedAt)}`;
  const standingCount = document.querySelector('#standing-count');
  standingCount.hidden = visibleStandingFields.size === 0;
  standingCount.textContent = `${snapshot.standings.length} players`;
  const standings = document.querySelector('#standings'); standings.replaceChildren();
  for (const row of snapshot.standings) {
    const tr = document.createElement('tr');
    const columns = standingColumns(snapshot.view,row);
    for (const { value } of columns) {
      const td = document.createElement('td'); td.textContent = String(value); tr.append(td);
    }
    if (row.adjustmentNote && tr.lastElementChild) tr.lastElementChild.append(document.createElement('br'), document.createTextNode(row.adjustmentNote));
    standings.append(tr);
  }
  const tableWrap = document.querySelector('#standings-table-wrap');
  const noPublicResults = document.querySelector('#no-public-results');
  const hasPublishedColumns = visibleStandingFields.size > 0;
  tableWrap.hidden = !hasPublishedColumns || snapshot.standings.length === 0;
  noPublicResults.hidden = !tableWrap.hidden;
  noPublicResults.textContent = hasPublishedColumns ? 'No results have been published yet.' : 'The organizer has not selected standings details for publication.';
  const schedule = document.querySelector('#schedule'); schedule.replaceChildren();
  for (const item of snapshot.schedule) {
    const li = document.createElement('li'); const time = document.createElement('time');
    time.textContent = [item.startsAt ? safeDate(item.startsAt) : '', item.status || ''].filter(Boolean).join(' · ');
    const title = document.createElement('strong'); title.textContent = item.title || 'Scheduled event';
    li.append(time, title); if (item.description) { const description = document.createElement('div'); description.className = 'muted'; description.textContent = item.description; li.append(description); } schedule.append(li);
  }
  document.querySelector('#no-schedule').hidden = snapshot.schedule.length !== 0;
  const awards = Array.isArray(snapshot.awards) ? snapshot.awards : [];
  const awardList = document.querySelector('#public-awards'); awardList.replaceChildren();
  for (const award of awards) {
    const li = document.createElement('li'); const title = document.createElement('strong'); title.textContent = award.awardName;
    const details = document.createElement('div'); details.className = 'muted';
    details.textContent = [award.description, award.phase, award.scoringNight, award.scope?.replaceAll('_', ' '), award.status ? `Status: ${award.status}` : ''].filter(Boolean).join(' · ');
    li.append(title, details); awardList.append(li);
  }
  document.querySelector('#no-public-awards').hidden = awards.length !== 0;
  const evidence = snapshot.view.evidenceRequirements || null;
  const previousScope = currentEvidencePolicy?.scope;
  currentEvidencePolicy = evidence;
  if (previousScope && previousScope !== evidence?.scope && screenshotEvidenceFile.files?.length) {
    screenshotEvidenceFile.value = ''; screenshotEvidenceAck.checked = false; screenshotUploadId = null;
    screenshotEvidenceStatus.textContent = 'Evidence requirements changed. Select the screenshot again for the new policy.';
  }
  const selectedScoreGame = firstScoreGame.value;
  firstScoreGame.replaceChildren(new Option('Choose a game', ''));
  for (const game of availableScoreGames()) firstScoreGame.add(new Option(`Round ${game.roundNumber} · Game ${game.gameNumber}`, game.gameId));
  if (availableScoreGames().some((game) => game.gameId === selectedScoreGame)) firstScoreGame.value = selectedScoreGame;
  if(watchedGame && (!replayUploadAvailable||event.eventCode!==watchedGame.eventCode||
    firstScoreGame.value!==watchedGame.gameId||!availableScoreGames().some(game=>
      game.gameId===watchedGame.gameId&&game.logScoreMetric===watchedGame.metric))){
    stopBattleWatch();
    firstScoreStatus.textContent='Monitoring stopped because the game or scoring requirement changed.';
  }
  if (firstScoreDraft && (firstScoreDraft.eventCode !== event.eventCode || !availableScoreGames().some(game => game.gameId === firstScoreDraft.gameId && Object.hasOwn(firstScoreDraft.values, game.logScoreMetric)))) {
    clearFirstScoreDraft(); firstScoreStatus.textContent = 'The score requirement changed. Check the current game and local log before sending.';
  }
  evidenceOccurrence.replaceChildren();
  if (evidence?.scope === 'tournament_wide') evidenceOccurrence.add(new Option('Tournament-wide checklist', 'tournament_wide'));
  else if (evidence?.scope === 'per_occurrence_override') {
    evidenceOccurrence.add(new Option('Choose a scheduled game', ''));
    for (const occurrence of evidence.occurrences || []) evidenceOccurrence.add(new Option(`Round ${occurrence.roundNumber} · Game ${occurrence.gameNumber}`, occurrence.gameId));
    if (previousOccurrence && [...evidenceOccurrence.options].some(option => option.value === previousOccurrence)) evidenceOccurrence.value = previousOccurrence;
  }
  evidenceOccurrence.required = evidence?.scope === 'per_occurrence_override';
  renderReaderIdentifiers(event.eventCode, evidence?.occurrences ?? evidence?.scoreGames ?? [], snapshot.schedule);
  firstScoreSend.disabled=firstScoreBusy||!replayUploadAvailable||!firstScoreDraft||firstScoreDraft.eventCode!==event.eventCode||firstScoreDraft.gameId!==firstScoreGame.value;
  updateReaderVerification(lastRefreshedAt, stale, source);
  updateEvidencePolicyPresentation();
  access.hidden = false; dashboard.hidden = false; refreshButton.disabled = false;
  updateGatewaySessionControls(sessionActive);
  copyReplayInstructionsButton.disabled = !evidence;
  if (liveGatewayAvailable) void loadParticipantChatCapabilities();
  replayInstructions.value = `DWBOT battle evidence\nEvent: ${event.eventCode}\n\nSend a replay only when the event allows it. Enter required score values in the private score form when available. DWBOT does not accept full battle logs. Use the separate screenshot section for any screenshots required by your event.`;
  updateEvidencePolicyPresentation();
  if (stale) showConnection('Showing the last verified view · An update may be available');
  else if (sessionActive && source === 'owner_local_gateway') showConnection('Live · Synced with the organizer');
  else showConnection('Showing a signed tournament snapshot');
  status(snapshotStatusMessage(stale, source, staleReason), stale || source === 'signed_package_snapshot');
}
connectFeedButton?.addEventListener('click', () => {
  if (signoutButton.disabled) return;
  if (!liveGatewayAvailable || !eventProfileSelect?.value) return;
  form.hidden = false;
  access.hidden = false;
  selectReaderTab('settings');
  access.scrollIntoView({ block: 'start' });
  document.querySelector('#viewer-code')?.focus();
});
function updateEvidencePolicyPresentation() {
  const policy = currentEvidencePolicy;
  const items = evidenceItemsForOccurrence(policy, evidenceOccurrence.value);
  const validPolicy = Boolean(policy && ['tournament_wide', 'per_occurrence_override'].includes(policy.scope));
  evidenceChecklistItems.replaceChildren();
  for (const item of evidenceChecklistEntries(items)) {
    const li = document.createElement('li');
    li.textContent = `${item.label} — ${item.status}`;
    evidenceChecklistItems.append(li);
  }
  const hasOccurrence = validPolicy && (policy.scope !== 'per_occurrence_override' || Boolean(items));
  evidenceOccurrence.disabled = !validPolicy || policy.scope !== 'per_occurrence_override';
  evidenceChecklistScope.textContent = !validPolicy
    ? 'No event-specific evidence checklist is published for this viewer.'
    : policy.scope === 'tournament_wide'
      ? 'Applies across this tournament.'
      : hasOccurrence ? 'Applies to the selected scheduled game.' : 'Choose the scheduled game occurrence to see its evidence requirements.';
  const anyScreenshotChoice = !validPolicy ? false : policy.scope === 'per_occurrence_override'
    ? (policy.occurrences || []).some((item) => hasScreenshotEvidenceChoice(item.items))
    : hasScreenshotEvidenceChoice(policy?.items);
  screenshotEvidenceCard.hidden = !replayUploadAvailable || !anyScreenshotChoice || !items?.some(item => ['personal_score','team_score','detailed_report','credits_xp'].includes(item.id) && item.status === 'required');
  updateScreenshotCategoryOptions();
  const replayAllowed = allowsPairedReplayUpload(items);
  chooseReplayButton.disabled = !replayUploadAvailable || replayUploadInProgress || !replayAllowed;
  evidenceChecklistLimit.hidden = false;
  evidenceChecklistLimit.textContent = 'Only confirmed replays and required screenshots can be sent as files. Logs stay on your device.';
  const instructionBase = replayInstructions.value.split(evidenceInstructionsMarker)[0];
  replayInstructions.value = `${instructionBase}${evidenceInstructionsMarker}${buildEvidencePolicyInstructions(policy, evidenceOccurrence.value)}`;
}
function updateScreenshotCategoryOptions(){
  if(!currentEvidencePolicy||!['tournament_wide','per_occurrence_override'].includes(currentEvidencePolicy.scope)){
    for(const option of screenshotEvidenceKind.options)option.disabled=true;
    screenshotEvidenceSend.disabled=true;
    return;
  }
  const occurrence=currentEvidencePolicy.scope==='per_occurrence_override'
    ? (currentEvidencePolicy.occurrences||[]).find(item=>item.gameId===evidenceOccurrence.value)
    : null;
  const items=currentEvidencePolicy.scope==='tournament_wide'?currentEvidencePolicy.items:(occurrence?.items||[]);
  const byId=new Map(items.map(item=>[item.id,item]));
  for(const option of screenshotEvidenceKind.options){const item=byId.get(option.value);option.disabled=!item||item.status!=='required';option.textContent=({personal_score:'Personal Score',team_score:'Team Score (Base XP)',detailed_report:'Detailed Report',credits_xp:'Credits and XP (Credits, Ship XP, Free XP)'})[option.value]+(item?' — '+({required:'Required',optional:'Optional',not_collected:'Not collected'})[item.status]:' — unavailable');}
  const screenshotAllowed=items.some(item=>['personal_score','team_score','detailed_report','credits_xp'].includes(item.id)&&item.status==='required');
  screenshotEvidenceSend.disabled=screenshotUploadInProgress||!screenshotAllowed||(currentEvidencePolicy.scope==='per_occurrence_override'&&!occurrence);
}
async function loadParticipantChatCapabilities() {
  participantChatEnabled = false; participantChatSend.disabled = true;
  participantSupportEnabled = false; participantSupportSend.disabled = true;
  participantCorrectionEnabled = false; participantCorrectionSend.disabled = true;
  participantRewardEnabled = false; participantRewardSend.disabled = true;
  participantRewardCheck.disabled = true; participantRequiredRewardMetrics = new Set(); participantAllowedRewardMetrics = new Set();
  for (const [metric, input] of Object.entries(participantRewardInputs)) {
    input.required = false; input.disabled = true; input.hidden = true; input.value = '';
    const label = document.querySelector(`label[for="${input.id}"]`); if (label) label.hidden = true;
  }
  participantStatusEnabled = false; participantResultCheck.disabled = true;
  participantChatStatus.textContent = 'Checking participant chat availability…';
  participantSupportStatus.textContent = 'Checking private support availability…';
  participantCorrectionStatus.textContent = 'Checking correction availability…';
  participantRewardStatus.textContent = 'Checking manual value entry availability…';
  participantResultStatus.textContent = 'Checking private submission status availability…';
  try {
    const result = await api('/api/participant-operations/capabilities');
    if (result.readOnlyGateway === true) {
      for (const status of [participantChatStatus, participantSupportStatus, participantCorrectionStatus, participantRewardStatus, participantResultStatus]) {
        if (status) status.textContent = 'Use the enabled Reader controls for this tournament. Contact the organizer privately for unavailable actions.';
      }
      return;
    }
    participantChatEnabled = result.operations.includes('send-tournament-chat');
    participantSupportEnabled = result.operations.includes('submit-support-request');
    participantCorrectionEnabled = result.operations.includes('correct-own-submission-field');
    participantRewardEnabled = result.operations.includes('submit-manual-reward-values');
    participantStatusEnabled = result.operations.includes('get-my-submission-status');
    participantChatSend.disabled = !participantChatEnabled;
    participantChatStatus.textContent = participantChatEnabled
      ? 'Participant chat is available. Messages are sent to the public tournament-chat channel.'
      : 'Participant chat relay is not configured for this event. Use the normal Discord app.';
    participantSupportSend.disabled = !participantSupportEnabled;
    participantSupportStatus.textContent = participantSupportEnabled
      ? 'Private support requests are available. Only tournament administrators can read them.'
      : 'Private support relay is not configured for this event. Use the support route in the event rules.';
    participantCorrectionSend.disabled = !participantCorrectionEnabled;
    participantRewardSend.disabled = !participantRewardEnabled;
    participantRewardCheck.disabled = !participantStatusEnabled;
    participantResultCheck.disabled = !participantStatusEnabled;
    participantCorrectionStatus.textContent = participantCorrectionEnabled
      ? 'Correction requests are available for your own completed, reconciled submissions.'
      : 'Correction relay is not configured for this event. Use the private support route.';
    participantRewardStatus.textContent = participantRewardEnabled
      ? 'Manual value entry is available. Claims are saved separately and remain unverified until reviewed under the event rules.'
      : 'Manual value entry is not available. Use the event’s private support route.';
    participantResultStatus.textContent = participantStatusEnabled
      ? 'Private status lookup is available. It reads your latest owner-local submission result when requested.'
      : 'Private status lookup is not configured for this event. Use the published standings or private support route.';
  } catch {
    participantRewardCheck.disabled = true;
    participantChatStatus.textContent = 'Participant chat relay is unavailable. Use the normal Discord app.';
    participantSupportStatus.textContent = 'Private support relay is unavailable. Use the support route in the event rules.';
    participantCorrectionStatus.textContent = 'Correction relay is unavailable. Use the private support route in the event rules.';
    participantRewardStatus.textContent = 'Manual value entry is unavailable. Use the event’s private support route.';
    participantResultStatus.textContent = 'Private status lookup is unavailable. Use the published standings or private support route.';
  }
}
async function waitForParticipantOperation(requestId, expiresAt) {
  while (Date.now() < expiresAt) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const result = await api('/api/participant-operations/' + encodeURIComponent(requestId));
    if (result.status === 'completed' || result.status === 'cancelled') return result;
    if (result.status === 'declined') return result;
    if (!['waiting_for_owner', 'processing'].includes(result.status)) throw new Error('participant_operation_status_invalid');
  }
  throw new Error('participant_operation_expired');
}
participantChatForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const message = participantChatMessage.value.trim();
  if (!participantChatEnabled) return;
  if (!message || message.length > 500 || /[\u0000-\u001f\u007f]/.test(message) || /<@|@(?:everyone|here)\b/i.test(message)) {
    participantChatStatus.textContent = 'Enter one line of up to 500 characters. Mentions are not allowed.';
    return;
  }
  if (participantChatRetryEnvelope && participantChatRetryEnvelope.payload.message !== message) {
    participantChatStatus.textContent = 'The previous message result is unresolved. Retry the exact same message first, or check tournament chat before starting another one.';
    return;
  }
  participantChatSend.disabled = true;
  participantChatStatus.textContent = 'Sending your message request to the event owner’s DWBOT…';
  try {
    const envelope = participantChatRetryEnvelope || { operationId: 'send-tournament-chat', schemaVersion: 1, idempotencyKey: crypto.randomUUID(), payload: { message } };
    participantChatRetryEnvelope = envelope;
    persistParticipantDraft();
    const receipt = await api('/api/participant-operations', { method: 'POST', body: JSON.stringify(envelope) });
    participantChatRequestId = receipt.requestId; participantChatCancel.hidden = false;
    participantChatStatus.textContent = 'Waiting for the event owner’s DWBOT to confirm the Discord post…';
    const completed = await waitForParticipantOperation(receipt.requestId, receipt.expiresAt);
    if (completed.status === 'completed') {
      participantChatMessage.value = '';
      participantChatRetryEnvelope = null;
      persistParticipantDraft();
      participantChatStatus.textContent = 'DWBOT confirmed your message was posted to tournament chat.';
    } else if (completed.status === 'cancelled') {
      participantChatRetryEnvelope = null;
      persistParticipantDraft();
      participantChatStatus.textContent = 'The pending message was cancelled before the owner’s DWBOT began processing it.';
    } else {
      participantChatRetryEnvelope = null;
      persistParticipantDraft();
      participantChatStatus.textContent = 'DWBOT did not post the message. Use the normal Discord app or contact the Tournament Administrator.';
    }
  } catch (error) {
    participantChatStatus.textContent = error.message === 'participant_operation_expired'
      ? 'The owner confirmation timed out. Check tournament chat before retrying, or use the normal Discord app.'
      : 'The message could not be confirmed. Check tournament chat before retrying, or use the normal Discord app.';
  } finally {
    participantChatRequestId = null; participantChatCancel.hidden = true;
    participantChatSend.disabled = !participantChatEnabled;
  }
});
participantChatCancel.addEventListener('click', async () => {
  if (!participantChatRequestId) return;
  participantChatCancel.disabled = true;
  try {
    const result = await api('/api/participant-operations/' + encodeURIComponent(participantChatRequestId) + '/cancel', { method: 'POST', body: '{}' });
    if (result.cancelled) { participantChatRetryEnvelope = null; persistParticipantDraft(); }
    participantChatStatus.textContent = result.cancelled
      ? 'Cancellation confirmed. DWBOT will not post this pending message.'
      : 'DWBOT has already begun processing. Cancellation cannot be guaranteed; wait for the receipt or check tournament chat before retrying.';
  } catch {
    participantChatStatus.textContent = 'Cancellation could not be confirmed. Wait for the receipt and check tournament chat before retrying.';
  } finally { participantChatCancel.disabled = false; }
});
participantSupportForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const category = participantSupportCategory.value;
  const reference = participantSupportReference.value.trim();
  const message = participantSupportMessage.value.trim();
  if (!participantSupportEnabled) return;
  if (!['submission', 'score', 'schedule', 'rules', 'technical', 'other'].includes(category) || reference.length > 100 ||
      !message || message.length > 800 || /[\u0000-\u001f\u007f]/.test(reference + message) || /<@|@(?:everyone|here)\b/i.test(reference + message)) {
    participantSupportStatus.textContent = 'Check the category, optional reference, and message. Mentions are not allowed.';
    return;
  }
  const payload = { category, reference, message };
  if (participantSupportRetryEnvelope && JSON.stringify(participantSupportRetryEnvelope.payload) !== JSON.stringify(payload)) {
    participantSupportStatus.textContent = 'The previous request has an unresolved result. Retry the same request first, or contact the administrator through the event rules.';
    return;
  }
  participantSupportSend.disabled = true;
  participantSupportStatus.textContent = 'Sending your private request to the event owner’s DWBOT…';
  try {
    const envelope = participantSupportRetryEnvelope || { operationId: 'submit-support-request', schemaVersion: 1,
      idempotencyKey: crypto.randomUUID(), payload };
    participantSupportRetryEnvelope = envelope;
    persistParticipantDraft();
    const receipt = await api('/api/participant-operations', { method: 'POST', body: JSON.stringify(envelope) });
    participantSupportRequestId = receipt.requestId; participantSupportCancel.hidden = false;
    participantSupportStatus.textContent = 'Waiting for the event owner’s DWBOT to confirm private Discord delivery…';
    const completed = await waitForParticipantOperation(receipt.requestId, receipt.expiresAt);
    if (completed.status === 'completed') {
      participantSupportMessage.value = ''; participantSupportReference.value = ''; participantSupportRetryEnvelope = null; persistParticipantDraft();
      participantSupportStatus.textContent = 'Your private request was delivered to the tournament administrators.';
    } else if (completed.status === 'cancelled') {
      participantSupportRetryEnvelope = null;
      persistParticipantDraft();
      participantSupportStatus.textContent = 'The pending request was cancelled before the owner’s DWBOT began processing it.';
    } else {
      participantSupportRetryEnvelope = null;
      persistParticipantDraft();
      participantSupportStatus.textContent = 'DWBOT could not deliver the request. Use the support route in the event rules.';
    }
  } catch {
    participantSupportStatus.textContent = 'Delivery could not be confirmed. Check with the tournament administrators before retrying.';
  } finally {
    participantSupportRequestId = null; participantSupportCancel.hidden = true;
    participantSupportSend.disabled = !participantSupportEnabled;
  }
});
participantSupportCancel.addEventListener('click', async () => {
  if (!participantSupportRequestId) return;
  participantSupportCancel.disabled = true;
  try {
    const result = await api('/api/participant-operations/' + encodeURIComponent(participantSupportRequestId) + '/cancel', { method: 'POST', body: '{}' });
    if (result.cancelled) { participantSupportRetryEnvelope = null; persistParticipantDraft(); }
    participantSupportStatus.textContent = result.cancelled
      ? 'Cancellation confirmed. DWBOT will not send this pending request.'
      : 'DWBOT has already begun processing. Cancellation cannot be guaranteed; wait for the delivery receipt before retrying.';
  } catch {
    participantSupportStatus.textContent = 'Cancellation could not be confirmed. Wait for the receipt and contact the administrators through the event rules if needed.';
  } finally { participantSupportCancel.disabled = false; }
});
function renderActiveScoring(activeScoring) {
  participantActiveScoring.textContent = activeScoring
    ? `Scheduled scoring night ${activeScoring.scoringNightKey}: ${activeScoring.metricLabel} · ${activeScoring.formulaFamily.replaceAll('_',' ')} · scoring version ${activeScoring.formulaVersion}. This is the configured formula; your score is shown separately below.`
    : 'The organizer has not assigned this submission to a confirmed scoring night yet. Contact the Tournament Administrator if you believe this is incorrect.';
}
function renderParticipantStatus(value) {
  const submissionStates = {
    received: 'Received', queued: 'Queued for processing', processing: 'Processing', review_required: 'Waiting for review',
    completed: 'Completed', failed: 'Processing failed', cancelled: 'Cancelled',
  };
  const resultStates = {
    not_ready: 'Result is not ready yet', incomplete: 'Result is incomplete', conflicted: 'Result has conflicting fields',
    review_required: 'Result needs review', complete: 'Result is complete', corrected: 'Result includes a recorded correction',
  };
  participantResultDetails.hidden = false;
  participantResultSummary.textContent = `Submission ${submissionStates[value.submissionStatus] || 'Status unavailable'} · ${resultStates[value.resultStatus] || 'Result status unavailable'} · received ${safeDate(value.receivedAt)}`;
  renderActiveScoring(value.activeScoring);
  if (value.score?.status === 'current' && Number.isSafeInteger(value.score.totalMicrounits)) {
    participantResultScore.textContent = `Current stored score: ${formatScore(value.score.totalMicrounits)} · calculated ${safeDate(value.score.calculatedAt)}`;
  } else if (value.score?.status === 'needs_review') {
    participantResultScore.textContent = `Score is awaiting review. The last stored calculation was ${safeDate(value.score.calculatedAt)} and is not shown as current.`;
  } else {
    participantResultScore.textContent = 'No current score calculation is available yet.';
  }
  const labels = { result: 'Battle result', player: 'Player', map: 'Map', mode: 'Mode', battleStart: 'Battle start', credits: 'Credits', freeXp: 'Free XP', damage: 'Damage', xp: 'XP', kills: 'Kills' };
  participantResultFields.replaceChildren();
  for (const field of Array.isArray(value.fields) ? value.fields : []) {
    if (!labels[field.fieldName]) continue;
    const row = document.createElement('p');
    const name = document.createElement('strong'); name.textContent = `${labels[field.fieldName]}: `;
    const displayed = field.value === null || field.value === undefined ? 'Not available' : String(field.value);
    const state = field.reviewState === 'human_reviewed' ? 'Corrected' : field.reviewState === 'populated' ? 'Selected' : `Needs review (${field.reviewState})`;
    const valueNode = document.createElement('span'); valueNode.textContent = `${displayed} · ${state}`;
    row.append(name, valueNode); participantResultFields.append(row);
  }
}
function setManualRewardPolicy(requiredMetrics, allowedMetrics, definitions = []) {
  participantRequiredRewardMetrics = new Set(requiredMetrics);
  participantAllowedRewardMetrics = new Set(allowedMetrics);
  participantManualMetricDefinitions = Array.isArray(definitions) ? definitions : [];
  participantManualMetricFields.replaceChildren(); participantDynamicMetricInputs.clear();
  const labels = { credits: 'Credits', ship_xp: 'Ship XP', freeXp: 'Free XP', base_xp: 'Base XP' };
  for (const definition of participantManualMetricDefinitions) labels[definition.id] = definition.label;
  participantRewardAcknowledge.checked = false;
  participantRewardAcknowledge.disabled = false;
  for (const [metric, input] of Object.entries(participantRewardInputs)) {
    const allowed = participantAllowedRewardMetrics.has(metric);
    input.disabled = !allowed; input.hidden = !allowed;
    input.required = participantRequiredRewardMetrics.has(metric);
    const label = document.querySelector(`label[for="${input.id}"]`); if (label) label.hidden = !allowed;
  }
  for (const definition of participantManualMetricDefinitions) {
    if (Object.hasOwn(participantRewardInputs, definition.id)) continue;
    const group = document.createElement('fieldset'); group.className = 'manual-metric-field';
    const legend = document.createElement('legend'); legend.textContent = `${definition.label} (${definition.unit.replaceAll('_',' ')})`; group.append(legend);
    const required = participantRequiredRewardMetrics.has(definition.id);
    const makeInput = (suffix, labelText, min, step) => {
      const label = document.createElement('label');
      const input = document.createElement('input'); input.type = 'number'; input.min = String(min); input.step = String(step); input.inputMode = step === 1 ? 'numeric' : 'decimal';
      input.required = required; input.dataset.metricCode = definition.id; input.dataset.valuePart = suffix;
      label.textContent = labelText; label.append(input); group.append(label); return input;
    };
    if (definition.valueShape === 'pair') {
      const earned = makeInput('earned','Earned points',0,1); const total = makeInput('total','Total points',0,1);
      participantDynamicMetricInputs.set(definition.id,{definition,inputs:[earned,total]});
    } else {
      const min = definition.valueShape === 'signed_integer' ? -1000000000 : 0;
      const step = definition.valueShape === 'decimal' ? 0.01 : 1;
      const input = makeInput('value',definition.valueShape === 'decimal' ? 'Value' : 'Count or value',min,step);
      participantDynamicMetricInputs.set(definition.id,{definition,inputs:[input]});
    }
    participantManualMetricFields.append(group);
  }
  const requiredNames = [...participantRequiredRewardMetrics].map((metric) => labels[metric] || metric.replaceAll('_',' '));
  const unavailableNames = [...Object.keys(participantRewardInputs), ...participantManualMetricDefinitions.map((item)=>item.id)]
    .filter((metric) => !participantAllowedRewardMetrics.has(metric)).map((metric) => labels[metric] || metric.replaceAll('_',' '));
  const requiredText = requiredNames.length ? `Required values still missing: ${requiredNames.join(', ')}.` : 'No required manual value is missing.';
  const unavailableText = unavailableNames.length ? ` Not collected for this event: ${unavailableNames.join(', ')}.` : '';
  participantRewardRequirements.textContent = `${requiredText}${unavailableText} Optional allowed values may also be reported. Ship XP is separate from Base XP and Free XP, and is supplemental only; it never substitutes for a score field.`;
}
participantRewardSubmission.addEventListener('input', () => {
  participantActiveScoring.textContent = 'Check this submission to load its confirmed scoring night and formula.';
  participantRequiredRewardMetrics = new Set();
  participantAllowedRewardMetrics = new Set();
  participantManualMetricDefinitions = [];
  participantManualMetricFields.replaceChildren(); participantDynamicMetricInputs.clear();
  participantRewardAcknowledge.checked = false; participantRewardAcknowledge.disabled = true;
  for (const [metric, input] of Object.entries(participantRewardInputs)) {
    input.required = false; input.disabled = true; input.hidden = true; input.value = '';
    const label = document.querySelector(`label[for="${input.id}"]`); if (label) label.hidden = true;
  }
  participantRewardRequirements.textContent = 'Check this submission to load the host-required values that remain missing.';
});
participantResultSubmission.addEventListener('input', () => {
  participantResultDetails.hidden = true;
  participantResultSummary.textContent = ''; participantResultScore.textContent = ''; participantResultFields.replaceChildren();
  participantActiveScoring.textContent = 'Check this submission to load its confirmed scoring night and formula.';
});
participantRewardCheck.addEventListener('click', async () => {
  const submissionId = participantRewardSubmission.value.trim();
  const eventCode = currentEvent;
  localScoreContext = null;
  if (!participantStatusEnabled || !/^[A-Za-z0-9_-]{1,80}$/.test(submissionId)) {
    participantRewardStatus.textContent = 'Enter the submission reference from your DWBOT replay receipt.';
    return;
  }
  participantRewardCheck.disabled = true;
  participantRewardStatus.textContent = 'Checking your current result against the host’s required score fields…';
  try {
    const envelope = { operationId: 'get-my-submission-status', schemaVersion: 1, idempotencyKey: crypto.randomUUID(), payload: { submissionId } };
    const receipt = await api('/api/participant-operations', { method: 'POST', body: JSON.stringify(envelope) });
    const completed = await waitForParticipantOperation(receipt.requestId, receipt.expiresAt);
    if (completed.status !== 'completed' || !completed.result) throw new Error('claim_requirements_unavailable');
    if (eventCode !== currentEvent || submissionId !== participantRewardSubmission.value.trim()) return;
    localScoreContext = { submissionId, eventCode, metric: completed.result.activeScoring?.metricCode };
    renderActiveScoring(completed.result.activeScoring);
    setManualRewardPolicy(completed.result.requiredManualMetrics || [], completed.result.allowedManualMetrics || [], completed.result.manualMetricDefinitions || []);
    participantRewardStatus.textContent = 'The host-required values are ready. Enter the values shown on your game screens, then review the form before sending. An administrator will review your entries.';
  } catch {
    participantActiveScoring.textContent = 'The scoring night could not be confirmed for this submission. Contact the Tournament Administrator.';
    participantRewardRequirements.textContent = 'The current host requirements could not be checked. Contact the Tournament Administrator before submitting values.';
    participantRewardStatus.textContent = 'Requirements could not be confirmed for this submission.';
  } finally { participantRewardCheck.disabled = !participantStatusEnabled; }
});
participantResultForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submissionId = participantResultSubmission.value.trim();
  if (!participantStatusEnabled || !/^[A-Za-z0-9_-]{1,80}$/.test(submissionId)) {
    participantResultStatus.textContent = 'Enter the submission reference from your DWBOT replay receipt.';
    return;
  }
  participantResultCheck.disabled = true; participantResultDetails.hidden = true;
  participantActiveScoring.textContent = 'Checking the confirmed scoring night and formula…';
  participantResultStatus.textContent = 'Requesting your current status privately from the event owner’s DWBOT…';
  try {
    const envelope = { operationId: 'get-my-submission-status', schemaVersion: 1, idempotencyKey: crypto.randomUUID(), payload: { submissionId } };
    const receipt = await api('/api/participant-operations', { method: 'POST', body: JSON.stringify(envelope) });
    const completed = await waitForParticipantOperation(receipt.requestId, receipt.expiresAt);
    if (completed.status === 'completed' && completed.result) {
      renderParticipantStatus(completed.result);
      participantResultStatus.textContent = 'Your private submission status is current as returned by the event owner’s DWBOT.';
    } else if (completed.status === 'declined' && completed.result?.reasonCode === 'not_authorized') {
      participantResultStatus.textContent = 'That submission could not be found in your active event results. Check the reference or use private support.';
    } else {
      participantResultStatus.textContent = 'DWBOT could not retrieve this submission status. Use the published standings or private support route.';
    }
  } catch (error) {
    participantResultStatus.textContent = error.message === 'participant_operation_expired'
      ? 'The owner’s DWBOT did not respond before the lookup expired. Try again or use private support.'
      : 'The private lookup could not be confirmed. Try again or use private support.';
  } finally { participantResultCheck.disabled = !participantStatusEnabled; }
});
participantRewardForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submissionId = participantRewardSubmission.value.trim();
  const reason = participantRewardReason.value.trim();
  const values = {};
  for (const [metric, input] of Object.entries(participantRewardInputs)) {
    if (!participantAllowedRewardMetrics.has(metric)) continue;
    const raw = input.value.trim();
    if (!raw) continue;
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
      participantRewardStatus.textContent = 'Enter a non-negative whole number for each value, or leave that value blank.';
      return;
    }
    values[metric] = Number(raw);
  }
  for (const [metric, entry] of participantDynamicMetricInputs) {
    if (!participantAllowedRewardMetrics.has(metric)) continue;
    const raw = entry.inputs.map((input) => input.value.trim());
    if (entry.definition.valueShape === 'pair') {
      if (raw.every((part) => !part)) continue;
      if (raw.some((part) => !/^\d+$/.test(part)) || raw.some((part) => !Number.isSafeInteger(Number(part)))) {
        participantRewardStatus.textContent = `Enter both whole-number components for ${entry.definition.label}.`;
        return;
      }
      const value = { earned: Number(raw[0]), total: Number(raw[1]) };
      if (value.earned > value.total) { participantRewardStatus.textContent = `${entry.definition.label}: earned points cannot exceed total points.`; return; }
      values[metric] = value;
      continue;
    }
    if (!raw[0]) continue;
    const pattern = entry.definition.valueShape === 'signed_integer' ? /^-?\d+$/ : entry.definition.valueShape === 'decimal' ? /^\d+(?:\.\d+)?$/ : /^\d+$/;
    const number = Number(raw[0]);
    if (!pattern.test(raw[0]) || !Number.isFinite(number) || (entry.definition.valueShape !== 'signed_integer' && number < 0) ||
        (entry.definition.valueShape !== 'decimal' && !Number.isSafeInteger(number))) {
      participantRewardStatus.textContent = `Enter a valid ${entry.definition.valueShape === 'decimal' ? 'decimal' : 'whole-number'} value for ${entry.definition.label}.`;
      return;
    }
    values[metric] = number;
  }
  if (!participantRewardEnabled || participantRewardAcknowledge.disabled || !participantRewardAcknowledge.checked || !/^[A-Za-z0-9_-]{1,100}$/.test(submissionId) || Object.keys(values).length === 0 ||
      !reason || reason.length > 500 || /[\u0000-\u001f\u007f]/.test(reason) || /<@|@(?:everyone|here)\b/i.test(reason)) {
    participantRewardStatus.textContent = !participantRewardAcknowledge.checked
      ? 'Review the displayed candidates and required fields, then confirm before sending values.'
      : 'Enter your submission reference, at least one value, and a short explanation. Mentions are not allowed.';
    return;
  }
  if ([...participantRequiredRewardMetrics].some((metric) => !Object.hasOwn(values, metric))) {
    participantRewardStatus.textContent = 'Enter every value marked as required by the host before sending.';
    return;
  }
  const payload = { submissionId, values, reason, sourceReviewAcknowledged: true };
  if (participantRewardRetryEnvelope && JSON.stringify(participantRewardRetryEnvelope.payload) !== JSON.stringify(payload)) {
    participantRewardStatus.textContent = 'The previous result is unresolved. Retry the exact same values first, or use private support.';
    return;
  }
  participantRewardSend.disabled = true;
  participantRewardStatus.textContent = 'Sending your values to the event owner’s DWBOT…';
  try {
    const envelope = participantRewardRetryEnvelope || { operationId: 'submit-manual-reward-values', schemaVersion: 1,
      idempotencyKey: crypto.randomUUID(), payload };
    participantRewardRetryEnvelope = envelope;
    persistParticipantDraft();
    const receipt = await api('/api/participant-operations', { method: 'POST', body: JSON.stringify(envelope) });
    participantRewardRequestId = receipt.requestId; participantRewardCancel.hidden = false;
    participantRewardStatus.textContent = 'Waiting for the owner’s DWBOT to save your participant-entered claims…';
    const completed = await waitForParticipantOperation(receipt.requestId, receipt.expiresAt);
    if (completed.status === 'completed' && completed.result?.claimsRecorded === true && completed.result.valuesRemainUnverified === true) {
      participantRewardRetryEnvelope = null;
      for (const input of Object.values(participantRewardInputs)) input.value = '';
      for (const entry of participantDynamicMetricInputs.values()) for (const input of entry.inputs) input.value = '';
      participantRewardReason.value = '';
      participantRewardAcknowledge.checked = false;
      persistParticipantDraft();
      participantRewardStatus.textContent = 'Saved as unverified participant-entered claims. Required screenshots, if any, remain separate and still need submission.';
    } else if (completed.status === 'cancelled') {
      participantRewardRetryEnvelope = null;
      persistParticipantDraft();
      participantRewardStatus.textContent = 'The pending request was cancelled before DWBOT saved the claims.';
    } else {
      participantRewardRetryEnvelope = null;
      persistParticipantDraft();
      participantRewardStatus.textContent = completed.result?.reasonCode === 'not_authorized'
        ? 'That submission reference is not available to your participant account.'
        : 'DWBOT could not save these values. Check the submission reference or use private support.';
    }
  } catch (error) {
    participantRewardStatus.textContent = error.message === 'participant_operation_expired'
      ? 'The owner confirmation timed out. Retry the same values or contact the Tournament Administrator.'
      : 'The claims could not be confirmed. Retry the same values or contact the Tournament Administrator.';
  } finally {
    participantRewardRequestId = null; participantRewardCancel.hidden = true;
    participantRewardSend.disabled = !participantRewardEnabled;
  }
});
participantRewardCancel.addEventListener('click', async () => {
  if (!participantRewardRequestId) return;
  participantRewardCancel.disabled = true;
  try {
    const result = await api('/api/participant-operations/' + encodeURIComponent(participantRewardRequestId) + '/cancel', { method: 'POST', body: '{}' });
    if (result.cancelled) { participantRewardRetryEnvelope = null; persistParticipantDraft(); }
    participantRewardStatus.textContent = result.cancelled
      ? 'Cancellation confirmed. DWBOT will not save this pending claim request.'
      : 'DWBOT has already begun processing. Cancellation cannot be guaranteed; wait for the receipt before retrying.';
  } catch { participantRewardStatus.textContent = 'Cancellation could not be confirmed. Wait for the receipt before retrying.'; }
  finally { participantRewardCancel.disabled = false; }
});
participantCorrectionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submissionId = participantCorrectionSubmission.value.trim();
  const fieldName = participantCorrectionField.value;
  const rawValue = participantCorrectionValue.value.trim();
  const reason = participantCorrectionReason.value.trim();
  if (!participantCorrectionEnabled) return;
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(submissionId) || reason.length < 1 || reason.length > 500 ||
      /[\u0000-\u001f\u007f]/.test(reason) || /<@|@(?:everyone|here)\b/i.test(reason)) {
    participantCorrectionStatus.textContent = 'Enter your submission reference and a short reason. Mentions are not allowed.';
    return;
  }
  const numericFields = new Set(['credits', 'freeXp', 'damage', 'xp', 'kills']);
  let correctedValue = rawValue;
  if (numericFields.has(fieldName)) {
    if (!/^\d+$/.test(rawValue) || !Number.isSafeInteger(Number(rawValue))) {
      participantCorrectionStatus.textContent = 'Enter a whole-number value for credits, free XP, damage, XP, or kills.';
      return;
    }
    correctedValue = Number(rawValue);
  } else if (!rawValue || rawValue.length > 500 || /[\u0000-\u001f\u007f]/.test(rawValue) || /<@|@(?:everyone|here)\b/i.test(rawValue)) {
    participantCorrectionStatus.textContent = 'Enter a valid field value without control characters or mentions.';
    return;
  }
  const payload = { submissionId, fieldName, correctedValue, reason };
  if (participantCorrectionRetryEnvelope && JSON.stringify(participantCorrectionRetryEnvelope.payload) !== JSON.stringify(payload)) {
    participantCorrectionStatus.textContent = 'The previous result is unresolved. Retry the exact same correction first, or use private support.';
    return;
  }
  participantCorrectionSend.disabled = true;
  participantCorrectionStatus.textContent = 'Sending your correction request to the event owner’s DWBOT…';
  try {
    const envelope = participantCorrectionRetryEnvelope || {
      operationId: 'correct-own-submission-field', schemaVersion: 1, idempotencyKey: crypto.randomUUID(), payload,
    };
    participantCorrectionRetryEnvelope = envelope;
    persistParticipantDraft();
    const receipt = await api('/api/participant-operations', { method: 'POST', body: JSON.stringify(envelope) });
    participantCorrectionRequestId = receipt.requestId; participantCorrectionCancel.hidden = false;
    participantCorrectionStatus.textContent = 'Waiting for the owner’s DWBOT to verify and record the correction…';
    const completed = await waitForParticipantOperation(receipt.requestId, receipt.expiresAt);
    if (completed.status === 'completed' && completed.result?.correctionRecorded === true) {
      participantCorrectionRetryEnvelope = null;
      participantCorrectionSubmission.value = ''; participantCorrectionValue.value = ''; participantCorrectionReason.value = '';
      persistParticipantDraft();
      participantCorrectionStatus.textContent = 'DWBOT recorded your correction and kept the original evidence. Published standings may need administrator scoring review and refresh before they reflect the change.';
    } else if (completed.status === 'cancelled') {
      participantCorrectionRetryEnvelope = null;
      persistParticipantDraft();
      participantCorrectionStatus.textContent = 'The pending correction was cancelled before the owner’s DWBOT began processing it.';
    } else {
      participantCorrectionRetryEnvelope = null;
      persistParticipantDraft();
      participantCorrectionStatus.textContent = 'DWBOT could not apply the correction. The submission may not be yours or may not have a completed reconciled result. Contact the Tournament Administrator through private support.';
    }
  } catch (error) {
    participantCorrectionStatus.textContent = error.message === 'participant_operation_expired'
      ? 'The owner confirmation timed out. Retry the same correction or contact the Tournament Administrator through private support.'
      : 'The correction could not be confirmed. Retry the same correction or contact the Tournament Administrator through private support.';
  } finally {
    participantCorrectionRequestId = null; participantCorrectionCancel.hidden = true;
    participantCorrectionSend.disabled = !participantCorrectionEnabled;
  }
});
participantCorrectionCancel.addEventListener('click', async () => {
  if (!participantCorrectionRequestId) return;
  participantCorrectionCancel.disabled = true;
  try {
    const result = await api('/api/participant-operations/' + encodeURIComponent(participantCorrectionRequestId) + '/cancel', { method: 'POST', body: '{}' });
    if (result.cancelled) { participantCorrectionRetryEnvelope = null; persistParticipantDraft(); }
    participantCorrectionStatus.textContent = result.cancelled
      ? 'Cancellation confirmed. DWBOT will not record this pending correction.'
      : 'DWBOT has already begun processing. Cancellation cannot be guaranteed; wait for the receipt before retrying.';
  } catch {
    participantCorrectionStatus.textContent = 'Cancellation could not be confirmed. Wait for the receipt before retrying.';
  } finally { participantCorrectionCancel.disabled = false; }
});
async function copyText(value) {
  try { await navigator.clipboard.writeText(value); return true; }
  catch {
    replayInstructions.value = value; replayInstructions.hidden = false;
    replayInstructions.focus(); replayInstructions.select();
    return document.execCommand('copy');
  }
}
copyReplayInstructionsButton.addEventListener('click', async () => {
  const copied = await copyText(replayInstructions.value);
  replayStatus.textContent = copied ? 'Battle evidence instructions copied. An allowed replay is sent with the button above.' : 'Select and copy the instructions shown below.';
});
copyReplayReceiptButton.addEventListener('click', async () => {
  if (!lastReplayReceipt) return;
  if (lastReplayReceipt.status === 'score_received') {
    const scores = Object.entries(lastReplayReceipt.scoreMetrics)
      .map(([metric, value]) => `${metric === 'kills' ? 'Kills' : 'Damage'}: ${value}`).join('\n');
    const copied = await copyText([
      'DWBOT score submission receipt', `Event: ${lastReplayReceipt.eventCode}`,
      `Game: ${lastReplayReceipt.gameId}`, `Reference: ${lastReplayReceipt.submissionId}`,
      scores, 'Received for review.',
    ].join('\n'));
    replayStatus.textContent = copied ? 'Score receipt copied.' : 'Could not copy the score receipt.';
    return;
  }
  const hashes = lastReplayReceipt.sha256 ? `Replay SHA-256: ${lastReplayReceipt.sha256}` : '';
  const receiptText = `DWBOT replay submission receipt\nEvent: ${currentEvent}\nTrace ID: ${lastReplayReceipt.submissionId}\nStatus: Sent to DWBOT for local processing\nRound: ${lastReplayReceipt.gameId || 'Not linked to a scheduled game'}\nReceived (UTC): ${lastReplayReceipt.receivedAt}\n${hashes}\n\nThe event owner’s DWBOT installation will verify player identity and process the replay. Check the published tournament standings for approved results.`;
  const copied = await copyText(receiptText);
  replayStatus.textContent = copied ? 'Submission receipt copied.' : 'Select and copy the receipt text shown below.';
});
function activeBattleEvidenceItems() { return evidenceItemsForOccurrence(currentEvidencePolicy, evidenceOccurrence.value); }
function battleEvidenceStatuses(items) {
  return Object.fromEntries(['replay', 'python_log'].map((id) => [id, items?.find((item) => item?.id === id)?.status || 'not_collected']));
}
function chooseOneFile(input) {
  return new Promise((resolve) => {
    input.value = '';
    input.addEventListener('change', () => resolve(input.files?.[0] || null), { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });
}
async function selectFilesManually(items) {
  const statuses = battleEvidenceStatuses(items);
  let replay = null;
  if (['required', 'optional'].includes(statuses.replay)) {
    replay = await chooseOneFile(replayFileInput);
    if (!replay && statuses.replay === 'required') throw new Error('required_replay_missing');
  }
  return { replay };
}
async function sendReplay(replayFile, retry = null) {
  if (retry && retry.eventCode !== currentEvent) return;
  if (replayUploadInProgress) return;
  const items = activeBattleEvidenceItems();
  const statuses = battleEvidenceStatuses(items);
  if (replayFile && !['required', 'optional'].includes(statuses.replay)) { replayStatus.textContent = 'The selected event checklist does not collect a replay file.'; updateEvidencePolicyPresentation(); return; }
  if (!replayFile && statuses.replay === 'required') { replayStatus.textContent = 'The event checklist requires a replay file.'; updateEvidencePolicyPresentation(); return; }
  if (!replayFile) { replayStatus.textContent = 'Choose an allowed replay file before sending.'; updateEvidencePolicyPresentation(); return; }
  if (replayFile && (!replayFile.name.toLowerCase().endsWith('.wowsreplay') || replayFile.size < 5 || replayFile.size > 64 * 1024 * 1024)) {
    replayStatus.textContent = 'Choose a valid .wowsreplay file within the 64 MiB upload limit.'; updateEvidencePolicyPresentation(); return;
  }
  const gameId=currentEvidencePolicy?.scope==='per_occurrence_override'?evidenceOccurrence.value:null;
  if(currentEvidencePolicy?.scope==='per_occurrence_override'&&!gameId){replayStatus.textContent='Choose a scheduled game occurrence first.';updateEvidencePolicyPresentation();return;}
  if (retry && (retry.gameId ?? null) !== gameId) {
    replayStatus.textContent = retry.gameId
      ? 'These saved files belong to another scheduled game. Select that game before retrying.'
      : 'These saved files were submitted without a game assignment. Check with the Tournament Administrator before sending them again.';
    updateEvidencePolicyPresentation();
    return;
  }
  const submissionEvent = currentEvent;
  const signature = new Uint8Array(await replayFile.slice(0,4).arrayBuffer());
  if (replayUploadInProgress || currentEvent !== submissionEvent ||
      !['required','optional'].includes(battleEvidenceStatuses(activeBattleEvidenceItems()).replay) ||
      (currentEvidencePolicy?.scope === 'per_occurrence_override' ? evidenceOccurrence.value : null) !== gameId) return;
  if (signature.length !== 4 || ![18,50,52,17].every((byte,i) => signature[i] === byte)) {
    replayStatus.textContent = 'The selected file does not have a World of Warships replay header.';
    return;
  }
  if (!retry && !window.confirm('Send the complete replay ' + replayFile.name + ' (' + replayFile.size + ' bytes) to the organizer for parsing and allow retries? It can include player names and battle details. No python.log will be sent.')) return;
  const submissionId = retry?.submissionId || crypto.randomUUID();
  if (evidenceAutoRetryBackoff?.submissionId === submissionId &&
      performance.now() < evidenceAutoRetryBackoff.serverRetryAt) {
    replayStatus.textContent = 'The upload service asked you to wait. Try again shortly.';
    return;
  }
  const keepForRecovery = saveEvidenceForRecovery?.checked === true;
  const pendingQueue = await loadPendingEvidenceQueue(submissionEvent);
  const existingPending = retry ? pendingQueue.find((item) => item.submissionId === submissionId) || null : pendingQueue[0] || null;
  if (currentEvent !== submissionEvent) return;
  if (retry && existingPending?.held === true) {
    showSavedEvidenceControls(true, { canRetry: false });
    replayStatus.textContent = 'This saved upload needs review. Check with the Tournament Administrator before choosing the files again.';
    return;
  }
  if (retry && existingPending?.submissionId !== submissionId) {
    if (selectedGameFiles === retry) {
      selectedGameFiles = null;
      showSavedEvidenceControls(false);
    }
    replayStatus.textContent = 'This saved upload is no longer available in this browser. Check for a receipt before choosing the files again.';
    return;
  }
  if (retry && pendingQueue[0]?.submissionId !== submissionId) {
    replayStatus.textContent = 'Saved uploads are sent in order. Finish or delete the earlier saved upload before retrying this one.';
    return;
  }
  if (!retry && pendingQueue.length && !keepForRecovery) {
    participantDraftNotice.textContent = 'Earlier saved uploads must finish or be deleted before another upload can be sent.';
    replayStatus.textContent = 'A saved upload is waiting. Retry it or opt in to save this upload behind it.';
    return;
  }
  if (existingPending?.submissionId === submissionId && Date.now() < existingPending.retryNotBefore) {
    replayStatus.textContent = 'The upload service asked you to wait. Try again shortly.';
    return;
  }
  if (keepForRecovery) {
    // The user has requested delivery. Persist that intent with the files before preparing the upload.
    const stored = await savePendingEvidence(submissionEvent, { replay: replayFile, submissionId, gameId, queued: true });
    if (currentEvent !== submissionEvent) return;
    participantDiagnostics.record(stored ? 'evidence_saved_local' : 'evidence_retry_failed');
    if (!stored) {
      participantDraftNotice.textContent = 'This browser could not save the selected files. Nothing was sent. Keep the original files and free browser storage before trying again.';
      replayStatus.textContent = 'The files could not be saved for recovery, so the upload was not started.';
      return;
    }
    participantDiagnostics.record('evidence_outbox_queued');
    evidenceTabSync.publish(submissionEvent, 'pending');
    const currentQueue = await loadPendingEvidenceQueue(submissionEvent);
    if (currentEvent !== submissionEvent) return;
    const queueHead = currentQueue[0];
    if (!queueHead || queueHead.submissionId !== submissionId) {
      if (queueHead) await restorePendingEvidence(submissionEvent, queueHead);
      const waitingOnHeldItem = queueHead?.held === true;
      participantDraftNotice.textContent = waitingOnHeldItem
        ? 'This upload is saved behind an earlier submission that needs review. Delete or resolve the earlier saved item before delivery can continue.'
        : 'This upload is saved in order behind an earlier submission. DWBOT will send saved uploads one at a time.';
      replayStatus.textContent = waitingOnHeldItem
        ? 'An earlier saved upload needs review before this one can be sent.'
        : 'This upload is queued behind an earlier saved upload.';
      if (!waitingOnHeldItem) setTimeout(() => { void drainQueuedEvidence(); }, 0);
      return;
    }
    selectedGameFiles = { ...queueHead };
    showSavedEvidenceControls(true, { canRetry: queueHead.held !== true });
  }
  replayUploadInProgress = true;
  updateEvidenceCloseWarning();
  chooseReplayButton.disabled = true;
  if (retrySavedEvidenceButton) retrySavedEvidenceButton.disabled = true;
  if (clearSavedEvidenceButton) clearSavedEvidenceButton.disabled = true;
  chooseReplayButton.disabled = true; copyReplayReceiptButton.hidden = true;
  replayStatus.textContent = `Sending ${replayFile.name} to the private DWBOT intake…`;
  try {
    const packageBytes = buildReplayUpload(replayFile, null, null, gameId);
    if (currentEvent !== submissionEvent) return;
    const response = await fetch('/api/replay-submissions', {
      method: 'POST', cache: 'no-store', body: packageBytes, signal: AbortSignal.timeout(155_000),
      headers: { 'content-type': 'application/vnd.dwbot.replay-package', 'x-dwbot-confirm-replay':'yes', 'x-dwbot-viewer-launch-token': launchToken,
        'x-dwbot-event-code': submissionEvent, 'x-dwbot-idempotency-key': submissionId,
        ...(retry ? {'x-dwbot-retry':'yes'} : {}),
        ...(keepForRecovery || retry ? { 'x-dwbot-recovery-consent': 'true' } : {}), ...(gameId?{'x-dwbot-occurrence-id':gameId}:{}) },
    });
    let body = {}; try { body = await response.json(); } catch {}
    const retryAfter = response.headers.get('retry-after');
    if (response.status === 429 && /^\d{1,9}$/.test(retryAfter || '')) {
      const serverRetryAt = performance.now() + Number(retryAfter) * 1000;
      const prior = evidenceAutoRetryBackoff?.submissionId === submissionId ? evidenceAutoRetryBackoff : null;
      evidenceAutoRetryBackoff = { submissionId, delayMs: prior?.delayMs ?? 1000, nextAttemptAt: serverRetryAt, serverRetryAt };
      if (await markPendingEvidenceQueued(submissionEvent, submissionId, { retryNotBefore: Date.now() + Number(retryAfter) * 1000 })) {
        evidenceTabSync.publish(submissionEvent, 'pending');
      }
    }
    if (!response.ok) throw Object.assign(new Error(body.error || 'replay_upload_failed'), { status: response.status });
    if (body?.status !== 'replay_received' || body.submissionId !== submissionId) throw new Error('replay_upload_receipt_invalid');
    replayRecordIds.set(submissionEvent + ':' + gameId, body.recordId);
    participantDiagnostics.record('evidence_retry_succeeded');
    const storedPending = await loadPendingEvidence(submissionEvent, { submissionId });
    const recoveryStored = storedPending?.submissionId === submissionId;
    const cleared = recoveryStored ? await clearPendingEvidence(submissionEvent, { submissionId }) : true;
    if (cleared) evidenceTabSync.publish(submissionEvent, 'cleared');
    if (currentEvent !== submissionEvent) return;
    const remainingQueue = cleared ? await loadPendingEvidenceQueue(submissionEvent) : [];
    if (cleared && selectedGameFiles?.submissionId === submissionId) selectedGameFiles = null;
    if (remainingQueue.length && (!selectedGameFiles || selectedGameFiles.eventCode === submissionEvent)) {
      await restorePendingEvidence(submissionEvent, remainingQueue[0]);
      if (participantDraftNotice && currentEvent === submissionEvent) {
        participantDraftNotice.textContent = `${remainingQueue.length} saved upload${remainingQueue.length === 1 ? '' : 's'} remain and will be sent in order.`;
      }
    } else if (!remainingQueue.length && selectedGameFiles?.eventCode === submissionEvent) {
      selectedGameFiles = null;
      showSavedEvidenceControls(false);
    } else showSavedEvidenceControls(recoveryStored && !cleared);
    if (cleared && !remainingQueue.length && currentEvent === submissionEvent && participantDraftNotice) {
      participantDraftNotice.textContent = '';
    }
    if (!cleared && participantDraftNotice) participantDraftNotice.textContent = 'The upload was accepted, but this browser could not delete its saved copy. Use Delete saved files; another retry uses the same request ID.';
    lastReplayReceipt = { ...body, eventCode: submissionEvent, gameId, filename: replayFile.name };
    replayReceiptTrace.textContent = lastReplayReceipt.submissionId;
    replayReceiptTime.dateTime = lastReplayReceipt.receivedAt;
    replayReceiptTime.textContent = lastReplayReceipt.receivedAt;
    replayReceiptRound.textContent = gameId || 'Not linked to a scheduled game';
    replayReceiptHashes.replaceChildren();
    for (const [label, hash] of [['Replay SHA-256', body.sha256]]) {
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/i.test(hash)) continue;
      const line = document.createElement('span'); line.textContent = `${label}: ${hash}`;
      replayReceiptHashes.append(line, document.createElement('br'));
    }
    replayReceiptCard.hidden = false;
    participantResultSubmission.value = body.submissionId;
    replayStatus.textContent = 'The organizer received your complete replay. Follow the event checklist for any additional evidence.';
    copyReplayReceiptButton.hidden = false;
    if (cleared && remainingQueue.length) setTimeout(() => { void drainQueuedEvidence(); }, 0);
  } catch (error) {
    participantDiagnostics.record('evidence_retry_failed', { errorName: error?.name });
    const filesRejected = [400, 413, 415, 422].includes(error.status);
    if (error.message === 'read_only_gateway' || error.status === 409 || filesRejected) {
      if (await markPendingEvidenceQueued(submissionEvent, submissionId, { queued: false, hold: true })) {
        evidenceTabSync.publish(submissionEvent, 'pending');
      }
      if (currentEvent !== submissionEvent) return;
      if (selectedGameFiles?.submissionId === submissionId) selectedGameFiles.queued = false;
      showSavedEvidenceControls(Boolean(selectedGameFiles), { canRetry: false });
      if (participantDraftNotice && selectedGameFiles) participantDraftNotice.textContent = 'Your saved files are still in this browser profile. You can delete the local copy here.';
      replayStatus.textContent = error.message === 'raw_battle_log_disallowed'
        ? 'Full battle logs cannot be sent. Use the private form to send only the score value required for your game.'
        : filesRejected
        ? 'DWBOT rejected these files. Check the event checklist and file size limits before choosing files again.'
        : error.message === 'replay_delivery_unconfirmed'
        ? 'DWBOT could not confirm delivery. Ask the Tournament Administrator to check this submission before sending it again.'
        : error.message === 'replay_submission_cancelled'
          ? 'This upload was deleted from another Reader tab. Delete its saved browser copy or choose the files again if they still need to be sent.'
        : error.message === 'submission_id_conflict'
          ? 'This submission reference was already used with different files. Ask the Tournament Administrator which files were received.'
          : error.message === 'event_code_mismatch'
            ? 'The active tournament changed. Open the tournament that these files belong to before trying again.'
            : 'This viewer cannot upload files for this event. Follow the event’s Discord instructions.';
    } else if (currentEvent === submissionEvent) replayStatus.textContent = error.message === 'replay_upload_queued'
      ? 'This upload is saved behind an earlier one. DWBOT will send saved uploads in order.'
      : selectedGameFiles?.queued
      ? 'Your unfinished battle uploads are saved on this device. DWBOT will retry them after the connection returns; choose Retry saved files to try now.'
      : error.message === 'replay_upload_unavailable'
        ? 'Replay upload is not available for this event. Contact the tournament administrator using the support route in the event rules.'
        : 'Replay could not be submitted. Check your connection and viewer session, then try again or use the support route in the event rules.';
  } finally {
    replayUploadInProgress = false;
    updateEvidenceCloseWarning();
    if (retrySavedEvidenceButton) retrySavedEvidenceButton.disabled = false;
    if (clearSavedEvidenceButton) clearSavedEvidenceButton.disabled = false;
    updateEvidencePolicyPresentation();
  }
}
function showSavedEvidenceControls(available, { canRetry = available } = {}) {
  updateEvidenceCloseWarning();
  if (retrySavedEvidenceButton) retrySavedEvidenceButton.hidden = !available || !canRetry;
  if (clearSavedEvidenceButton) clearSavedEvidenceButton.hidden = !available;
}
async function recoverDiskEvidence(eventCode, sessionMatches) {
  if (!launchToken || !sessionMatches()) return;
  const headers = { 'x-dwbot-viewer-launch-token': launchToken, 'x-dwbot-event-code': eventCode };
  const read = (suffix) => fetch('/api/replay-submissions/' + suffix, { headers, signal: AbortSignal.timeout(15_000) });
  const recoveryNotice = 'Saved replay files could not be restored. Select Refresh tournament view to try again.';
  try {
    const listing = await read('pending');
    if (!sessionMatches() || [401, 404, 409].includes(listing.status)) return;
    if (!listing.ok) throw new Error('replay_outbox_unavailable');
    const { items } = await listing.json();
    if (!Array.isArray(items) || items.length > 5) throw new Error('invalid_replay_outbox_listing');
    const saved = new Set((await loadPendingEvidenceQueue(eventCode)).map((item) => item.submissionId));
    for (const { submissionId } of items) {
      if (!sessionMatches()) return;
      if (!/^[A-Za-z0-9_-]{16,100}$/.test(submissionId || '')) throw new Error('invalid_replay_outbox_listing');
      if (saved.has(submissionId)) continue;
      const response = await read(encodeURIComponent(submissionId));
      if (response.status === 404) continue;
      if (!response.ok) throw new Error('replay_outbox_unavailable');
      const files = decodeReplayUploadPackage(await response.arrayBuffer());
      if (!sessionMatches()) return;
      if (!await savePendingEvidence(eventCode, { ...files, submissionId, queued: true, onlyIfMissing: true })) {
        throw new Error('browser_evidence_recovery_failed');
      }
    }
    if (!sessionMatches()) return;
    const queue = await loadPendingEvidenceQueue(eventCode, { diskOrder: items.map((item) => item.submissionId) });
    if (sessionMatches() && replayRecoveryStatus) replayRecoveryStatus.textContent = '';
    if (sessionMatches() && !selectedGameFiles && queue.length) await restorePendingEvidence(eventCode, queue[0]);
  } catch (error) {
    if (!sessionMatches()) return;
    participantDiagnostics.record('disk_evidence_recovery_failed', { errorName: error?.name });
    if (replayRecoveryStatus) replayRecoveryStatus.textContent = recoveryNotice;
  }
}

function resumeEvidenceRecovery(eventCode) {
  const generation = participantSessionGeneration;
  const sessionMatches = () => Boolean(eventCode) && currentEvent === eventCode && participantSessionGeneration === generation;
  evidenceRestorePromise = evidenceRestorePromise.then(() => recoverDiskEvidence(eventCode, sessionMatches));
  return evidenceRestorePromise.then(() => sessionMatches() && drainQueuedEvidence());
}

async function restorePendingEvidence(eventCode, saved) {
  if (saved === undefined) saved = await loadPendingEvidence(eventCode);
  if (currentEvent !== eventCode) return;
  if (!saved) {
    if (selectedGameFiles?.eventCode === eventCode || (selectedGameFiles && selectedGameFiles.eventCode !== eventCode)) {
      selectedGameFiles = null;
      showSavedEvidenceControls(false);
    }
    return;
  }
  selectedGameFiles = { eventCode, replay: saved.replay || null };
  selectedGameFiles.submissionId = saved.submissionId;
  selectedGameFiles.gameId = saved.gameId;
  selectedGameFiles.queued = saved.queued === true;
  if (saved.queued && Number.isSafeInteger(saved.retryNotBefore) && saved.retryNotBefore > Date.now()) {
    const serverRetryAt = performance.now() + (saved.retryNotBefore - Date.now());
    evidenceAutoRetryBackoff = { submissionId: saved.submissionId, delayMs: 1000, nextAttemptAt: serverRetryAt, serverRetryAt };
  }
  if (saved.gameId && [...evidenceOccurrence.options].some((option) => option.value === saved.gameId)) selectReaderGame(saved.gameId);
  if (saveEvidenceForRecovery) saveEvidenceForRecovery.checked = true;
  showSavedEvidenceControls(true, { canRetry: saved.held !== true });
  if (participantDraftNotice) participantDraftNotice.textContent = saved.held === true
    ? 'These saved files need review before they can be sent again. You can delete the local copy here.'
    : saved.queued
    ? 'Saved battle uploads and their request IDs were restored on this device. DWBOT sends them in order after you reconnect; they remain saved until confirmed or deleted.'
    : 'Unsent battle files saved on this device were restored. Review the event checklist, then choose Retry saved files to send them. They remain saved until deleted.';
}

async function withEvidenceSubmissionLock(eventCode, task, { automatic = false } = {}) {
  if (!eventCode || typeof task !== 'function') return false;
  const lockManager = navigator.locks;
  if (lockManager?.request) {
    let started = false;
    await lockManager.request(`dwbot-participant-evidence:${eventCode}`, { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      started = true;
      await task();
    });
    if (!started && !automatic) replayStatus.textContent = 'Another browser tab is processing a submission. Wait for it to finish before retrying.';
    return started;
  }
  if (automatic) return false;
  await task();
  return true;
}

async function drainQueuedEvidence() {
  if (!replayUploadAvailable || evidenceAutoRetryInFlight || !navigator.onLine || !currentEvent || dashboard.hidden || signoutButton.hidden ||
      !saveEvidenceForRecovery?.checked) return false;
  const eventCode = currentEvent;
  const retry = (await loadPendingEvidenceQueue(eventCode))[0];
  if (currentEvent !== eventCode || !retry?.queued || retry.held === true) return false;
  if (selectedGameFiles?.submissionId !== retry.submissionId) await restorePendingEvidence(eventCode, retry);
  if (currentEvent !== eventCode || selectedGameFiles?.submissionId !== retry.submissionId) return false;
  const gameId = currentEvidencePolicy?.scope === 'per_occurrence_override' ? evidenceOccurrence.value : null;
  if ((retry.gameId ?? null) !== gameId) return false;
  if (!navigator.locks?.request) return false;
  const previous = evidenceAutoRetryBackoff?.submissionId === retry.submissionId ? evidenceAutoRetryBackoff : null;
  if (previous && performance.now() < previous.nextAttemptAt) return false;
  evidenceAutoRetryInFlight = true;
  try {
    return await withEvidenceSubmissionLock(eventCode, async () => {
      const currentHead = (await loadPendingEvidenceQueue(eventCode))[0];
      if (currentEvent !== eventCode || currentHead?.submissionId !== retry.submissionId || selectedGameFiles?.submissionId !== retry.submissionId || replayUploadInProgress) return;
      participantDiagnostics.record('evidence_retry_started');
      await sendReplay(retry.replay, retry);
      if (selectedGameFiles?.submissionId === retry.submissionId && selectedGameFiles.queued) {
        const delayMs = Math.min(60_000, (previous?.delayMs ?? 1_000) * 2);
        const serverRetryAt = evidenceAutoRetryBackoff?.submissionId === retry.submissionId
          ? evidenceAutoRetryBackoff.serverRetryAt ?? 0 : 0;
        evidenceAutoRetryBackoff = { submissionId: retry.submissionId, delayMs, serverRetryAt,
          nextAttemptAt: Math.max(serverRetryAt, performance.now() + delayMs) };
      } else {
        evidenceAutoRetryBackoff = null;
      }
    }, { automatic: true });
  } catch { return false; }
  finally { evidenceAutoRetryInFlight = false; }
}
retrySavedEvidenceButton?.addEventListener('click', () => {
  if (!selectedGameFiles || !currentEvent) return;
  participantDiagnostics.record('evidence_retry_started');
  const retry = selectedGameFiles;
  void withEvidenceSubmissionLock(currentEvent, () => sendReplay(retry.replay, retry)).catch(() => {
    replayStatus.textContent = 'The saved submission could not start. Check your connection, then try again.';
  });
});
clearSavedEvidenceButton?.addEventListener('click', async () => {
  const selection = selectedGameFiles;
  if (replayUploadInProgress || !selection?.submissionId || selection.eventCode !== currentEvent) return;
  await withEvidenceSubmissionLock(selection.eventCode, async () => {
    if (selection !== selectedGameFiles || currentEvent !== selection.eventCode || replayUploadInProgress) return;
    let diskCleared = false;
    try {
      const response = await fetch('/api/replay-submissions/' + encodeURIComponent(selection.submissionId), {
        method: 'DELETE', cache: 'no-store', signal: AbortSignal.timeout(15_000),
        headers: { 'x-dwbot-viewer-launch-token': launchToken },
      });
      let body = {}; try { body = await response.json(); } catch {}
      if (response.status === 409 && body.error === 'replay_already_confirmed') {
        replayStatus.textContent = 'The private intake already confirmed this upload. Choose Retry saved files to retrieve its receipt before deleting the saved copy.';
        return;
      }
      if (response.status === 409 && body.error === 'replay_submission_cancelled') diskCleared = true;
      else if (response.status === 404 || response.ok) diskCleared = true;
      else throw new Error(body.error || 'replay_outbox_delete_failed');
    } catch {
      participantDraftNotice.textContent = 'The app could not confirm deletion of the saved upload. The browser copy was kept; reconnect and try again.';
      return;
    }
    if (!diskCleared) return;
    const cleared = await clearPendingEvidence(selection.eventCode, { submissionId: selection.submissionId });
    if (cleared) {
      participantDiagnostics.record('evidence_cleared');
      evidenceTabSync.publish(selection.eventCode, 'cleared');
    }
    if (currentEvent !== selection.eventCode || selection !== selectedGameFiles) return;
    if (cleared) {
      const remaining = await loadPendingEvidenceQueue(selection.eventCode);
      if (currentEvent !== selection.eventCode || selection !== selectedGameFiles) return;
      if (remaining[0]) {
        await restorePendingEvidence(selection.eventCode, remaining[0]);
        if (remaining[0].queued && remaining[0].held !== true) setTimeout(() => { void drainQueuedEvidence(); }, 0);
      }
      else {
        selectedGameFiles = null;
        showSavedEvidenceControls(false);
      }
    }
    if (participantDraftNotice) participantDraftNotice.textContent = cleared
      ? 'Saved battle files were deleted from this browser and any unconfirmed copy on this PC.'
      : 'This browser could not delete the saved files. Try again.';
  }).catch(() => {
    if (currentEvent === selection.eventCode && selection === selectedGameFiles && participantDraftNotice) {
      participantDraftNotice.textContent = 'This browser could not delete the saved files. Try again.';
    }
  });
});
async function selectGameFilesFromFolder(items) {
  if (typeof window.showDirectoryPicker !== 'function') return null;
  const root = await window.showDirectoryPicker({ mode: 'read' });
  const statuses = battleEvidenceStatuses(items);
  let replays = null;
  if (['required', 'optional'].includes(statuses.replay)) {
    try { replays = await root.getDirectoryHandle('replays'); }
    catch (error) { if (error.name !== 'NotFoundError') throw error; }
  }
  let newestReplay = null;
  if (replays) for await (const [name, handle] of replays.entries()) {
    if (handle.kind === 'file' && name.toLowerCase().endsWith('.wowsreplay')) {
      let file;
      try {
        file = await handle.getFile();
      } catch (error) {
        if (error.name === 'NotFoundError') continue;
        throw error;
      }
      if (!newestReplay || file.lastModified > newestReplay.lastModified ||
          (file.lastModified === newestReplay.lastModified && file.name.localeCompare(newestReplay.name) < 0)) {
        newestReplay = file;
      }
    }
  }
  if (!newestReplay && statuses.replay === 'required') throw new Error('replay_not_found');
  if (!newestReplay) throw new Error('no_allowed_battle_file_found');
  return { replay: newestReplay };
}
chooseReplayButton.addEventListener('click', async () => {
  const eventCode = currentEvent;
  const occurrence = evidenceOccurrence.value;
  const selectionStillApplies = () => currentEvent === eventCode && evidenceOccurrence.value === occurrence;
  const items = activeBattleEvidenceItems();
  if (!eventCode || !allowsPairedReplayUpload(items)) return;
  chooseReplayButton.disabled = true;
  try {
    const files = await selectGameFilesFromFolder(items);
    if (!selectionStillApplies()) return;
    const selection = files || await selectFilesManually(items);
    if (!selectionStillApplies()) return;
    await withEvidenceSubmissionLock(eventCode, async () => {
      if (!selectionStillApplies()) return;
      await sendReplay(selection.replay);
    });
  } catch (error) {
    if (!selectionStillApplies()) return;
    replayStatus.textContent = error.name === 'AbortError' ? 'File or folder selection was cancelled.' :
      error.message === 'replay_not_found' ? 'No .wowsreplay file was found in the selected replays folder.' :
      error.message === 'required_replay_missing' ? 'The checklist requires a replay, but none was selected.' :
      error.message === 'no_allowed_battle_file_found' ? 'No .wowsreplay file was found in the selected replays folder.' :
      'Could not collect replay evidence. Choose your World of Warships installation folder and try again.';
    updateEvidencePolicyPresentation();
  } finally {
    updateEvidencePolicyPresentation();
  }
});
screenshotEvidenceFile.addEventListener('change', () => { screenshotUploadId = null; screenshotEvidenceAck.checked=false; });
screenshotEvidenceKind.addEventListener('change', () => { requestedScreenshot=null;screenshotUploadId = null; screenshotEvidenceAck.checked=false; });
evidenceOccurrence.addEventListener('change', () => {
  requestedScreenshot=null;
  screenshotEvidenceAck.checked=false;
  if (currentEvidencePolicy?.scope === 'per_occurrence_override') changeReaderGame(evidenceOccurrence.value);
  else screenshotUploadId = null;
  updateEvidencePolicyPresentation();
});
screenshotEvidenceForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = screenshotEvidenceFile.files?.[0];
  const kind = screenshotEvidenceKind.value;
  const gameId=currentEvidencePolicy?.scope==='per_occurrence_override'?evidenceOccurrence.value:null;
  const effectiveItems=currentEvidencePolicy?.scope==='per_occurrence_override'?(currentEvidencePolicy.occurrences||[]).find(item=>item.gameId===gameId)?.items:currentEvidencePolicy?.items;
  const effectiveStatus=effectiveItems?.find(item=>item.id===kind)?.status;
  if (!currentEvent || !file || !screenshotEvidenceAck.checked || (currentEvidencePolicy?.scope==='per_occurrence_override'&&!gameId) || effectiveStatus !== 'required') { screenshotEvidenceStatus.textContent = 'Choose an enabled occurrence and screenshot category, then acknowledge the private evidence notice.'; return; }
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size < 1 || file.size > 20 * 1024 * 1024) {
    screenshotEvidenceStatus.textContent = 'Choose a PNG or JPEG screenshot no larger than 20 MiB.'; return;
  }
  if (screenshotUploadInProgress) return;
  const related = replayRecordIds.get(currentEvent + ':' + gameId);
  if (related && !window.confirm('Link this screenshot to submission ' + related + '?')) return;
  if (gameId && !related) { screenshotEvidenceStatus.textContent='Send the matching replay for this game first.'; return; }
  screenshotUploadInProgress = true;
  const submittedEvent = currentEvent;
  const submittedPolicy = currentEvidencePolicy?.scope;
  const uploadFields = [screenshotEvidenceFile,screenshotEvidenceKind,screenshotEvidenceAck,evidenceOccurrence];
  const priorDisabled = uploadFields.map(field => field.disabled);
  for (const field of uploadFields) field.disabled = true;
  updateEvidenceCloseWarning();
  screenshotEvidenceSend.disabled = true;
  screenshotEvidenceStatus.textContent = 'Validating and sending the original screenshot to the private tournament intake…';
  try {
    if(requestedScreenshot){
      const request=requestedScreenshot;
      const latest=await api('/api/reader-messages',{method:'POST',body:JSON.stringify({eventCode:submittedEvent})});
      if(request!==requestedScreenshot || currentEvent!==submittedEvent)return;
      if(request.eventCode!==submittedEvent || request.generation!==inboxGeneration ||
        request.row.submissionId!==related || request.row.gameId!==gameId || request.row.kind!==kind ||
        !requestedEvidenceAvailable(request.row,latest)){
        requestedScreenshot=null;screenshotEvidenceFile.value='';screenshotEvidenceAck.checked=false;screenshotUploadId=null;
        screenshotEvidenceStatus.textContent='This request has changed or is complete. No file was sent.';
        if(request.generation===inboxGeneration)void request.refresh();
        return;
      }
    }
    screenshotUploadId ||= crypto.randomUUID();
    const uploadId = screenshotUploadId;
    const response = await fetch('/api/screenshot-evidence', { method: 'POST', cache: 'no-store', body: file,
      headers: { 'content-type': 'application/octet-stream', 'x-dwbot-viewer-launch-token': launchToken,
        'x-dwbot-screenshot-kind': kind, ...(related?{'x-dwbot-related-submission-id':related}:{}), 'x-dwbot-filename': encodeURIComponent(file.name),
        ...(gameId?{'x-dwbot-occurrence-id':gameId}:{}),
        'x-dwbot-media-type': file.type, 'x-dwbot-private-evidence-ack': 'true', 'x-dwbot-idempotency-key': uploadId } });
    let body = {}; try { body = await response.json(); } catch {}
    if (!response.ok) throw new Error(body.error || 'screenshot_upload_failed');
    if (body.status !== 'review_required' || body.uploadId !== uploadId || !/^[a-f0-9]{64}$/.test(body.sha256 || '')) throw new Error('screenshot_upload_receipt_invalid');
    if (currentEvent === submittedEvent && currentEvidencePolicy?.scope === submittedPolicy && screenshotUploadId === uploadId) {
      screenshotEvidenceStatus.textContent = `${file.name} was sent to the private intake as ${kind.replaceAll('_', ' ')} evidence. It will be stored on the event owner’s computer for administrator review.`;
      if(requestedScreenshot)void requestedScreenshot.refresh();
      requestedScreenshot=null;
      screenshotEvidenceFile.value = ''; screenshotEvidenceAck.checked = false; screenshotUploadId = null;
    }
  } catch (error) {
    if (currentEvent === submittedEvent && currentEvidencePolicy?.scope === submittedPolicy) screenshotEvidenceStatus.textContent = error.message === 'screenshot_not_allowed' || error.message === 'screenshot_upload_unavailable'
      ? 'This screenshot category is not enabled for the current event checklist. Contact the Tournament Administrator.'
      : error.message === 'request_too_large' ? 'The screenshot is larger than the 20 MiB upload limit.'
        : 'The screenshot could not be submitted. Check your connection and viewer session, then retry or contact the Tournament Administrator privately.';
  } finally {
    screenshotUploadInProgress = false;
    uploadFields.forEach((field,index) => { field.disabled = priorDisabled[index]; });
    updateEvidencePolicyPresentation(); updateEvidenceCloseWarning();
  }
});
document.querySelector('#registration-request')?.addEventListener('click', async event => {
  const button = event.currentTarget;
  const name = document.querySelector('#registration-name').value.trim();
  const realm = document.querySelector('#registration-realm').value;
  const eventCode = eventCodeInput.value.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(eventCode)) { status('Enter the tournament event code.'); eventCodeInput.focus(); return; }
  if (!/^[a-zA-Z0-9_]{1,40}$/.test(name)) { status('Enter your game name using letters, digits or underscores.'); return; }
  button.disabled = true;
  try {
    await api('/api/registration-requests',{method:'POST',body:JSON.stringify({eventCode,name,realm})});
    status('Request sent. Contact the organizer privately to verify your identity and receive your one-use code.');
  } catch { status('Request failed. Check the selected event connection and try again.'); }
  finally { button.disabled = false; }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (signoutButton.disabled) return;
  const eventCode = document.querySelector('#event-code').value.trim().toUpperCase();
  const code = document.querySelector('#viewer-code').value.trim();
  if (!/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(eventCode) || !/^[A-Za-z0-9_-]{20,64}$/.test(code) || !launchToken) { status('Enter a valid event code and one-use viewer code.'); return; }
  status('Checking your one-use code…');
  try {
    participantDiagnostics.record('gateway_connect_started');
    const body = await api('/api/exchange', { method: 'POST', body: JSON.stringify({ eventCode, code }) });
    participantDiagnostics.record('gateway_connect_succeeded');
    participantSessionGeneration++;
    currentEvent = body.eventCode; document.querySelector('#viewer-code').value = '';
    restoreParticipantDraft();
    form.hidden = true;
    updateGatewaySessionControls(body.viewerSessionActive === true);
    if (liveGatewayAvailable) void loadParticipantChatCapabilities();
    if (body.snapshot) {
      render(body.snapshot, body.lastRefreshedAt, body.stale, body.source, body.staleReason, body.viewerSessionActive === true, body.replayUploadAvailable === true);
      if (body.source === 'owner_local_gateway' && body.cachePersisted === false) {
        status('The organizer connection is current, but this computer could not save a signed offline copy. Contact the Tournament Administrator if this continues.', true);
      }
      if (body.staleReason === 'snapshot_cache_write_failed') participantDiagnostics.record('snapshot_cache_write_failed');
    }
    else {
      participantDiagnostics.record('snapshot_refresh_failed');
      access.hidden = false; dashboard.hidden = false; refreshButton.disabled = false; signoutButton.hidden = false;
      status('The code was accepted, but the tournament view could not be loaded yet. Select Refresh to try again.', true);
    }
    if (!body.snapshot) {
      evidenceRecoveryEvent = body.eventCode;
      evidenceRestorePromise = restorePendingEvidence(body.eventCode);
    }
    if (body.viewerSessionActive === true) void resumeEvidenceRecovery(body.eventCode);
  } catch { participantDiagnostics.record('gateway_connect_failed'); status('That code is invalid, expired, or the owner’s read-only gateway is unavailable. Request a fresh private code from the Tournament Administrator, or use the existing /dwbot-view command through your normal Discord app.'); }
});
let participantSnapshotRefreshInFlight = false;
let participantSessionGeneration = 0;
async function refreshParticipantSnapshot({ background = false, reconnecting = false } = {}) {
  if (readerProfileOperationBusy || participantSnapshotRefreshInFlight || (!currentEvent && !renderedSnapshot)) return;
  const sessionGeneration = participantSessionGeneration;
  const eventCode = currentEvent || renderedSnapshot.eventCode;
  const focused = document.activeElement;
  if (background && focused instanceof Element && focused.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable="true"]')) return;
  participantSnapshotRefreshInFlight = true;
  if (reconnecting) showConnection('Reconnecting to the organizer…');
  if (!background) {
    refreshButton.disabled = true;
    status(liveGatewayAvailable && !signoutButton.hidden ? 'Refreshing the live tournament view…' : 'Loading the latest update saved on this computer…');
  }
  try {
    participantDiagnostics.record('snapshot_refresh_started');
    const body = await api('/api/snapshot', { signal: AbortSignal.timeout(15_000) });
    if (sessionGeneration !== participantSessionGeneration || body.snapshot?.event?.eventCode !== eventCode) return;
    participantDiagnostics.record('snapshot_refresh_succeeded');
    updateProtocolV1Controls(body);
    currentEvent = body.viewerSessionActive === true ? body.snapshot.event.eventCode : '';
    render(body.snapshot, body.lastRefreshedAt, body.stale, body.source, body.staleReason, body.viewerSessionActive === true, body.replayUploadAvailable === true);
    if (body.protocolV1State === 'REVOKED') {
      showConnection('Direct Reader pairing revoked · Showing the last verified snapshot');
    }
    if (body.source === 'owner_local_gateway' && body.cachePersisted === false) {
      status('The organizer connection is current, but this computer could not save a signed offline copy. Contact the Tournament Administrator if this continues.', true);
    }
    if (body.staleReason === 'snapshot_cache_write_failed') participantDiagnostics.record('snapshot_cache_write_failed');
    if (body.viewerSessionActive === true) await resumeEvidenceRecovery(currentEvent);
  } catch (error) {
    if (sessionGeneration !== participantSessionGeneration) return;
    participantDiagnostics.record('snapshot_refresh_failed', { errorName: error?.name });
    if (!signoutButton.hidden) showConnection('Live connection unavailable · Showing the last verified view');
    if (error?.message === 'viewer_session_expired') {
      resetParticipantSession();
      status('Your live viewer session expired. Ask the Tournament Administrator for a fresh one-use code.');
    } else if (background && liveGatewayAvailable && !signoutButton.hidden) {
      status('The owner connection is unavailable. Your last verified view is still shown; DWBOT will retry automatically.', true);
    } else if (error?.message === 'feed_snapshot_unavailable') {
      status('Live refresh is unavailable. Import the signed file or text shared in Discord to update this viewer.', true);
    } else {
      status('No signed tournament update is saved on this computer yet. Choose a tournament profile, then import the update shared in Discord.');
      if (!liveGatewayAvailable || signoutButton.hidden) refreshButton.disabled = true;
    }
  } finally {
    participantSnapshotRefreshInFlight = false;
    if (!dashboard.hidden) refreshButton.disabled = false;
  }
}
refreshButton.addEventListener('click', () => { void refreshParticipantSnapshot(); });
let heartbeatGeneration = 0;
let recoveryRevision = 0;
async function receiveHeartbeat(beat) {
  if(readerProfileOperationBusy)return;
  const generation = ++heartbeatGeneration;
  updateProtocolV1Controls(beat);
  if (recoveryReport && beat.recoveryRevision && beat.recoveryRevision !== recoveryRevision) {
    const report = await api('/api/reader-recovery').catch(() => null);
    if (report && generation === heartbeatGeneration) {
      recoveryRevision = beat.recoveryRevision;
      recoveryReport.textContent = describeRecovery(report);
    }
  }
  if (activeReaderProfile !== beat.eventCode || (renderedSnapshot && renderedSnapshot.eventCode !== beat.eventCode) ||
      (renderedSnapshot?.sessionActive && !beat.viewerSessionActive)) {
    resetParticipantSession();
    await loadEventProfiles(beat.eventCode);
    if (generation !== heartbeatGeneration || activeReaderProfile !== beat.eventCode) return;
  }
  const sessionGeneration = participantSessionGeneration;
  if (beat.eventCode && beat.sourceVersion != null && (
      renderedSnapshot?.eventCode !== beat.eventCode || renderedSnapshot.sourceVersion !== beat.sourceVersion ||
      renderedSnapshot.lastRefreshedAt !== beat.lastRefreshedAt || renderedSnapshot.sessionActive !== beat.viewerSessionActive ||
      replayUploadAvailable !== beat.replayUploadAvailable)) {
    showConnection('Synchronizing the verified tournament view…');
    const body = await api('/api/snapshot?cached=1', { signal: AbortSignal.timeout(10000) });
    if (generation !== heartbeatGeneration || sessionGeneration !== participantSessionGeneration || body.snapshot?.event?.eventCode !== beat.eventCode) return;
    const restoringSession = body.viewerSessionActive && !renderedSnapshot?.sessionActive;
    currentEvent = body.viewerSessionActive ? beat.eventCode : '';
    render(body.snapshot, body.lastRefreshedAt, body.stale, body.source, body.staleReason, body.viewerSessionActive === true, body.replayUploadAvailable === true);
    if (restoringSession) {
      restoreParticipantDraft();
      await resumeEvidenceRecovery(currentEvent);
    }
  }
  if (generation !== heartbeatGeneration || sessionGeneration !== participantSessionGeneration) return;
  if (beat.protocolV1State === 'REVOKED') showConnection('Direct Reader pairing revoked · Ask the organizer for a new one-use pairing object');
  else if (beat.protocolV1State === 'PENDING_APPROVAL') showConnection('Waiting for administrator device approval');
  else if (beat.protocolV1State === 'SUSPENDED') showConnection('Device suspended · Showing the last verified view');
  else if (beat.protocolV1State === 'EXPIRED') showConnection('Reader credential expired · New pairing required');
  else if (['RECONNECTING', 'CONNECTING', 'ROTATING'].includes(beat.protocolV1State)) showConnection('Direct Reader reconnecting · Showing the last verified view');
  else if (beat.protocolV1Connected && renderedSnapshot && !renderedSnapshot.stale) showConnection('Connected with protocol-v1 · Verified read-only view');
  else if (beat.gatewayUnavailable) showConnection('Organizer connection interrupted · Retrying automatically');
  else if (beat.viewerSessionActive && renderedSnapshot && !renderedSnapshot.stale) showConnection('Live · Synced with the organizer');
  else if (beat.viewerSessionActive) showConnection('Reader connected · Waiting for a verified organizer update');
  else if (renderedSnapshot) showConnection('Reader connected · Showing the last verified view');
  else showConnection('Local Reader connected');
}
if (launchToken) wakeReader = monitorReaderConnection({
  async poll() {
    const beat = await api('/api/heartbeat', { signal: AbortSignal.timeout(8000) });
    await receiveHeartbeat(beat);
    if ((beat.viewerSessionActive || beat.protocolV1Connected) && !document.hidden && navigator.onLine && activeReaderProfile === beat.eventCode) {
      currentEvent = beat.eventCode;
      await refreshParticipantSnapshot({ background: true, reconnecting: renderedSnapshot?.stale });
      if (renderedSnapshot?.eventCode === beat.eventCode) {
        beat.lastRefreshedAt = renderedSnapshot.lastRefreshedAt;
        beat.sourceVersion = renderedSnapshot.sourceVersion;
        beat.gatewayUnavailable = renderedSnapshot.stale || connectionMessage.startsWith('Live connection unavailable');
      }
      if (beat.viewerSessionActive) await drainQueuedEvidence();
    }
    return beat;
  },
  receive: receiveHeartbeat,
  unavailable: () => showConnection('Local Reader unavailable · Retrying automatically'),
  recovering: () => showConnection('Reconnecting to the local Reader…'),
});
window.addEventListener('offline', () => {
  showConnection();
});
function mayChangeReaderProfile() {
  if(readerProfileOperationBusy){status('Wait for the current tournament profile operation to finish.');return false;}
  if(firstScoreBusy || screenshotUploadInProgress || replayUploadInProgress){status('Finish the current evidence operation before changing tournaments.');return false;}
  const hasDraft=Boolean(firstScoreDraft || document.querySelector('#first-log-score-file').files?.length || document.querySelector('#first-log-score-arena').value.trim() || screenshotEvidenceFile.files?.length);
  return !hasDraft || window.confirm('Change tournament settings and discard the unsent score or selected screenshot? Saved recovery uploads are kept.');
}
function resetParticipantSession() {
  watchFolder.clear();
  stopBattleWatch();
  syncInbox('');
  participantSessionGeneration++;
  clearFirstScoreDraft();
  document.querySelector('#first-log-score-file').value='';
  document.querySelector('#first-log-score-arena').value='';
  screenshotEvidenceFile.value=''; screenshotEvidenceAck.checked=false; screenshotUploadId=null;
  currentEvidencePolicy=null;
  renderedSnapshot = null;
  renderReaderIdentifiers('');
  updateReaderVerification(null);
  readingMaterialsEvent = ''; readingMaterialsStatus = ''; readingMaterials.open = false;
  replayUploadAvailable = false;
  replayUploadCard.hidden = true;
  showConnection('');
  currentEvent = ''; dashboard.hidden = true; access.hidden = false; refreshButton.disabled = true; signoutButton.hidden = true;
  form.hidden = true;
  connectFeedButton.hidden = !liveGatewayAvailable || !eventProfileSelect?.value;
  chooseReplayButton.disabled = true; copyReplayInstructionsButton.disabled = true; copyReplayReceiptButton.hidden = true; lastReplayReceipt = null; replayReceiptCard.hidden = true;
  participantChatEnabled = false; participantChatSend.disabled = true; participantChatMessage.value = '';
  participantChatCancel.hidden = true; participantChatCancel.disabled = false; participantChatRequestId = null;
  participantChatRetryEnvelope = null;
  participantSupportEnabled = false; participantSupportSend.disabled = true; participantSupportMessage.value = ''; participantSupportReference.value = '';
  participantSupportCancel.hidden = true; participantSupportCancel.disabled = false; participantSupportRequestId = null; participantSupportRetryEnvelope = null;
  participantCorrectionEnabled = false; participantCorrectionSend.disabled = true;
  participantCorrectionSubmission.value = ''; participantCorrectionValue.value = ''; participantCorrectionReason.value = '';
  participantCorrectionCancel.hidden = true; participantCorrectionCancel.disabled = false;
  participantCorrectionRequestId = null; participantCorrectionRetryEnvelope = null;
  participantRewardEnabled = false; participantRewardSend.disabled = true;
  participantRewardSubmission.value = ''; participantAllowedRewardMetrics = new Set(); participantRequiredRewardMetrics = new Set();
  for (const [metric, input] of Object.entries(participantRewardInputs)) { input.value = ''; input.required = false; input.disabled = true; input.hidden = true; const label = document.querySelector(`label[for="${input.id}"]`); if (label) label.hidden = true; }
  participantRewardAcknowledge.checked = false; participantRewardAcknowledge.disabled = true;
  participantRewardReason.value = ''; participantRewardCancel.hidden = true; participantRewardCancel.disabled = false;
  participantRewardRequestId = null; participantRewardRetryEnvelope = null;
  participantStatusEnabled = false; participantResultCheck.disabled = true; participantResultSubmission.value = '';
  participantResultDetails.hidden = true; participantResultSummary.textContent = ''; participantActiveScoring.textContent = ''; participantResultScore.textContent = ''; participantResultFields.replaceChildren();
  participantResultStatus.textContent = 'Sign in to check your submission.';
}
signoutButton.addEventListener('click', async () => {
  if (readerProfileOperationBusy || firstScoreBusy || screenshotUploadInProgress || replayUploadInProgress) { status('Finish the current tournament or evidence operation before signing out.'); return; }
  if (firstScoreDraft && !window.confirm('Sign out and discard the unsent reviewed score?')) return;
  signoutButton.disabled = true;
  const eventCode = currentEvent;
  const pendingEvidence = eventCode ? await loadPendingEvidenceQueue(eventCode) : [];
  resetParticipantSession();
  connectFeedButton.disabled = true;
  const draftsCleared = clearAllParticipantDrafts();
  const logoutConfirmed = await api('/api/logout', { method: 'POST', body: '{}', signal: AbortSignal.timeout(15_000) })
      .then((body) => body?.signedOut === true && body.viewerSessionActive === false, () => false);
  signoutButton.disabled = false;
  connectFeedButton.disabled = false;
  if (currentEvent) return;
  if (!logoutConfirmed) {
    status('The local view was closed, but sign-out could not be confirmed. Close the Participant Reader before sharing this computer.', true);
  } else if (draftsCleared) {
    status(pendingEvidence.length
      ? `Signed out. Text drafts were cleared; ${pendingEvidence.length} unconfirmed battle upload${pendingEvidence.length === 1 ? '' : 's'} remain on this PC until confirmed or deleted. Public snapshots may still be available.`
      : 'Signed out. Text drafts were cleared. Public snapshots may still be available.');
  } else {
    status('Signed out, but some saved text drafts could not be cleared. Clear this site’s browser data before sharing this computer.', true);
  }
});

// Organize the existing Reader controls without changing their permission or data gates.
const readerNavigation = document.querySelector('.reader-shortcuts');
const readerHelp = document.querySelector('.discord-next-steps');
const readerPanels = new Map();
const readerTabs = new Map();
const readerEventTabs = new Set(['live','submissions','scores','rules']);
let readerActiveTab = 'settings';
readerNavigation.setAttribute('role','tablist');
readerNavigation.replaceChildren();
function addReaderPanel(key, label, parent, nodes) {
  const button = document.createElement('button');
  button.type = 'button'; button.id = 'reader-tab-' + key; button.textContent = label;
  button.setAttribute('role','tab'); button.setAttribute('aria-controls','reader-panel-' + key);
  button.setAttribute('aria-selected','false'); button.tabIndex = -1;
  const panel = document.createElement('section');
  panel.id = 'reader-panel-' + key; panel.hidden = true; panel.tabIndex = 0;
  panel.setAttribute('role','tabpanel'); panel.setAttribute('aria-labelledby',button.id);
  panel.className = 'reader-tab-panel';
  panel.append(...nodes);
  if (parent === dashboard) parent.append(panel);
  else readerNavigation.parentElement.insertBefore(panel,dashboard);
  readerNavigation.append(button); readerTabs.set(key,button); readerPanels.set(key,panel);
  button.addEventListener('click', () => selectReaderTab(key));
  return panel;
}
const scheduleCard = document.querySelector('[data-view-page="event_schedule"]');
const scheduleUnavailable = document.createElement('p');
scheduleUnavailable.className = 'hint';
scheduleUnavailable.textContent = 'The organizer has not published the schedule for this tournament view.';
const liveReaderPanel = addReaderPanel('live','Live Tournament',dashboard,[
  document.querySelector('.event-card'),scheduleUnavailable,scheduleCard
]);
function syncScheduleVisibility() { scheduleUnavailable.hidden = !scheduleCard.hidden; }
new MutationObserver(syncScheduleVisibility).observe(scheduleCard,{attributes:true,attributeFilter:['hidden']});
syncScheduleVisibility();
const submissionGuidance = document.createElement('section');
submissionGuidance.className = 'card';
const submissionTitle = document.createElement('h2'); submissionTitle.textContent = 'Your battle evidence';
const submissionCopy = document.createElement('p');
submissionCopy.textContent = 'Follow your tournament’s published evidence requirements. If private battle file intake is not enabled here, use the submission and receipt instructions in Discord.';
submissionGuidance.append(submissionTitle,submissionCopy);
// Published requirements remain readable even when private intake is disabled.
const publishedEvidenceChecklist = document.querySelector('.evidence-checklist');
const privateScoreForm = document.querySelector('#first-log-score-form');
publishedEvidenceChecklist.after(privateScoreForm);
addReaderPanel('submissions','My Submissions',dashboard,[
  submissionGuidance,publishedEvidenceChecklist,document.querySelector('#participant-draft-notice'),readOnlyGatewayNotice,
  document.querySelector('.participant-reward-card'),document.querySelector('.participant-correction-card'),
  document.querySelector('.replay-upload-card'),document.querySelector('#screenshot-evidence-card'),
  document.querySelector('.participant-result-card')
]);
const scoreGrid = dashboard.querySelector('.grid');
const standingsCard = scoreGrid.querySelector('[data-view-pages]');
const scoreEmpty = document.createElement('p'); scoreEmpty.className = 'hint';
scoreEmpty.textContent = 'Tournament results appear when the organizer publishes the permitted result fields.';
addReaderPanel('scores','Scores & Standings',dashboard,[
  document.querySelector('#reader-score-explanation'),scoreEmpty,standingsCard,
  scoreGrid.querySelector('[data-view-page="awards"]')
]);
scoreGrid.remove();
addReaderPanel('rules','Rules & Resources',dashboard,[document.querySelector('#participant-rules-card')]);
const participantCommunication = document.createElement('div');
participantCommunication.hidden = true;
participantCommunication.append(document.querySelector('.participant-chat-card'),document.querySelector('.participant-support-card'));
addReaderPanel('support','Communication & Support',document.querySelector('#main-content'),[readerHelp,participantCommunication]);
addReaderPanel('settings','Reader Settings',document.querySelector('#main-content'),[access]);
readerTabs.get('settings').setAttribute('aria-keyshortcuts','Alt+1');
readerTabs.get('live').setAttribute('aria-keyshortcuts','Alt+2');
readerTabs.get('support').setAttribute('aria-keyshortcuts','Alt+3');
function selectReaderTab(key, focus = false) {
  if (!readerTabs.has(key) || (readerEventTabs.has(key) && dashboard.hidden)) return false;
  const previouslyFocused = document.activeElement;
  const focusWillBeHidden = [...readerPanels].some(([name,panel])=>name!==key && panel.contains(previouslyFocused));
  readerActiveTab = key;
  for (const [name,tab] of readerTabs) {
    const selected = name === key;
    tab.setAttribute('aria-selected',String(selected)); tab.tabIndex = selected ? 0 : -1;
    readerPanels.get(name).hidden = !selected;
  }
  if (focus || focusWillBeHidden) readerTabs.get(key).focus({preventScroll:true});
  return true;
}
for (const [key,tab] of readerTabs) tab.addEventListener('keydown',event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const visible = [...readerTabs].filter(([,button]) => !button.hidden);
  const i = visible.findIndex(([name]) => name === key);
  const n = visible.length;
  const next = {ArrowRight:(i+1)%n,ArrowLeft:(i+n-1)%n,Home:0,End:n-1}[event.key];
  if (next === undefined) return;
  event.preventDefault(); selectReaderTab(visible[next][0],true);
});
let readerPreviouslyOpen = false;
function syncReaderTabs() {
  const open = !dashboard.hidden;
  for (const key of readerEventTabs) readerTabs.get(key).hidden = !open;
  participantCommunication.hidden = !open;
  if (open && !readerPreviouslyOpen && readerActiveTab!=='support') selectReaderTab('live');
  else if (!open && readerEventTabs.has(readerActiveTab)) selectReaderTab('settings',readerNavigation.contains(document.activeElement)||dashboard.contains(document.activeElement));
  else selectReaderTab(readerActiveTab);
  readerPreviouslyOpen = open;
}
new MutationObserver(syncReaderTabs).observe(dashboard,{attributes:true,attributeFilter:['hidden']});
syncReaderTabs();
function syncReaderScoreVisibility() { scoreEmpty.hidden = !standingsCard.hidden; }
new MutationObserver(syncReaderScoreVisibility).observe(standingsCard,{attributes:true,attributeFilter:['hidden']});
syncReaderScoreVisibility();
const submissionLink = document.createElement('button');
submissionLink.type = 'button'; submissionLink.className = 'quiet'; submissionLink.textContent = 'View evidence requirements and submissions';
submissionLink.addEventListener('click', () => selectReaderTab('submissions',true));
liveReaderPanel.prepend(submissionLink);
document.addEventListener('keydown', (event) => {
  const target = event.target;
  const editingText = target instanceof Element && target.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable="true"]');
  const shortcut = event.altKey && !event.ctrlKey && !event.metaKey && !editingText && !event.repeat &&
    ({'1':'settings','2':'live','3':'support'})[event.key];
  if (shortcut && selectReaderTab(shortcut,true)) { event.preventDefault(); return; }
  if (event.key === 'Escape' && !editingText && target instanceof Element) {
    const section = target.closest('details[open]');
    if (section) {
      event.preventDefault();
      section.open = false;
      section.querySelector(':scope > summary')?.focus();
    }
    return;
  }
  if (!event.repeat && event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 's') {
    const save = document.querySelector('#reader-save-settings');
    if (save && !save.disabled && !access.hidden) {
      selectReaderTab('settings');
      const panel = save.closest('details');
      if (panel) panel.open = true;
      event.preventDefault();
      save.click();
    }
  }
});
