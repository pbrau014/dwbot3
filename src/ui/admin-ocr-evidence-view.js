const MAX_GROUP = 20;
const MAX_CANDIDATES = 40;
const MAX_REPLAY_METRICS = 80;
const MAX_FIELDS = 80;
const MAX_RAW = 5000;
const MAX_DETAIL = 2000;
const MAX_ROWS = 160;
const countLabel = (count, singular, plural = singular + 's') => `${count} ${count === 1 ? singular : plural}`;

function stringify(value) {
  if (value === null || value === undefined || value === '') return 'not recorded';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value) ?? 'not recorded'; }
  catch { return '[unavailable]'; }
}
function display(value, limit = 500) {
  const text = stringify(value);
  return text.length > limit ? text.slice(0, limit) + '...' : text;
}
function list(value) { return Array.isArray(value) ? value : []; }

export function adminOcrEvidenceRows(evidence) {
  if (evidence?.format !== 'dwbot-submission-evidence' || ![1, 2, 3].includes(evidence.formatVersion) ||
      evidence.submission === null || typeof evidence.submission !== 'object' || Array.isArray(evidence.submission)) {
    throw new Error('Unsupported evidence format.');
  }
  const rows = [];
  let omitted = false;
  const add = (label, value, limit = MAX_DETAIL) => {
    if (rows.length >= MAX_ROWS - 1) { omitted = true; return; }
    rows.push([display(label, 200), display(value, limit)]);
  };
  const group = (label, items, render, empty) => {
    if (!items.length) { add(label, empty); return; }
    for (const [index, item] of items.slice(0, MAX_GROUP).entries()) {
      const [rowLabel, rowValue, limit] = render(item, index);
      add(rowLabel, rowValue, limit);
    }
    if (items.length > MAX_GROUP) add(label + ' limit', countLabel(items.length - MAX_GROUP, 'additional item') + ' omitted from this view.');
  };

  const submission = evidence.submission;
  const event = submission.event || {};
  add('Submission', submission.submissionId + ' - ' + display(submission.status));
  add('Event', display(event.eventCode) + ' - ' + display(event.name) + ' - ' + display(event.format) + ' - ' + display(event.timezone));
  add('Participant', submission.participantId);

  const screenshots = list(evidence.participantScreenshots);
  group('Participant screenshot evidence', screenshots, (item, index) => [
    'Participant screenshot ' + (index + 1) + ' - ' + display(item?.screenshotKind, 80),
    'Upload ' + display(item?.uploadId, 120) + '; artifact ' + display(item?.artifactId, 120) +
    '; filename ' + display(item?.filename, 240) + '; SHA-256 ' + display(item?.requestSha256, 100) +
    '; ' + display(item?.width, 50) + ' x ' + display(item?.height, 50) + ' pixels; ' + display(item?.byteLength, 50) +
    ' bytes; review ' + display(item?.reviewState, 80) + '; reviewed ' + display(item?.reviewedAt, 120) +
    '; reason ' + display(item?.reviewReason, 500) + '. Evidence retained for administrator review.', 1200,
  ], 'No participant screenshot evidence recorded.');

  const artifacts = list(evidence.artifacts);
  const artifactById = new Map(artifacts.filter((item) => typeof item?.artifactId === 'string').map((item) => [item.artifactId, item]));
  group('Artifacts', artifacts, (artifact, index) => {
    const dimensions = artifact.width && artifact.height ? '; ' + artifact.width + ' x ' + artifact.height + ' pixels' : '';
    const transform = artifact.transformation && typeof artifact.transformation === 'object'
      ? '; transform ' + display(artifact.transformation.name) + ' ' + display(artifact.transformation.version) +
        '; parameters ' + display(artifact.transformation.parameters, 1000) : '';
    return ['Artifact ' + (index + 1) + ' ' + display(artifact.kind),
      'ID ' + display(artifact.artifactId) + '; parent ' + display(artifact.parentArtifactId, 100) +
      '; SHA-256 ' + display(artifact.sha256, 100) + '; ' + display(artifact.mediaType, 100) +
      '; ' + display(artifact.byteLength, 100) + ' bytes' + dimensions + transform, 1500];
  }, 'No image artifacts recorded.');

  const replayArtifacts = list(evidence.replayArtifacts);
  group('Replay artifacts', replayArtifacts, (replay, index) => [
    'Original replay ' + (index + 1),
    'Filename ' + display(replay.filename, 240) + '; SHA-256 ' + display(replay.sha256, 100) +
      '; ' + display(replay.byteLength, 100) + ' bytes; game client ' + display(replay.gameClientVersion, 120) +
      '; battle time ' + display(replay.battleTime, 120) + '; map ' + display(replay.mapName, 160) +
      '; mode ' + display(replay.gameMode, 100) + '; stored ' + display(replay.createdAt) +
      '; retention ' + display(replay.retention?.state), 1500,
  ], 'No original replay files recorded.');
  let replayCandidateCount = 0;
  let replayMetricCount = 0;
  for (const [replayIndex, replay] of replayArtifacts.slice(0, MAX_GROUP).entries()) {
    for (const [runIndex, run] of list(replay.parseRuns).slice(0, MAX_GROUP).entries()) {
      add('Replay parser run ' + (replayIndex + 1) + '.' + (runIndex + 1),
        display(run.parser) + ' ' + display(run.parserVersion) + '; schema build ' + display(run.schemaBuild) +
        '; status ' + display(run.status) + '; packets ' + display(run.resultPacketCount) +
        '; duration ' + display(run.durationMs) + ' ms; output SHA-256 ' + display(run.outputSha256) +
        '; metadata ' + display(run.metadata, 1000));
      for (const candidate of list(run.fieldCandidates)) {
        replayCandidateCount += 1;
        if (replayCandidateCount > MAX_CANDIDATES) continue;
        add('Replay field candidate ' + display(candidate.fieldName) + ' ' + replayCandidateCount,
          'Value ' + display(candidate.normalizedValue) + '; raw value ' + display(candidate.rawValue) +
          '; source ' + display(candidate.sourcePath, 500) + '; status ' + display(candidate.status) +
          '; review ' + display(candidate.reviewState) + '. Kept separately from other evidence and manual corrections.', 1200);
      }
      for (const metric of list(run.battleResultsMetrics)) {
        replayMetricCount += 1;
        if (replayMetricCount > MAX_REPLAY_METRICS) continue;
        add('BattleResults metric ' + replayMetricCount + ' - ' + display(metric.scope) + ' - ' + display(metric.metricKey),
          'Value ' + display(metric.value) + '; source ' + display(metric.sourcePath, 600) +
          '; status ' + display(metric.status) + '; subject ' + display(metric.subjectAccountDbId || metric.subjectKey) +
          '; parser ' + display(metric.parser) + ' ' + display(metric.parserVersion) +
          '; schema ' + display(metric.schemaBuild) + '; visibility ' + display(metric.visibility) +
          '. Optional, parser-attributed, and kept separate from the ten core fields.', 1500);
      }
      for (const identity of list(run.identityReviews)) {
        add('Replay identity review',
          'Participant association ' + display(identity.participantId) + '; replay account ' + display(identity.accountDbId) +
          '; replay player ' + display(identity.playerName) + '; status ' + display(identity.status) +
          '; method ' + display(identity.method) + '; reviewed by ' + display(identity.reviewedBy) +
          '; time ' + display(identity.reviewedAt));
      }
    }
  }
  if (replayCandidateCount > MAX_CANDIDATES) add('Replay candidate limit', countLabel(replayCandidateCount - MAX_CANDIDATES, 'additional replay candidate') + ' omitted from this view.');
  if (replayMetricCount > MAX_REPLAY_METRICS) add('BattleResults metric limit', countLabel(replayMetricCount - MAX_REPLAY_METRICS, 'additional optional metric candidate') + ' omitted from this view.');
  if (!replayCandidateCount && replayArtifacts.length) add('Replay candidates', 'No replay-derived fields are available yet; parser output may be unavailable, incomplete, or unsupported.');
  if (replayArtifacts.length) add('Evidence-source boundary', 'Uploaded evidence and participant-entered values remain separate. No source silently overwrites another.');

  const mapModeRuns = list(evidence.mapModeOcrRuns);
  group('Local Map/Mode screenshot corroboration', mapModeRuns, (run, index) => [
    'Map/Mode run ' + (index + 1) + ' - ' + display(run.status),
    'Replay run ' + display(run.replayRunId, 100) + '; screenshot artifact ' + display(run.inputArtifactId, 100) +
      '; screenshot SHA-256 ' + display(run.inputSha256, 100) + '; reader ' + display(run.reader) + ' ' + display(run.readerVersion) +
      '; engine/model ' + display(run.engine) + ' / ' + display(run.modelVersion) +
      '; comparison source ' + display(run.comparisonSource, 500) +
      '; time ' + display(run.finishedAt), 1500,
  ], 'No local Map/Mode screenshot corroboration runs recorded.');
  for (const [runIndex, run] of mapModeRuns.slice(0, MAX_GROUP).entries()) {
    for (const field of list(run.fields)) {
      add('Screenshot candidate ' + display(field.fieldName) + ' ' + (runIndex + 1),
        'Status ' + display(field.status) + '; relationship to replay ' + display(field.relationship) +
        '; candidates ' + display(list(field.candidates).map((candidate) => ({
          value: candidate.value, confidence: candidate.confidence, geometry: candidate.geometry,
          source: candidate.sourcePath, review: candidate.reviewState,
        })), 1200), 1500);
    }
  }

  const supplementalEvidence = list(evidence.evidence);
  group('Supplemental evidence', supplementalEvidence, (item, index) => {
    const metadata = item?.sourceMetadata && typeof item.sourceMetadata === 'object' && !Array.isArray(item.sourceMetadata)
      ? item.sourceMetadata : {};
    const sourcePath = metadata.sourcePath === 'python.log' || metadata.sourcePath === 'profile/python.log'
      ? metadata.sourcePath : 'location not recorded';
    const modifiedDate = Number.isSafeInteger(metadata.sourceLastModified)
      ? new Date(metadata.sourceLastModified) : null;
    const modified = modifiedDate && Number.isFinite(modifiedDate.getTime())
      ? modifiedDate.toISOString() : 'not recorded';
    const retention = item?.retention && typeof item.retention === 'object' ? item.retention : {};
    return ['Supplemental evidence ' + (index + 1) + ' - ' + display(item?.type, 120),
      'SHA-256 ' + display(item?.contentSha256, 100) + '; ' + display(item?.byteLength, 100) + ' bytes' +
      '; source location ' + sourcePath + '; source modification time ' + modified +
      '; received ' + display(item?.createdAt, 120) +
      '; retention ' + display(retention.class, 100) + ' through ' + display(retention.expiresAt, 120) +
      '; deletion state ' + display(retention.state, 80) +
      '. File contents and local storage paths are not shown in this summary.', 1200];
  }, 'No supplemental evidence records recorded.');

  const providers = list(evidence.providerRequests);
  group('Provider requests', providers, (request, index) => {
    const input = artifactById.get(request.inputArtifactId);
    return ['Provider request ' + (index + 1) + ' - ' + display(request.provider),
      'Engine ' + display(request.engine) + '; status ' + display(request.status) +
      '; endpoint ' + display(request.endpoint) +
      '; transmitted input artifact ' + display(request.inputArtifactId) + '; input SHA-256 ' + display(request.inputSha256 || input?.sha256) +
      '; provider request ID ' + display(request.providerRequestId) +
      '; response SHA-256 ' + display(request.responseSha256) +
      '; settings ' + display(request.settings, 800) + '; usage ' + display(request.usage, 800) +
      '; response artifact ' + display(request.responseArtifactId) +
      (request.redactedError ? '; redacted error ' + display(request.redactedError, 300) : ''), 1800];
  }, 'No provider requests recorded.');

  const runs = list(evidence.readerRuns);
  group('Reader runs', runs, (run, index) => ['Reader run ' + (index + 1) + ' - ' + display(run.reader),
    'Engine/model ' + display(run.engineOrModel) + '; version ' + display(run.version) +
    '; status ' + display(run.status) + '; exact input artifact ' + display(run.input?.artifactId) +
    '; input kind ' + display(run.input?.kind) + '; input SHA-256 ' + display(run.input?.sha256) +
    '; duration ' + display(run.durationMs) + ' ms; settings ' + display(run.settings, 500) +
    (run.errorSummary ? '; error ' + display(run.errorSummary, 300) : ''), 1500],
  'No additional result is recorded.');

  let candidateCount = 0;
  for (const [runIndex, run] of runs.slice(0, MAX_GROUP).entries()) {
    for (const [resultIndex, result] of list(run.results).slice(0, MAX_GROUP).entries()) {
      const label = (runIndex + 1) + '.' + (resultIndex + 1);
      add('Reader result ' + label, 'Reader ' + display(run.reader) + '; result ID ' + display(result.resultId) +
        '; status ' + display(result.status) + '; output SHA-256 ' + display(result.outputSha256) +
        '; geometry artifact ' + display(result.geometryArtifactId));
      add('Reader raw text ' + label, result.rawText, MAX_RAW);
      add('Reader structured output ' + label, result.structuredOutput, MAX_DETAIL);
      add('Reader confidence ' + label, result.confidence, MAX_DETAIL);
      add('Reader geometry ' + label, result.geometry, MAX_DETAIL);
      for (const candidate of list(result.fieldCandidates)) {
        candidateCount += 1;
        if (candidateCount > MAX_CANDIDATES) continue;
        add('Reader candidate ' + display(candidate.fieldName) + ' ' + candidateCount,
          'Value ' + display(candidate.normalizedValue) + '; raw span ' + display(candidate.rawTextSpan, 1000) +
          '; confidence ' + display(candidate.confidence) + '; geometry ' + display(candidate.geometry, 500) +
          '; parser ' + display(candidate.parserVersion, 100));
      }
    }
  }
  if (candidateCount > MAX_CANDIDATES) add('Candidate limit', countLabel(candidateCount - MAX_CANDIDATES, 'additional candidate') + ' omitted from this view.');
  if (candidateCount === 0) add('Field candidates', 'No field candidates recorded.');

  const reconciliations = list(evidence.reconciliations);
  group('Reconciliations', reconciliations, (record, index) => ['Reconciliation ' + (index + 1),
    'Status ' + display(record.status) + '; method ' + display(record.method) + ' ' + display(record.version)],
  'No reconciled fields recorded.');

  let fieldCount = 0;
  for (const record of reconciliations.slice(0, MAX_GROUP)) {
    for (const field of list(record.fields)) {
      fieldCount += 1;
      if (fieldCount > MAX_FIELDS) continue;
      add('Reconciled ' + display(field.fieldName), 'Selected value ' + display(field.selectedValue) +
        '; review state ' + display(field.reviewState) + '; selected candidate ' + display(field.selectedCandidateId) +
        '; selected correction ' + display(field.selectedCorrectionId));
      for (const [index, correction] of list(field.corrections).slice(0, MAX_GROUP).entries()) {
        add('Correction ' + display(field.fieldName) + ' ' + (index + 1),
          'Prior ' + display(correction.priorValue) + '; corrected ' + display(correction.correctedValue) +
          '; actor ' + display(correction.actorIdentity) + ' (' + display(correction.actorRole) + ')' +
          '; reason ' + display(correction.reason, 500) + '; time ' + display(correction.correctedAt));
      }
    }
  }
  if (fieldCount > MAX_FIELDS) add('Reconciled field limit', countLabel(fieldCount - MAX_FIELDS, 'additional field') + ' omitted from this view.');
  if (!providers.length) add('Provider transmission', 'No online provider request is recorded for this submission.');
  if (!runs.length) add('Additional result', 'No additional result is recorded for this submission.');
  if (omitted) rows.push(['Display limit', 'Additional evidence rows were omitted from this view.']);
  return rows;
}

export function renderAdminOcrEvidence(target, evidence) {
  if (!target || typeof target.replaceChildren !== 'function' || !target.ownerDocument?.createElement) {
    throw new TypeError('An admin OCR evidence list element is required.');
  }
  const rows = adminOcrEvidenceRows(evidence);
  target.replaceChildren();
  for (const [label, value] of rows) {
    const term = target.ownerDocument.createElement('dt');
    term.textContent = label;
    const detail = target.ownerDocument.createElement('dd');
    detail.textContent = value;
    target.append(term, detail);
  }
  target.hidden = false;
  return rows.length;
}
