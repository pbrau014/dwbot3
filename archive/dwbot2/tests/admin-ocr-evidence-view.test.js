import test from 'node:test';
import assert from 'node:assert/strict';
import { adminOcrEvidenceRows, renderAdminOcrEvidence } from '../src/ui/admin-ocr-evidence-view.js';

function fixture() {
  return {
    format: 'dwbot-submission-evidence', formatVersion: 1,
    submission: { submissionId: 'sub-admin-1', status: 'review_required', participantId: 'participant-synthetic',
      event: { eventCode: 'SYNTH-1', name: 'Synthetic event', format: 'pilot', timezone: 'UTC', rulesVersion: 'draft' } },
    artifacts: [
      { artifactId: 'original-1', kind: 'original_image', sha256: 'a'.repeat(64), mediaType: 'image/png', byteLength: 128, width: 32, height: 16, parentArtifactId: null, transformation: null },
      { artifactId: 'crop-1', kind: 'derived_image', sha256: 'b'.repeat(64), mediaType: 'image/png', byteLength: 64, width: 16, height: 8, parentArtifactId: 'original-1', transformation: { name: 'crop', version: '1', parameters: { left: 2, top: 2, width: 16, height: 8 } } },
    ],
    providerRequests: [{ provider: 'OCR.Space', engine: '2', providerRequestId: 'provider-request-synthetic', endpoint: 'https://api.ocr.space/parse/image', inputSha256: 'a'.repeat(64), responseSha256: 'd'.repeat(64), status: 'succeeded', inputArtifactId: 'original-1', settings: { language: 'eng' }, usage: { pages: 1 }, responseArtifactId: 'response-1', redactedError: null }],
    readerRuns: [{
      reader: 'synthetic-reader', engineOrModel: 'fixture-model', version: '1.0', status: 'succeeded',
      input: { artifactId: 'crop-1', sha256: 'b'.repeat(64), kind: 'derived_image' }, durationMs: 27,
      settings: { language: 'eng' }, errorSummary: null,
      results: [{
        resultId: 'result-1', status: 'succeeded', rawText: 'PLAYER: Pilot\nDAMAGE: 7200',
        structuredOutput: { player: 'Pilot', damage: 7200 }, confidence: { average: 0.91 },
        geometry: [{ text: 'Pilot', left: 3, top: 4, width: 5, height: 2 }],
        outputSha256: 'c'.repeat(64), geometryArtifactId: 'geometry-1',
        fieldCandidates: [{
          candidateId: 'candidate-1', fieldName: 'player', rawTextSpan: '<img src=x onerror=alert(1)>',
          normalizedValue: 'Pilot', confidence: 0.91, geometry: { left: 3, top: 4, width: 5, height: 2 }, parserVersion: 'parser-1',
        }],
      }],
    }],
    reconciliations: [{
      recordId: 'record-1', status: 'needs_review', method: 'pending', version: 'pending',
      fields: [{
        fieldName: 'damage', selectedValue: 7200, reviewState: 'corrected',
        corrections: [{ priorValue: 7100, correctedValue: 7200, actorIdentity: 'synthetic-admin', actorRole: 'administrator', reason: 'synthetic review' }],
      }],
    }],
  };
}

test('shows provider and reader input hashes with OCR output and reconciliation evidence', () => {
  const rows = adminOcrEvidenceRows(fixture());
  const text = rows.map(([label, value]) => label + ': ' + value).join('\n');
  assert.match(text, /Provider request 1/);
  assert.match(text, /OCR\.Space/);
  assert.match(text, /https:\/\/api\.ocr\.space\/parse\/image/);
  assert.match(text, /response SHA-256 d{64}/);
  assert.match(text, /a{64}/);
  assert.match(text, /Reader run 1/);
  assert.match(text, /b{64}/);
  assert.match(text, /Reader raw text 1.1: PLAYER: Pilot/);
  assert.match(text, /Reader geometry 1/);
  assert.match(text, /Reader candidate player 1/);
  assert.match(text, /<img src=x onerror=alert\(1\)>/);
  assert.match(text, /Reconciled damage/);
  assert.match(text, /Correction damage 1/);
  assert.match(text, /crop/);
});

test('caps raw OCR text and candidate detail while preserving safe text-only rendering', () => {
  const evidence = fixture();
  evidence.readerRuns[0].results[0].rawText = 'R'.repeat(6000);
  evidence.readerRuns[0].results[0].fieldCandidates = Array.from({ length: 60 }, (_, index) => ({
    fieldName: 'player', rawTextSpan: 'candidate-' + index, normalizedValue: 'player-' + index,
  }));
  const rows = adminOcrEvidenceRows(evidence);
  const raw = rows.find(([label]) => label === 'Reader raw text 1.1');
  assert.equal(raw[1].length, 5003);
  assert.ok(rows.some(([label]) => label === 'Candidate limit'));
  const createElement = (tagName) => ({
    tagName, children: [],
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    set textContent(value) { this._textContent = value; },
    get textContent() { return this._textContent; },
  });
  const target = createElement('dl');
  target.ownerDocument = { createElement };
  const unsafe = fixture();
  unsafe.readerRuns[0].results[0].rawText = '</dd><script>window.injected=true</script>';
  renderAdminOcrEvidence(target, unsafe);
  assert.ok(target.children.some((node) => node.textContent.includes('</dd><script>')));
  assert.ok(target.children.every((node) => ['dt', 'dd'].includes(node.tagName)));
  assert.ok(target.children.every((node) => node.innerHTML === undefined));
});

