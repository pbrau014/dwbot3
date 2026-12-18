import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSubmissionEvidenceReport, renderSubmissionEvidence, submissionEvidenceRows } from '../src/ui/submission-evidence-view.js';

test('formats source-linked submission evidence without discarding field conflicts or score provenance', () => {
  const evidence = {
    format: 'dwbot-submission-evidence',
    formatVersion: 1,
    submission: {
      submissionId: 'sub-1', status: 'stored', receivedAt: '2026-11-08T14:00:00Z', participantId: 'participant-1',
      event: { eventCode: 'PILOT-1', name: 'Synthetic pilot', format: 'pilot', timezone: 'UTC', rulesVersion: 'draft-1' },
    },
    artifacts: [
      { artifactId: 'artifact-original', kind: 'original_image', sha256: 'a'.repeat(64), mediaType: 'image/png', byteLength: 128, width: 32, height: 16 },
      { artifactId: 'artifact-crop', parentArtifactId: 'artifact-original', kind: 'crop', sha256: 'b'.repeat(64), mediaType: 'image/png', byteLength: 64, width: 16, height: 8 },
    ],
    providerRequests: [{ provider: 'OCR.Space', engine: '2', status: 'succeeded', inputArtifactId: 'artifact-original' }],
    readerRuns: [{
      reader: 'synthetic-reader', engineOrModel: 'fixture', version: '1', status: 'succeeded',
      input: { artifactId: 'artifact-original', sha256: 'a'.repeat(64) },
      results: [{ fieldCandidates: [{ fieldName: 'player', normalizedValue: 'Pilot', rawTextSpan: '<img src=x onerror=alert(1)>', confidence: 0.8 }] }],
    }],
    reconciliations: [{ status: 'needs_review', fields: [{ fieldName: 'player', selectedValue: null, reviewState: 'conflict', corrections: [] }] }],
    scores: [{ calculationVersion: 'fixture-v1', totalMicrounits: 1234, ruleSetId: 'unapproved-fixture' }],
    evidence: [{ type: 'reader_response', contentSha256: 'c'.repeat(64), sourceRevision: 'synthetic-fixture' }],
  };

  const rows = submissionEvidenceRows(evidence);
  const text = rows.map(([label, value]) => `${label}: ${value}`).join('\n');
  assert.match(text, /sub-1 · stored/);
  assert.match(text, /original_image: artifact-original/);
  assert.match(text, /crop: artifact-crop; parent artifact-original/);
  assert.match(text, /OCR\.Space/);
  assert.match(text, /input artifact-original/);
  assert.match(text, /Candidate player 1: Value Pilot;/);
  assert.match(text, /<img src=x onerror=alert\(1\)>/);
  assert.match(text, /Reconciled player: not selected · conflict/);
  assert.match(text, /Stored score result 1: 1234 microunits · calculation fixture-v1 · rule set unapproved-fixture/);
  assert.match(text, /reader_response/);
});

test('reports absent OCR, reconciliation, and score data explicitly and rejects unknown evidence envelopes', () => {
  const rows = submissionEvidenceRows({
    format: 'dwbot-submission-evidence',
    formatVersion: 1,
    submission: { submissionId: 'sub-empty', status: 'stored', event: {} },
    artifacts: [], providerRequests: [], readerRuns: [], reconciliations: [], scores: [], evidence: [],
  });
  const text = rows.map(([, value]) => value).join('\n');
  assert.match(text, /No image artifacts recorded/);
  assert.match(text, /No provider requests recorded/);
  assert.match(text, /No OCR reader runs recorded/);
  assert.match(text, /No reconciled fields recorded/);
  assert.match(text, /No score results recorded/);
  assert.throws(() => submissionEvidenceRows({ format: 'unknown', formatVersion: 99 }), /unsupported evidence format/i);
});

test('shows cross-participant shared replay hashes as a review signal without alleging misconduct', () => {
  const rows = submissionEvidenceRows({
    format: 'dwbot-submission-evidence', formatVersion: 3,
    submission: { submissionId: 'sub-shared', status: 'review_required', event: {}, metadata: {
      cross_participant_duplicate_review: { status: 'needs_review', reason_code: 'replay_sha256_shared_across_participants',
        related_submissions: [{ submissionId: 'sub-related', participantId: 'participant-other' }] },
    } },
    artifacts: [], providerRequests: [], readerRuns: [], reconciliations: [], scores: [], evidence: [],
  });
  const row = rows.find(([label]) => label === 'Needs review');
  assert.ok(row);
  assert.match(row[1], /sub-related/);
  assert.match(row[1], /not proof of misconduct/);
});

