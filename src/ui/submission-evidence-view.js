const MAX_ITEMS_PER_GROUP = 20;
const MAX_FIELD_CANDIDATES = 40;
const MAX_RECONCILED_FIELDS = 80;
const MAX_DISPLAY_LENGTH = 500;
const countLabel = (count, singular, plural = singular + 's') => `${count} ${count === 1 ? singular : plural}`;

function display(value, fallback = 'not recorded') {
  if (value === null || value === undefined || value === '') return fallback;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (typeof text !== 'string') return fallback;
  return text.length > MAX_DISPLAY_LENGTH ? `${text.slice(0, MAX_DISPLAY_LENGTH)}…` : text;
}

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

function appendGroup(rows, label, items, makeRow, emptyMessage) {
  if (!items.length) {
    rows.push([label, emptyMessage]);
    return;
  }
  for (const [index, item] of items.slice(0, MAX_ITEMS_PER_GROUP).entries()) {
    rows.push(makeRow(item, index));
  }
  if (items.length > MAX_ITEMS_PER_GROUP) {
    rows.push([`${label} limit`, `${countLabel(items.length - MAX_ITEMS_PER_GROUP, 'additional item')} omitted from this view.`]);
  }
}

export function submissionEvidenceRows(evidence) {
  if (evidence?.format !== 'dwbot-submission-evidence' || ![1, 2, 3].includes(evidence.formatVersion) ||
      evidence.submission === null || typeof evidence.submission !== 'object') {
    throw new Error('Unsupported evidence format.');
  }
  const submission = evidence.submission;
  const event = submission.event || {};
  const rows = [
    ['Submission', `${display(submission.submissionId)} · ${display(submission.status)}`],
    ['Event', `${display(event.eventCode)} — ${display(event.name)} · ${display(event.format)} · ${display(event.timezone)} · rules ${display(event.rulesVersion)}`],
    ['Participant', display(submission.participantId)],
    ['Received', display(submission.receivedAt)],
  ];
  const assessment = submission.metadata?.automatic_acceptance_assessment;
  if (assessment?.reason_code === 'same_battle_conflict') {
    const fields = safeArray(assessment.conflict?.fields).filter(field =>
      ['damage','kills','credits','freeXp','xp','result','occurrence'].includes(field));
    const related = safeArray(assessment.conflict?.submissionIds).filter(id =>
      typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id)).slice(0,10);
    rows.push(['Needs review', 'This battle differs from an accepted submission. Compare ' +
      (fields.join(', ') || 'the evidence') + ' with ' + (related.join(', ') || 'the accepted result') +
      ' before making a correction. The accepted score is unchanged.']);
  }
  const duplicateReview = submission.metadata?.cross_participant_duplicate_review;
  if (duplicateReview?.status === 'needs_review' && duplicateReview.reason_code === 'replay_sha256_shared_across_participants') {
    const related = safeArray(duplicateReview.related_submissions).map((item) => item?.submissionId)
      .filter((value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value)).slice(0, 10);
    rows.push(['Needs review', `The same replay file appears in another participant’s submission${related.length ? ` (${related.join(', ')})` : ''}. A shared file is a review signal, not proof of misconduct; verify participant identity and event evidence before deciding.`]);
  }

  const artifacts = safeArray(evidence.artifacts);
  appendGroup(rows, 'Artifacts', artifacts, (artifact, index) => {
    const dimensions = artifact.width && artifact.height ? `; ${artifact.width} × ${artifact.height} pixels` : '';
    return [`Artifact ${index + 1}`, `${display(artifact.kind)}: ${display(artifact.artifactId)}; parent ${display(artifact.parentArtifactId, 'none')}; SHA-256 ${display(artifact.sha256)}; ${display(artifact.mediaType)}; ${display(artifact.byteLength)} bytes${dimensions}`];
  }, 'No image artifacts recorded.');

  const replayArtifacts = safeArray(evidence.replayArtifacts);
  appendGroup(rows, 'Original replay files', replayArtifacts, (replay, index) => [
    `Replay ${index + 1}`,
    `${display(replay.filename)}; SHA-256 ${display(replay.sha256)}; ${display(replay.byteLength)} bytes; game client ${display(replay.gameClientVersion)}; battle ${display(replay.battleTime)}; map ${display(replay.mapName)}; mode ${display(replay.gameMode)}`,
  ], 'No replay files recorded.');
  const replayRuns = replayArtifacts.flatMap((artifact) => safeArray(artifact.parseRuns));
  appendGroup(rows, 'Local replay parser runs', replayRuns, (run, index) => [
    `Replay parser run ${index + 1}`,
    `${display(run.parser)} ${display(run.parserVersion)}; status ${display(run.status)}; schema build ${display(run.schemaBuild)}; duration ${display(run.durationMs)} ms; output SHA-256 ${display(run.outputSha256)}; identity review ${display(safeArray(run.identityReviews)[0]?.status)}`,
  ], 'No replay parser run recorded.');
  const replayCandidates = replayRuns.flatMap((run) => safeArray(run.fieldCandidates));
  appendGroup(rows, 'Replay field candidates', replayCandidates.slice(0, MAX_FIELD_CANDIDATES), (candidate, index) => [
    `Replay candidate ${display(candidate.fieldName)} ${index + 1}`,
    `Value ${display(candidate.normalizedValue)}; parser source ${display(candidate.sourcePath)}; status ${display(candidate.status)}; ${display(candidate.reviewState)}; retained separately from screenshot OCR.`,
  ], 'No replay-derived field candidates recorded.');
  if (replayCandidates.length > MAX_FIELD_CANDIDATES) {
    rows.push(['Replay candidate limit', `${countLabel(replayCandidates.length - MAX_FIELD_CANDIDATES, 'additional replay candidate')} omitted from this view.`]);
  }
  if (replayCandidates.length && artifacts.length) {
    rows.push(['Evidence-source boundary', 'Replay fields and screenshot OCR fields remain separate until an authorized reconciliation review.']);
  }

  const pythonLogCandidates = safeArray(evidence.pythonLogCandidates);
  appendGroup(rows, 'python.log field candidates (not reconciled or scored)', pythonLogCandidates, (candidate) => {
    const value = candidate.status === 'mapped' ? `${display(candidate.value)} ${display(candidate.unit)}` : `no usable value (${display(candidate.status)})`;
    const note = candidate.fieldCode === 'credits' ? 'Logged Credits may include modifiers.' :
      candidate.fieldCode === 'ship_xp' ? 'Ship XP is separate from Base XP.' :
        candidate.fieldCode === 'freeXp' ? 'Free XP is a separate value.' : '';
    const locator = candidate.sourcePath ? `; ${display(candidate.sourcePath)} line ${display(candidate.sourceLineNumber)}` : '';
    const provenance = candidate.parserVersion ? `; parser ${display(candidate.parserVersion)}; mapping ${display(candidate.mappingVersion)}` : '';
    const configuration = candidate.eventConfigurationVersion
      ? `; event configuration v${display(candidate.eventConfigurationVersion)} (${display(candidate.eventConfigurationSha256)})`
      : '; event configuration provenance unavailable for this legacy candidate';
    const clientBuild = candidate.clientBuildStatus === 'provided'
      ? `; client build ${display(candidate.clientBuild)}`
      : '; client build unavailable from arena-id-only matching';
    return [`python.log · ${display(candidate.fieldCode)}`, `${value}; source ${display(candidate.source)}${locator}${provenance}${configuration}${clientBuild}${note ? `; ${note}` : ''}`];
  }, 'No policy-approved python.log candidates were stored.');
  if (pythonLogCandidates.length) {
    rows.push(['python.log review boundary', 'These values are evidence candidates only. They do not replace a participant claim, reconciled field, or score. Conflicts and corrections require the documented review path.']);
  }

  appendGroup(rows, 'Provider requests', safeArray(evidence.providerRequests), (request, index) => [
    `Provider request ${index + 1}`,
    `${display(request.provider)} engine ${display(request.engine)}; ${display(request.status)}; endpoint ${display(request.endpoint)}; input ${display(request.inputArtifactId)} SHA-256 ${display(request.inputSha256)}; provider request ID ${display(request.providerRequestId)}; response SHA-256 ${display(request.responseSha256)}`,
  ], 'No provider requests recorded.');

  const readerRuns = safeArray(evidence.readerRuns);
  appendGroup(rows, 'Reader runs', readerRuns, (run, index) => [
    `Reader run ${index + 1}`,
    `${display(run.reader)} · ${display(run.engineOrModel)} ${display(run.version)}; ${display(run.status)}; input ${display(run.input?.artifactId)}; SHA-256 ${display(run.input?.sha256)}; duration ${display(run.durationMs)} ms`,
  ], 'No OCR reader runs recorded.');

  const candidates = readerRuns.flatMap((run) => safeArray(run.results).flatMap((result) => safeArray(result.fieldCandidates)));
  appendGroup(rows, 'Field candidates', candidates.slice(0, MAX_FIELD_CANDIDATES), (candidate, index) => [
    `Candidate ${display(candidate.fieldName)} ${index + 1}`,
    `Value ${display(candidate.normalizedValue, 'not normalized')}; source text ${display(candidate.rawTextSpan)}; confidence ${display(candidate.confidence)}`,
  ], 'No field candidates recorded.');
  if (candidates.length > MAX_FIELD_CANDIDATES) {
    rows.push(['Candidate limit', `${countLabel(candidates.length - MAX_FIELD_CANDIDATES, 'additional candidate')} omitted from this view.`]);
  }

  const reconciliations = safeArray(evidence.reconciliations);
  appendGroup(rows, 'Reconciliations', reconciliations, (record, index) => [
    `Reconciliation ${index + 1}`,
    `${display(record.status)} · method ${display(record.method)} ${display(record.version)}`,
  ], 'No reconciled fields recorded.');
  let reconciledFieldCount = 0;
  for (const record of reconciliations.slice(0, MAX_ITEMS_PER_GROUP)) {
    for (const field of safeArray(record.fields)) {
      if (reconciledFieldCount >= MAX_RECONCILED_FIELDS) break;
      rows.push([
        `Reconciled ${display(field.fieldName)}`,
        `${display(field.selectedValue, 'not selected')} · ${display(field.reviewState)} · ${countLabel(safeArray(field.corrections).length, 'correction')}`,
      ]);
      reconciledFieldCount += 1;
    }
    if (reconciledFieldCount >= MAX_RECONCILED_FIELDS) break;
  }
  const totalReconciledFields = reconciliations.reduce((sum, record) => sum + safeArray(record.fields).length, 0);
  if (totalReconciledFields > MAX_RECONCILED_FIELDS) {
    rows.push(['Reconciled field limit', `${countLabel(totalReconciledFields - MAX_RECONCILED_FIELDS, 'additional field')} omitted from this view.`]);
  }

  appendGroup(rows, 'Score results', safeArray(evidence.scores), (score, index) => [
    `Stored score result ${index + 1}`,
    `${display(score.totalMicrounits)} microunits · calculation ${display(score.calculationVersion)} · rule set ${display(score.ruleSetId)}`,
  ], 'No score results recorded.');

  appendGroup(rows, 'Participant-entered reward claims (unverified)', safeArray(evidence.participantRewardClaims), (claim, index) => [
    `Manual claim ${index + 1} · ${display(claim.metricCode)}`,
    `${display(claim.value)} ${display(claim.unit)} · ${display(claim.evidenceState)} · source review acknowledged ${claim.sourceReviewAcknowledged === true ? 'yes' : 'no'} · participant ${display(claim.actorIdentity)} · entered ${display(claim.enteredAt)} · ${display(claim.reason)}`,
  ], 'No participant-entered reward claims recorded.');

  appendGroup(rows, 'Participant-entered Detailed Report metrics (supplemental; not scored)', safeArray(evidence.participantManualMetricClaims), (claim, index) => [
    `Manual metric claim ${index + 1} · ${display(claim.metricCode)}`,
    `${display(typeof claim.value === 'object' ? JSON.stringify(claim.value) : claim.value)} ${display(claim.unit)} · ${display(claim.evidenceState)} · review ${display(claim.reviewState)} · source review acknowledged ${claim.sourceReviewAcknowledged === true ? 'yes' : 'no'} · participant ${display(claim.actorIdentity)} · entered ${display(claim.enteredAt)} · ${display(claim.reason)}`,
  ], 'No participant-entered Detailed Report metrics recorded.');

  appendGroup(rows, 'Additional evidence', safeArray(evidence.evidence), (item, index) => [
    `Evidence ${index + 1}`,
    `${display(item.type)} · SHA-256 ${display(item.contentSha256)} · source ${display(item.sourceRevision)}`,
  ], 'No additional evidence records.');

  return rows;
}

export function formatSubmissionEvidenceReport(evidence) {
  const rows = submissionEvidenceRows(evidence);
  return [
    'DWBOT submission evidence',
    'This summary contains event/participant references, replay-derived candidates, and screenshot OCR evidence. Handle it under the event owner’s approved retention and access rules.',
    '',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
  ].join('\n');
}

export function renderSubmissionEvidence(target, evidence) {
  if (!target || typeof target.replaceChildren !== 'function' || !target.ownerDocument?.createElement) {
    throw new TypeError('An evidence list element is required.');
  }
  const rows = submissionEvidenceRows(evidence);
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