test('reports missing OCR evidence and rejects malformed evidence envelopes', () => {
  const rows = adminOcrEvidenceRows({
    format: 'dwbot-submission-evidence', formatVersion: 1,
    submission: { submissionId: 'sub-empty', event: {} },
    artifacts: [], providerRequests: [], readerRuns: [], reconciliations: [],
  });
  const text = rows.map(([, value]) => value).join('\n');
  assert.match(text, /No provider requests recorded/);
  assert.match(text, /No provider requests recorded/);
  assert.match(text, /No field candidates recorded/);
  assert.throws(() => adminOcrEvidenceRows({ format: 'invalid', formatVersion: 1 }), /unsupported evidence format/i);
});

test('administrator evidence shows optional BattleResults metrics with parser lineage', () => {
  const evidence = fixture();
  evidence.replayArtifacts = [{ filename: 'synthetic.wowsreplay', sha256: 'e'.repeat(64), byteLength: 500,
    parseRuns: [{ parser: 'wows-replay-parser', parserVersion: '0.1.4', schemaBuild: '12267945', status: 'review_required',
      resultPacketCount: 1, durationMs: 3, outputSha256: 'f'.repeat(64), metadata: {}, fieldCandidates: [], identityReviews: [],
      battleResultsMetrics: [{ scope: 'player_public', metricKey: 'player_public.damage', value: 7200,
        sourcePath: 'BattleResults.players[0].stats.damage', status: 'candidate', visibility: 'admin_only',
        parser: 'wows-replay-parser', parserVersion: '0.1.4', schemaBuild: '12267945', subjectAccountDbId: '123456' }],
    }],
  }];
  const text = adminOcrEvidenceRows(evidence).map(([label, value]) => label + ': ' + value).join('\n');
  assert.match(text, /BattleResults metric 1 - player_public - player_public.damage/);
  assert.match(text, /Value 7200/);
  assert.match(text, /visibility admin_only/);
  assert.match(text, /Optional, parser-attributed/);
  assert.match(text, /Evidence-source boundary: Uploaded evidence and participant-entered values remain separate/);
});

test('administrator evidence displays separate local Map/Mode screenshot candidates and their replay comparison', () => {
  const evidence = fixture();
  evidence.mapModeOcrRuns = [{
    runId: 'local-map-mode-run', replayRunId: 'replay-parse-run', inputArtifactId: 'screenshot-artifact',
    inputSha256: 'a'.repeat(64), reader: 'local-map-mode-verifier', readerVersion: '6.0.1',
    engine: 'Tesseract.js', modelVersion: 'local-eng-model-v1', status: 'review_required',
    comparisonSource: { name: 'replay_field_candidates', version: 'parser-v1', labels: { map: 'Aegis', mode: 'Random Battle' } },
    finishedAt: '2026-11-12T18:00:00.000Z',
    fields: [
      { fieldName: 'map', status: 'candidate', relationship: 'corroborates', candidates: [{ value: 'Aegis', confidence: 0.9, geometry: { x0: 1, y0: 2, x1: 3, y1: 4 }, sourcePath: 'screenshot.map_mode_ocr', reviewState: 'review_required' }] },
      { fieldName: 'mode', status: 'conflicting', relationship: 'conflicts', candidates: [{ value: 'Ranked Battle', confidence: 0.8, geometry: null, sourcePath: 'screenshot.map_mode_ocr', reviewState: 'review_required' }] },
    ],
  }];
  const text = adminOcrEvidenceRows(evidence).map(([label, value]) => label + ': ' + value).join('\n');
  assert.match(text, /Map\/Mode run 1 - review_required/);
  assert.match(text, /screenshot SHA-256 a{64}/);
  assert.match(text, /replay_field_candidates/);
  assert.match(text, /Screenshot candidate map 1: Status candidate; relationship to replay corroborates/);
  assert.match(text, /Screenshot candidate mode 1: Status conflicting; relationship to replay conflicts/);
  assert.match(text, /review_required/);
});

test('administrator supplemental evidence shows safe python.log provenance without content or local storage paths', () => {
  const evidence = fixture();
  evidence.evidence = [{
    type: 'participant_python_log', contentSha256: '1'.repeat(64), byteLength: 4096,
    storageKey: 'participant-logs/ab/private.log', sourceRevision: 'internal revision', createdAt: '2026-11-11T12:00:00.000Z',
    retention: { class: 'participant_battle_log', expiresAt: null, state: 'present' },
    sourceMetadata: { sourcePath: 'profile/python.log', sourceLastModified: Date.parse('2026-11-11T11:00:00.000Z'), content: 'PRIVATE LOG CONTENT' },
  }];
  const text = adminOcrEvidenceRows(evidence).map(([label, value]) => label + ': ' + value).join('\n');
  assert.match(text, /Supplemental evidence 1 - participant_python_log/);
  assert.match(text, /1{64}/);
  assert.match(text, /4096 bytes/);
  assert.match(text, /source location profile\/python\.log/);
  assert.match(text, /source modification time 2026-11-11T11:00:00\.000Z/);
  assert.match(text, /participant_battle_log/);
  assert.doesNotMatch(text, /PRIVATE LOG CONTENT|participant-logs\/ab\/private\.log|internal revision/);

  evidence.evidence[0].sourceMetadata.sourcePath = 'C:\\Users\\Player\\python.log';
  const unsafePathText = adminOcrEvidenceRows(evidence).map(([, value]) => value).join('\n');
  assert.match(unsafePathText, /source location location not recorded/);
  assert.doesNotMatch(unsafePathText, /C:\\Users\\Player/);
});