test('shows policy-approved python.log candidates with distinct Ship XP and Credits cautions', () => {
  const rows = submissionEvidenceRows({
    format: 'dwbot-submission-evidence', formatVersion: 3,
    submission: { submissionId: 'sub-log', status: 'review_required', event: {} },
    artifacts: [], providerRequests: [], readerRuns: [], reconciliations: [], scores: [], evidence: [],
    pythonLogCandidates: [
      { fieldCode: 'credits', value: 99809, unit: 'credits', status: 'mapped', source: 'python.log', sourcePath: 'data.economicCurrency[subtype=credits].amount', sourceLineNumber: 9, parserVersion: '0.1.4', mappingVersion: 'python-log-crosswalk-2026-11-12.v1' },
      { fieldCode: 'ship_xp', value: 9016, unit: 'ship_xp', status: 'mapped', source: 'python.log', parserVersion: '0.1.4', mappingVersion: 'python-log-crosswalk-2026-11-12.v1' },
      { fieldCode: 'freeXp', value: 143, unit: 'free_xp', status: 'mapped', source: 'python.log', parserVersion: '0.1.4', mappingVersion: 'python-log-crosswalk-2026-11-12.v1' },
    ],
  });
  const text = rows.map(([label, value]) => `${label}: ${value}`).join('\n');
  assert.match(text, /python\.log · credits: 99809 credits; source python\.log; .*line 9; parser 0\.1\.4/);
  assert.match(text, /Logged Credits may include modifiers/);
  assert.match(text, /python\.log · ship_xp: 9016 ship_xp; source python\.log/);
  assert.match(text, /Ship XP is separate from Base XP/);
  assert.match(text, /Free XP is a separate value/);
  assert.match(text, /python\.log review boundary/);
  assert.match(text, /These values are evidence candidates only/);
});

test('renders untrusted candidate text through text nodes and bounds reconciled field rows', () => {
  const createElement = (tagName) => ({
    tagName,
    children: [],
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    set textContent(value) { this._textContent = value; },
    get textContent() { return this._textContent; },
  });
  const document = { createElement };
  const target = createElement('dl');
  target.ownerDocument = document;
  const unsafeText = '</dd><script>window.injected=true</script>';
  const evidence = {
    format: 'dwbot-submission-evidence', formatVersion: 1,
    submission: { submissionId: 'sub-safe', status: 'stored', event: {} },
    artifacts: [], providerRequests: [],
    readerRuns: [{ results: [{ fieldCandidates: [{ fieldName: 'player', rawTextSpan: unsafeText }] }] }],
    reconciliations: [{ fields: Array.from({ length: 100 }, (_, index) => ({ fieldName: `field-${index}`, selectedValue: index, reviewState: 'pending' })) }],
    scores: [], evidence: [],
  };
  const rowCount = renderSubmissionEvidence(target, evidence);
  assert.ok(rowCount > 0);
  assert.equal(target.hidden, false);
  assert.ok(target.children.some((node) => node.textContent.includes(unsafeText)));
  assert.ok(target.children.every((node) => ['dt', 'dd'].includes(node.tagName)));
  assert.ok(target.children.some((node) => node.textContent.includes('20 additional fields omitted')));
  assert.ok(target.children.every((node) => node.innerHTML === undefined));
});

test('creates a plain-text evidence report from the authorized display fields without file paths or tokens', () => {
  const evidence = {
    format: 'dwbot-submission-evidence', formatVersion: 1,
    submission: { submissionId: 'sub-export', status: 'stored', event: { eventCode: 'PILOT-1', name: 'Example event' } },
    artifacts: [{ artifactId: 'artifact-1', kind: 'original_image', sha256: 'd'.repeat(64), mediaType: 'image/png', byteLength: 10 }],
    providerRequests: [], readerRuns: [], reconciliations: [], scores: [], evidence: [],
  };
  const report = formatSubmissionEvidenceReport(evidence);
  assert.match(report, /^DWBOT submission evidence\n/);
  assert.match(report, /sub-export · stored/);
  assert.match(report, /SHA-256 d{64}/);
  assert.doesNotMatch(report, /storageKey|C:\\\\Users|api[_ -]?key|discord[_ -]?token/i);
});

test('review identifies competing battle fields and the accepted submission',()=>{
  const rows=submissionEvidenceRows({format:'dwbot-submission-evidence',formatVersion:1,submission:{metadata:{automatic_acceptance_assessment:{
    reason_code:'same_battle_conflict',conflict:{fields:['damage','private'],submissionIds:['prior-result']}
  }}}});
  const review=rows.find(([key])=>key==='Needs review')[1];
  assert.match(review,/damage.*prior-result/);
  assert.doesNotMatch(review,/private/);
});
