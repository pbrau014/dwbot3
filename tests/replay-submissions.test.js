import { createPublishedFixtureService } from '../src/application/published-fixture-service.js';
import { captureGameOpeningSnapshot } from '../src/persistence/game-opening-snapshot.js';
import { publishedFixturePolicy } from '../src/domain/published-fixtures.js';
import { FIXED_METRIC_TIEBREAKS } from '../src/domain/fixture-standings.js';
import { createRoundCalculationService } from '../src/application/round-calculation.js';
import { loadBundledShipCatalogs } from '../src/replay/bundled-ship-catalogs.js';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { createReplayArtifactsRepository } from '../src/persistence/replay-artifacts-repository.js';
import { createReplaySubmissionService } from '../src/application/replay-submissions.js';
import { startLocalServer } from '../src/runtime/http-server.js';
import { storeReplayResultOutput } from '../src/replay/replay-artifact-storage.js';
import { REPLAY_SCORE_EXTRACTION_ENABLED } from '../src/config/runtime-feature-state.js';
import { syntheticPng } from './helpers/synthetic-images.js';
import { createMetricCollectionPolicy, getDefaultMetricPolicyAnswers } from '../src/scoring/metric-catalog.js';

function replayBytes(payload = 'synthetic replay') { return Buffer.concat([Buffer.from([0x12, 0x32, 0x34, 0x11]), Buffer.from(payload)]); }

async function withSetup(fn, { consent = false } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-replay-submit-'));
  const opened = openDatabase({ dataDir });
  const now = new Date().toISOString();
  opened.db.prepare(
    'INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, consent_notice_version, consented_at, deletion_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('p1', 'synthetic', 'Synthetic Pilot', now, now, consent ? 'notice-v1' : null, consent ? now : null, 'active');
  opened.db.prepare("INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('r1', 'pending', 'pending', ?, 'draft')")
    .run('a'.repeat(64));
  opened.db.prepare("INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', 'active', 'pending', 'r1', ?, ?)")
    .run(now, now);
  opened.db.prepare("INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)").run(now);
  try { await fn({ dataDir, opened }); }
  finally { opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

const reviewBrowser=process.env.DWBOT_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);

for(const typed of [false,true])test('organizer browser confirms one of multiple originals through the local review endpoint'+(typed?' and corrects a disputed field':''),
  {skip:reviewBrowser?false:'Set DWBOT_TEST_BROWSER to run Chromium'},async()=>withSetup(async({opened,dataDir})=>{
  const metadata={automatic_acceptance_assessment:{reason_code:'same_battle_conflict',
    conflict:{fields:['damage'],submissionIds:['first','second'],...(typed?{replayRunId:'disputed-run'}:{})}}};
  for(const id of ['first','second','incoming']){
    opened.db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES(?,'e1','p1',?,?,?,?)")
      .run(id,id,id==='incoming'?'review_required':'completed',new Date().toISOString(),JSON.stringify(id==='incoming'?metadata:{}));
  }
  if(typed){
    opened.db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES('old','second','v1','complete',?,'synthetic','v1')").run(new Date().toISOString());
    opened.db.exec("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,review_state) VALUES('old','damage','700','populated')");
  }
  const app=await startLocalServer({opened,dataDir,resolveLocalActor:async()=>({identity:'windows:'+os.userInfo().username,role:'administrator'})});
  const headers={origin:app.origin,'content-type':'application/json'};
  const calls=[];
  const proxy=createServer(async(req,res)=>{
    try{
      if(req.url==='/'){
        res.setHeader('Content-Type','text/html');
        res.end(`<section id="panel"></section><script type="module">
          import {showReviewedScoreAction} from '/assets/admin-correction-targets.js';
          const requestJson=async(url,options)=>{const r=await fetch(url,options);if(!r.ok)throw Error();return r.json()};
          const evidence=await requestJson('/api/submissions/incoming/evidence');
          await showReviewedScoreAction(evidence.submission,document.querySelector('#panel'),{sessionToken:true,requestJson});
          if(${typed}){
            const target=document.querySelector('select');
            target.value='second';target.dispatchEvent(new Event('change'));
            const choice=document.querySelector('[aria-label="Decision for damage"]');
            choice.value='correct';choice.dispatchEvent(new Event('change'));
            const value=document.querySelector('[aria-label="Corrected damage"]');
            if(value.value!=='700'||value.type!=='number')throw Error();
            value.value='0';
            const form=document.querySelector('form');
            if(form.checkValidity())throw Error();
            form.querySelector('input[type="text"]').value='Zero confirmed by organizer';
            window.confirm=()=>true;form.requestSubmit();
            document.body.dataset.clicked='yes';
          }else{
          const select=document.querySelector('select'),button=document.querySelector('button');
          if(!button.disabled)throw Error();
          select.value='second';select.dispatchEvent(new Event('change'));
          window.confirm=()=>false;button.click();
          window.confirm=()=>true;button.click();
          if(!select.disabled||!button.disabled)throw Error();
          document.body.dataset.clicked='yes';
          }
        </script>`);return;
      }
      if(!['/assets/admin-correction-targets.js','/api/submissions/incoming/evidence','/api/submissions/incoming/reviewed-score'].includes(req.url)){
        res.writeHead(404).end();return;
      }
      let body='';
      for await(const chunk of req)body+=chunk;
      if(req.method==='POST')calls.push(JSON.parse(body));
      const response=await fetch(app.origin+req.url,{method:req.method,headers,body:body||undefined});
      res.writeHead(response.status,{'content-type':response.headers.get('content-type')}).end(await response.text());
    }catch{res.writeHead(500).end();}
  });
  try{
    const session=await fetch(app.origin+'/api/session',{method:'POST',headers,body:JSON.stringify({launchToken:app.launchToken})});
    assert.equal(session.status,201);
    headers['x-dwbot-session-token']=(await session.json()).sessionToken;
    await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
    const {stdout}=await promisify(execFile)(reviewBrowser,['--headless','--disable-background-networking','--disable-extensions',
      '--no-first-run','--disable-sync','--disable-gpu','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--user-data-dir='+path.join(dataDir,'review-browser'),'--virtual-time-budget=5000','--dump-dom',
      'http://127.0.0.1:'+proxy.address().port+'/'],{windowsHide:true,timeout:30000});
    if(typed){
      assert.equal(calls.length,1,stdout.slice(0,700));
      assert.match(calls[0].decision.revision,/^[0-9a-f]{64}$/);
      assert.deepEqual(calls[0].decision.choices,[{field:'damage',action:'correct',value:0}]);
      assert.equal(opened.db.prepare("SELECT corrected_value_json FROM human_corrections WHERE record_id='old'").get().corrected_value_json,'0');
    }else assert.deepEqual(calls,[{confirmed:true,originalId:'second',reviewedIds:['first','second']}]);
    assert.match(stdout,/data-clicked="yes"/);
    assert.match(stdout,typed?/Decision recorded. Assign the retained submission/:/Original retained. Assign the retained submission/);
    assert.deepEqual(opened.db.prepare("SELECT submission_id FROM submissions WHERE status='completed'").all().map(row=>row.submission_id),['second']);
  }finally{proxy.close();await app.close();}
}));

function parserResult(overrides = {}) {
  return {
    parser: {
      name: 'wows-replay-parser', version: '0.1.4', schemaBuild: '13533378',
      schemaSourceRepository: 'https://github.com/padtrack/wows-constants',
      schemaSourcePath: 'data/versions/13533378.json',
      schemaSourceSha256: '3b6a89314a81507b4f58a8de9b48731cefa70b37f62e32f482f655e802102e97',
    },
    replay: {
      complete: true, gameVersion: '15.10.0.13533378', mapName: 'spaces/test', mapDisplayName: 'Test Map',
      battleStart: '2026-11-08T12:00:00', gameType: 'RandomBattle', gameMode: 7,
      playerName: 'Synthetic Pilot', ownAccountDbId: '123456', battleResultsPacketCount: 1,
      ownStats: { team_id: 1, damage: 45231, exp: 1234 }, common: { winner_team_id: 1 },
      ...overrides,
    },
    rawResultBytes: Buffer.from('{"synthetic":true}'),
  };
}

const parser = { async parse() { return parserResult(); } };
const replayParsingHold = REPLAY_SCORE_EXTRACTION_ENABLED ? false : 'Replay score extraction is intentionally held; replay files are evidence only.';

test('stores replay locally as evidence without invoking the held score parser', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    let parserCalls = 0;
    const service = createReplaySubmissionService({ opened, parser: { async parse() { parserCalls += 1; return parserResult(); } }, consentNoticeVersion: 'notice-v1' });
    const bytes = replayBytes();
    const result = await service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'replay-1',
      replay: { bytes, filename: 'battle.wowsreplay', declaredMediaType: 'application/octet-stream' },
    });
    assert.equal(result.status, 'review_required');
    assert.equal(result.replayParsed, false);
    assert.equal(result.parseStatus, 'unavailable');
    assert.equal(parserCalls, 0);
    assert.equal(result.duplicate, false);
    const replayRow = opened.db.prepare('SELECT * FROM replay_artifacts WHERE replay_artifact_id = ?').get(result.replayArtifactId);
    assert.equal(replayRow.sha256.length, 64);
    assert.equal(replayRow.original_filename, 'battle.wowsreplay');
    assert.equal(await fs.readFile(path.join(opened.artifactsPath, ...replayRow.storage_key.split('/'))).then((value) => value.equals(bytes)), true);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM replay_parse_runs').get().count, 1);
    const runRow = opened.db.prepare('SELECT parser_name, parser_version, status, redacted_error_code, metadata_json FROM replay_parse_runs').get();
    assert.equal(runRow.parser_name, 'replay-score-extraction-held');
    assert.equal(runRow.parser_version, 'not-run');
    assert.equal(runRow.status, 'unavailable');
    assert.equal(runRow.redacted_error_code, 'replay_score_extraction_on_hold');
    const runMetadata = JSON.parse(runRow.metadata_json);
    assert.equal(runMetadata.eligibilityAssessment.eligible, false);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM replay_field_candidates').get().count, 10);
    assert.equal(opened.db.prepare("SELECT candidate_status FROM replay_field_candidates WHERE field_name = 'credits'").get().candidate_status, 'missing');
    assert.equal(opened.db.prepare("SELECT candidate_status FROM replay_field_candidates WHERE field_name = 'xp'").get().candidate_status, 'missing');
    assert.equal(opened.db.prepare("SELECT verification_status FROM replay_identity_reviews").get().verification_status, 'pending');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM provider_requests').get().count, 0);
    assert.equal(opened.db.prepare('SELECT status FROM submissions WHERE submission_id = ?').get(result.submissionId).status, 'review_required');
    const secondParticipant='p2';
    const duplicateAt = new Date().toISOString();
    opened.db.prepare('INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES (?,?,?,?,?,?)')
      .run(secondParticipant,'synthetic-second','Synthetic Second',duplicateAt,duplicateAt,'active');
    opened.db.prepare('INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES (?,?,?,?)')
      .run('e1',secondParticipant,'participant',duplicateAt);
    const shared = await service.submitScoreCollection({
      eventId: 'e1', participantId: secondParticipant, idempotencyKey: 'shared-replay-synthetic',
      replay: { bytes, filename: 'shared-battle.wowsreplay' },
    });
    assert.equal(shared.status, 'review_required');
    assert.equal(parserCalls, 0);
    for (const submissionId of [result.submissionId, shared.submissionId]) {
      const metadata = JSON.parse(opened.db.prepare('SELECT event_metadata_json FROM submissions WHERE submission_id=?').get(submissionId).event_metadata_json);
      assert.equal(metadata.cross_participant_duplicate_review.status, 'needs_review');
    }
    assert.equal(opened.db.prepare("SELECT count(*) AS n FROM admin_audit_events WHERE action='submission.shared_replay_hash.flagged'").get().n, 1);
    assert.equal(dataDir.includes('OneDrive'), false);
  });
});

test('same replay and request key resolves idempotently; different replay conflicts', async () => {
  await withSetup(async ({ opened }) => {
    const service = createReplaySubmissionService({ opened, parser, consentNoticeVersion: 'notice-v1' });
    const first = await service.submitScoreCollection({ eventId: 'e1', participantId: 'p1', idempotencyKey: 'same', replay: { bytes: replayBytes(), filename: 'battle.wowsreplay' } });
    const duplicate = await service.submitScoreCollection({ eventId: 'e1', participantId: 'p1', idempotencyKey: 'same', replay: { bytes: replayBytes(), filename: 'battle.wowsreplay' } });
    assert.equal(duplicate.submissionId, first.submissionId);
    assert.equal(duplicate.duplicate, true);
    await assert.rejects(() => service.submitScoreCollection({ eventId: 'e1', participantId: 'p1', idempotencyKey: 'same', replay: { bytes: replayBytes('different'), filename: 'battle.wowsreplay' } }), /idempotency/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 1);
  });
});

test('raw participant logs are rejected before creating a submission or evidence record', async () => {
  await withSetup(async ({ opened }) => {
    const service = createReplaySubmissionService({ opened, consentNoticeVersion: 'notice-v1' });
    await assert.rejects(service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'raw-log-rejected',
      battleLog: { filename: 'python.log', bytes: Buffer.from('private synthetic content') },
    }), /Full battle logs are no longer accepted/);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM evidence_records').get().count, 0);
  });
});

import { renderAdminManualClaimReview } from '../src/ui/admin-manual-claim-review-view.js';

test('organizer HTTP import and approval satisfy required log evidence for a fresh participant replay', async () => {
  await withSetup(async ({ opened, dataDir }) => {
    const { db } = opened;
    const time = '2026-11-08T12:00:00.000Z';
    const items = ['personal_score', 'team_score', 'detailed_report', 'credits_xp', 'replay', 'python_log']
      .map(id => ({ id, status: ['replay', 'python_log'].includes(id) ? 'required' : 'optional' }));
    const config = JSON.stringify({ rulePackage: { evidenceCollectionPolicy: { schemaVersion: 1,
      scope: 'tournament_wide', status: 'host_selected_policy_tournament_wide', items } } });
    const hash = createHash('sha256').update(config).digest('hex');
    db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('log-draft','v1','{}','complete_for_host_review','admin','admin',?,?,?)").run(time,time,time);
    db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('log-review','log-draft',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(hash,time);
    db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('log-confirm','log-draft',1,'v1','v1',?,'log-review',?,'admin',?)").run(hash,hash,time);
    db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES('log-config','e1',1,'log-confirm',?,?,'admin',?,'Synthetic original log')").run(config,hash,time);
    db.prepare("INSERT INTO event_games(game_id,event_id,event_configuration_id,round_number,game_number,score_kind,starts_at,ends_at,map_name,battle_mode,status,created_at,primary_metric) VALUES('log-game','e1','log-config',1,1,'damage','2026-11-08T11:00:00.000Z','2026-11-08T13:00:00.000Z','spaces/test','RandomBattle','planned',?,'damage')").run(time);
    db.exec('BEGIN IMMEDIATE');
    captureGameOpeningSnapshot({ db, eventId: 'e1', gameId: 'log-game', openedAt: time });
    db.prepare("UPDATE event_games SET status='closed',closed_at=? WHERE game_id='log-game'").run(time);
    db.exec('COMMIT');
    opened.repositories.participantGameAccounts.recordVerified({ participantId: 'p1', realm: 'NA',
      accountDbId: '123456', verifiedBy: 'admin', evidenceReference: 'synthetic test account' });

    const {startParticipantViewer} = await import('../src/participant-viewer/server.js');
    const {startParticipantReadOnlyGatewayServer} = await import('../src/runtime/participant-read-only-gateway-server.js');
    const {encodeReplaySubmissionPackage} = await import('../src/domain/replay-submission-package.js');
    let reader, gateway;
    db.exec("UPDATE participants SET discord_user_id='pilot:e1:one' WHERE participant_id='p1'");
    let actor = { identity: 'windows:' + os.userInfo().username, role: 'administrator' };
    const app = await startLocalServer({ opened, dataDir, resolveLocalActor: async () => actor,
      participantGatewayPublicUrl:'https://reader.example.test',participantGatewayPort:0,
      participantGatewayRouteReadiness:{getStatus:()=>({state:'ready',routeState:'ready'})},
      startParticipantReadOnlyGatewayServer:async options => (gateway = await startParticipantReadOnlyGatewayServer(options)),
      apiServices:{publicTournamentProjection:{buildPreview:()=>({event:{eventCode:'SYN1'},
        view:{evidenceRequirements:{scope:'tournament_wide',items}}})}},
      replayParser: { getOrganizerReplayOccurrence: async () => ({
        realm: 'NA', accountDbId: '123456', arenaUniqueId: '123', mapName: 'spaces/test',
        battleMode: 'RandomBattle', battleStartUtc: time,
      }) },
    });
    try {
      const session = await fetch(app.origin + '/api/session', { method: 'POST',
        headers: { origin: app.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ launchToken: app.launchToken }) });
      assert.equal(session.status, 201);
      const token = (await session.json()).sessionToken;
      const inviteResponse = await fetch(app.origin+'/api/events/e1/participants/p1/viewer-invites',{method:'POST',
        headers:{origin:app.origin,'content-type':'application/json','x-dwbot-session-token':token},body:'{}'});
      assert.equal(inviteResponse.status,201);
      const {code} = await inviteResponse.json();
      let authorization, fileSends = 0;
      reader = await startParticipantViewer({gatewayUrl:'https://reader.example.test',eventCode:'SYN1',
        fetchImpl:(url,init)=>{
          if (url.endsWith('/replay-submissions')) fileSends++;
          if (init.headers?.authorization) authorization=init.headers.authorization;
          return fetch(gateway.baseUrl+new URL(url).pathname,init);
        }});
      const launch = {'x-dwbot-viewer-launch-token':reader.launchUrl.split('#launch=')[1]};
      const exchange = await fetch(reader.origin+'/api/exchange',{method:'POST',
        headers:{...launch,'content-type':'application/json'},body:JSON.stringify({eventCode:'SYN1',code})});
      assert.equal(exchange.status,201);
      const deliver = async (id,payload,retry=false) => {
        const response = await fetch(reader.origin+'/api/replay-submissions',{method:'POST',
          headers:{...launch,'content-type':'application/vnd.dwbot.replay-package','x-dwbot-event-code':'SYN1',
            ...(retry?{'x-dwbot-retry':'yes'}:{}),'x-dwbot-idempotency-key':id,...(payload.replay?{'x-dwbot-confirm-replay':'yes'}:{}),...(payload.gameId?{'x-dwbot-occurrence-id':payload.gameId}:{})},
          body:encodeReplaySubmissionPackage(payload)});
        const result = await response.json();
        assert.equal(response.status,202,result.error);
        return result;
      };
      const replay = {replay:{filename:'battle.wowsreplay',bytes:replayBytes()}};
      const blocked = await fetch(reader.origin+'/api/replay-submissions',{method:'POST',headers:{...launch,
        'content-type':'application/vnd.dwbot.replay-package','x-dwbot-event-code':'SYN1',
        'x-dwbot-idempotency-key':'direct-replay-synthetic'},body:encodeReplaySubmissionPackage(replay)});
      assert.equal(blocked.status,415);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submissions').get().n,0);
      const upload = await deliver('direct-replay-synthetic',replay);
      assert.equal(upload.status,'replay_received');
      const check = (submissionId,extra={},auth=authorization) => fetch(gateway.baseUrl+'/v1/receipt-status',{
        method:'POST',headers:{authorization:auth,'content-type':'application/json'},
        body:JSON.stringify({eventCode:'SYN1',submissionId,...extra})});
      assert.equal((await check('direct-replay-synthetic',{},'')).status,401);
      assert.equal((await check('direct-replay-synthetic',{participantId:'p1'})).status,400);
      assert.equal((await check('missing-request-reference')).status,404);
      const recovered = await (await check('direct-replay-synthetic')).json();
      assert.deepEqual(Object.keys(recovered).sort(),['recordId','scoreStatus','status','submissionId','submissionStatus','totalMicrounits']);
      assert.equal(recovered.recordId,upload.recordId);
      assert.equal(recovered.totalMicrounits,null);
      assert.equal(db.prepare('SELECT count(*) AS n FROM participant_replay_delivery').get().n,1);
      assert.equal((await deliver('direct-replay-synthetic',replay,true)).recordId,upload.recordId);
      assert.equal(fileSends,1);
      assert.equal((await (await check('direct-replay-synthetic',{requestSha256:'0'.repeat(64)})).json()).status,'conflict');
      assert.equal((await deliver('direct-replay-synthetic',replay)).recordId,upload.recordId);
      const endpoint = app.origin+'/api/submissions/'+upload.recordId+'/organizer-log-evidence';
      const query = new URLSearchParams({ eventId: 'e1', participantId: 'p1', gameId: 'log-game', realm: 'NA', filename: 'python.log' });
      const log = Buffer.from("[SysMessagesFactory] Got message: {'type': 'BattleResults', 'data': {'arenaUniqueID': 123, 'damage': 37194}}");
      const post = (url, body, type) => fetch(url, { method: 'POST', body,
        headers: { origin: app.origin, 'x-dwbot-session-token': token, 'content-type': type } });
      const importLog = () => post(endpoint + '?' + query, log, 'application/octet-stream');
      const refresh = (body={confirmed:true})=>post(endpoint.replace('organizer-log-evidence','reviewed-score'),JSON.stringify(body),'application/json');
      const administrator = actor;
      actor = { identity: 'synthetic-participant', role: 'participant' };
      assert.equal((await refresh()).status,403);
      assert.equal((await importLog()).status, 403);
      actor = administrator;
      assert.equal((await refresh({confirmed:true,eventId:'spoof'})).status,400);
      assert.equal((await importLog()).status, 415);
      const readerClaim = async arenaId => {
        const response = await deliver('reader-measurement-' + arenaId,{gameId:'log-game',scoreMetrics:{damage:37194},arenaId});
        const status = await (await check('reader-measurement-'+arenaId)).json();
        assert.equal(status.status,'score_received');
        assert.equal(status.recordId,response.recordId);
        assert.equal(Object.hasOwn(status,'scoreMetrics'),false);
        return opened.repositories.participantManualMetricClaims.listReviewQueue({eventId:'e1'})
          .find(item => item.submissionId === response.recordId);
      };
      const match = await readerClaim('123');
      const mismatch = await readerClaim('124');
      const claims = opened.repositories.participantManualMetricClaims;
      assert.equal(claims.getReaderEvidenceState(match).verified,false);
      const requestMeasurement = measurement => post(endpoint, JSON.stringify({eventId:'e1', participantId:'p1',
        gameId:'log-game', realm:'NA', measurement}), 'application/json');
      assert.equal((await requestMeasurement({arenaId:'123',metric:'damage',value:37195})).status,409);
      const imported = await requestMeasurement(null);
      const receipt = await imported.json();
      assert.equal(imported.status, 201, JSON.stringify(receipt));
      assert.equal(receipt.value, 37194);
      assert.equal(receipt.matchedReader,true);
      assert.equal(receipt.originalRetained, false);
      const approved = await post(endpoint + '/approve', JSON.stringify({
        receiptId: receipt.auditEventId, reason: 'Matched the organizer original log to the frozen game',
      }), 'application/json');
      const approval = await approved.json();
      assert.equal(approved.status, 200, JSON.stringify(approval));
      assert.equal(approval.status, 'approved_for_round_scoring');
      assert.equal(claims.getReaderEvidenceState(match).verified,true);
      assert.equal(claims.getReaderEvidenceState(mismatch).verified,false);
      const queue = await fetch(app.origin+'/api/participant-reward-claims?eventId=e1',{headers:{
        origin:app.origin,'x-dwbot-session-token':token}});
      assert.equal(queue.status,200);
      const {items:reviewItems}=await queue.json();
      const matched = reviewItems.find(item=>item.claimId===match.claimId);
      assert.equal(matched.canAcceptForScore,true);
      assert.equal(reviewItems.find(item=>item.claimId===mismatch.claimId).canAcceptForScore,false);
      const decisions = [{claimId:matched.claimId,decision:'accepted_for_score',reason:'Checked against the frozen replay',sourceComparisonReviewed:true}];
      const review = {async review({claimId,...body}) {
        const response=await post(app.origin+'/api/participant-reward-claims/'+claimId+'/review',JSON.stringify(body),'application/json');
        assert.equal(response.status,200);
        return response.json();
      }};
      const elements=[];
      const document={createElement(tag){const element={tag,children:[],append(...nodes){this.children.push(...nodes);},
        add(node){this.children.push(node);},replaceChildren(){this.children=[];},setAttribute(){},
        addEventListener(type,handler){this[type]=handler;}};elements.push(element);return element;},
        createTextNode(textContent){return {textContent};}};
      let saved;
      renderAdminManualClaimReview(document.createElement('div'),[matched],{document,async requestJson(url,{body}){
        assert.equal(url,'/api/participant-reward-claims/'+matched.claimId+'/review');
        saved=await review.review({claimId:matched.claimId,...JSON.parse(body)});
        return saved;
      }});
      assert.equal(elements.find(element=>element.tag==='option'&&element.value==='accepted_for_score').disabled,false);
      elements.find(element=>element.tag==='select').value='accepted_for_score';
      elements.find(element=>element.tag==='textarea').value=decisions[0].reason;
      elements.find(element=>element.tag==='input').checked=true;
      await elements.find(element=>element.tag==='form').submit({preventDefault(){}});
      assert.equal(saved?.reviewState,'accepted_for_score');
      assert.equal(saved.refresh.status,'blocked');
      assert.deepEqual(await (await refresh()).json(),{status:'blocked'});
      assert.equal((await review.review(decisions[0])).reused,true);
      const [assignment] = opened.repositories.eventGames.getRoundEvidence({ eventId: 'e1', roundNumber: 1 }).assignments;
      assert.deepEqual(assignment.evidenceBlockers, []);
      assert.equal(assignment.organizerLogEvidence.receiptId, receipt.auditEventId);
      assert.deepEqual(assignment.physicalEvidence.map(item => item.category), ['replay', 'python_log']);
      assert.match(assignment.scoringAuthoritySha256, /^[a-f0-9]{64}$/);
      const retained = db.prepare("SELECT storage_key FROM evidence_records WHERE evidence_type='participant_python_log'").get();
      assert.equal(retained, undefined);
    } finally {
      await reader?.close();
      await app.close();
    }
  });
});

test('participant viewer requires and stores the complete python.log as separate hashed evidence', { skip: 'Legacy raw-log intake is on hold; score-only submission is covered separately.' }, async () => {
  await withSetup(async ({ opened }) => {
    const evidenceItems = [['personal_score','not_collected'],['team_score','not_collected'],['detailed_report','not_collected'],['credits_xp','not_collected'],['replay','required'],['python_log','required']].map(([id,status]) => ({ id, status }));
    const configuredOpened = { ...opened, repositories: { ...opened.repositories,
      eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: { evidenceCollectionPolicy: { scope: 'tournament_wide', items: evidenceItems } } } }) },
    } };
    const service = createReplaySubmissionService({ opened: configuredOpened, parser, consentNoticeVersion: 'notice-v1' });
    const logBytes = Buffer.from('synthetic local battle log; no live client data\n');
    const input = {
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'paired-replay-log-1', intakeSource: 'participant_viewer',
      replay: { bytes: replayBytes(), filename: 'battle.wowsreplay' },
      battleLog: { bytes: logBytes, filename: 'python.log', sourcePath: 'python.log', sourceLastModified: 1794200000000 },
    };
    const result = await service.submitScoreCollection(input);
    assert.equal(result.battleLogStored, true);
    const evidence = opened.db.prepare("SELECT * FROM evidence_records WHERE submission_id = ? AND evidence_type = 'participant_python_log'").get(result.submissionId);
    assert.ok(evidence);
    assert.equal(evidence.content_sha256, createHash('sha256').update(logBytes).digest('hex'));
    assert.equal(evidence.source_revision, 'participant-python-log-v1|python.log|1794200000000');
    assert.deepEqual(await fs.readFile(path.join(opened.artifactsPath, ...evidence.storage_key.split('/'))), logBytes);
    const repeated = await service.submitScoreCollection(input);
    assert.equal(repeated.duplicate, true);
    assert.equal(repeated.battleLogStored, true);
    await assert.rejects(() => service.submitScoreCollection({
      ...input, battleLog: { ...input.battleLog, bytes: Buffer.from('different synthetic log') },
    }), /idempotency/i);
    await assert.rejects(() => service.submitScoreCollection({
      ...input, battleLog: { ...input.battleLog, sourcePath: 'profile/python.log' },
    }), /idempotency/i);
    await assert.rejects(() => service.submitScoreCollection({
      ...input, idempotencyKey: 'paired-replay-log-missing', battleLog: undefined,
    }), /requires python\.log/i);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM evidence_records WHERE evidence_type = 'participant_python_log'").get().n, 1);
  });
});

test('paired replay and python.log store only policy-selected log candidates while replay score parsing stays held', { skip: 'Legacy raw-log intake is on hold; score-only submission is covered separately.' }, async () => {
  await withSetup(async ({ opened }) => {
    const evidenceItems = [['personal_score','not_collected'],['team_score','not_collected'],['detailed_report','not_collected'],['credits_xp','not_collected'],['replay','required'],['python_log','required']].map(([id,status]) => ({ id, status }));
    const metricDefaults = Object.fromEntries(Object.entries(getDefaultMetricPolicyAnswers()).map(([id]) => [id, id === 'damage' ? 'required' : 'not_collected']));
    const metricPolicy = createMetricCollectionPolicy({ defaults: metricDefaults });
    const configurationJson = JSON.stringify({ rulePackage: {
      evidenceCollectionPolicy: { scope: 'tournament_wide', items: evidenceItems },
      metricCollectionPolicy: metricPolicy,
    } });
    const configurationSha256 = createHash('sha256').update(configurationJson).digest('hex');
    const setupTime = '2026-11-14T11:00:00.000Z';
    opened.db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('draft-paired','registry-v1','{}','complete_for_host_review',1,'admin','admin',?,?,?)").run(setupTime,setupTime,setupTime);
    opened.db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('review-paired','draft-paired',1,'registry-v1','rules-v1',?,'approved_for_prerequisites','admin',?)").run('e'.repeat(64),setupTime);
    opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('confirm-paired','draft-paired',1,'registry-v1','rules-v1',?,'review-paired',?,'admin',?)").run('e'.repeat(64),'f'.repeat(64),setupTime);
    opened.db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES('config-paired-evidence','e1',1,'confirm-paired',?,?,'admin',?,'Synthetic candidate-path policy')").run(configurationJson,configurationSha256,setupTime);
    const configuration = {
      event_configuration_id: 'config-paired-evidence', configuration_version: 1, configuration_sha256: configurationSha256,
      configuration: JSON.parse(configurationJson),
    };
    const configuredOpened = { ...opened, repositories: { ...opened.repositories,
      eventConfigurations: { getLatest: () => configuration },
    } };
    let replayScoreParserCalls = 0;
    let metadataAnchorCalls = 0;
    let pythonLogParserCalls = 0;
    const service = createReplaySubmissionService({
      opened: configuredOpened,
      parser: { async parse() { replayScoreParserCalls += 1; throw new Error('held replay score parser must not run'); } },
      metadataParser: { async getArenaUniqueId() {
        metadataAnchorCalls += 1;
        return { parser: { name: 'wows-replay-parser', version: '0.1.4' }, arenaUniqueId: '123456789' };
      } },
      battleLogParser: { async parse({ logBytes, expectedArenaId, sourcePath }) {
        pythonLogParserCalls += 1;
        assert.equal(expectedArenaId, '123456789');
        assert.equal(sourcePath, 'profile/python.log');
        const sha256 = createHash('sha256').update(logBytes).digest('hex');
        const missing = (fieldCode, unit, source) => ({ fieldCode, rawValue: null, normalizedValue: null, unit, sourcePath: null, lineNumber: null, status: 'missing' });
        return {
          parser: { name: 'dwbot-python-log-structural', version: '1' },
          source: { filename: 'python.log', sourcePath, byteLength: logBytes.length, sha256 },
          expectedArenaUniqueId: expectedArenaId, status: 'matched', matchCount: 1,
          mappingVersion: 'python-log-crosswalk-2026-11-12.v1', candidatePaths: ['data.damage'], warningCounts: {},
          fieldCandidates: [
            { fieldCode: 'damage', rawValue: 25607, normalizedValue: 25607, unit: 'damage', sourcePath: 'data.damage', lineNumber: 9, status: 'mapped' },
            missing('kills', 'ships'),
            missing('credits', 'credits'),
            missing('ship_xp', 'ship_xp'),
            missing('freeXp', 'free_xp'),
          ],
        };
      } },
      replayScoreExtractionEnabled: false,
      now: () => new Date('2026-11-14T12:00:00.000Z'),
    });
    const logBytes = Buffer.from('synthetic paired battle log');
    const result = await service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'paired-candidate-path', intakeSource: 'discord',
      replay: { bytes: replayBytes(), filename: 'synthetic.wowsreplay' },
      battleLog: { bytes: logBytes, filename: 'python.log', sourcePath: 'profile/python.log', sourceLastModified: 1794200000000 },
    });

    assert.equal(result.replayParsed, false);
    assert.equal(result.pythonLogCandidatesStored, true);
    assert.equal(replayScoreParserCalls, 0);
    assert.equal(metadataAnchorCalls, 1);
    assert.equal(pythonLogParserCalls, 1);
    const candidates = opened.repositories.pythonLogCandidates.listForSubmission({ submissionId: result.submissionId });
    assert.equal(candidates.length, 1, 'only the event-selected Damage metric is retained as a candidate');
    assert.equal(candidates[0].fieldCode, 'damage');
    assert.equal(candidates[0].normalizedValue, 25607);
    assert.equal(candidates[0].status, 'mapped');
    assert.equal(candidates[0].arenaUniqueId, '123456789');
    assert.equal(candidates[0].eventConfigurationId, 'config-paired-evidence');
    assert.equal(candidates[0].eventConfigurationVersion, 1);
    assert.equal(candidates[0].evidenceSha256, createHash('sha256').update(logBytes).digest('hex'));
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM replay_field_candidates WHERE candidate_status != 'missing'").get().n, 0,
      'the replay score parser remains held and contributes no score values');
  });
});

test('participant viewer accepts a required python.log without an optional replay and keeps it unmatched', { skip: 'Legacy raw-log intake is on hold; score-only submission is covered separately.' }, async () => {
  await withSetup(async ({ opened }) => {
    const evidenceItems = [['personal_score','optional'],['team_score','optional'],['detailed_report','optional'],['credits_xp','optional'],['replay','optional'],['python_log','required']].map(([id,status]) => ({ id, status }));
    const configuredOpened = { ...opened, repositories: { ...opened.repositories,
      eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: { evidenceCollectionPolicy: { scope: 'tournament_wide', items: evidenceItems } } } }) },
    } };
    let parserCalls = 0;
    const service = createReplaySubmissionService({ opened: configuredOpened, parser: { async parse() { parserCalls += 1; return parserResult(); } }, consentNoticeVersion: 'notice-v1' });
    const logBytes = Buffer.from('synthetic local python.log without replay anchor\n');
    const result = await service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'log-only', intakeSource: 'participant_viewer',
      battleLog: { bytes: logBytes, filename: 'python.log', sourcePath: 'profile/python.log', sourceLastModified: 1794200000000 },
    });
    assert.equal(result.status, 'review_required');
    assert.equal(result.replayArtifactId, null);
    assert.equal(result.replayParsed, false);
    assert.equal(result.battleLogStored, true);
    assert.equal(result.logCorrelationStatus, 'parser_unavailable');
    assert.equal(parserCalls, 0);
    const evidence = opened.db.prepare("SELECT content_sha256 FROM evidence_records WHERE submission_id = ? AND evidence_type = 'participant_python_log'").get(result.submissionId);
    assert.equal(evidence.content_sha256, createHash('sha256').update(logBytes).digest('hex'));
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM replay_artifacts').get().n, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM python_log_field_candidates').get().n, 0);
  });
});

test('participant replay and python.log intake validates and records the selected per-occurrence evidence policy', { skip: 'Legacy raw-log intake is on hold; score-only submission is covered separately.' }, async () => {
  await withSetup(async ({ opened }) => {
    const evidenceItems=[['personal_score','optional'],['team_score','optional'],['detailed_report','optional'],['credits_xp','not_collected'],['replay','required'],['python_log','required']].map(([id,status])=>({id,status}));
    const configuredOpened={...opened,repositories:{...opened.repositories,
      eventConfigurations:{getLatest:()=>({event_configuration_id:'config1',configuration:{rulePackage:{evidenceCollectionPolicy:{scope:'per_occurrence_override',items:evidenceItems}}}})},
      eventGames:{getOccurrenceEvidencePolicy:({gameId})=>gameId==='game1'?{gameId,eventId:'e1',gameStatus:'open',items:evidenceItems}:null},
    }};
    const service=createReplaySubmissionService({opened:configuredOpened,parser,consentNoticeVersion:'notice-v1'});
    const log={bytes:Buffer.from('synthetic occurrence python log'),filename:'python.log',sourcePath:'python.log',sourceLastModified:1794200000000};
    await assert.rejects(service.submitScoreCollection({eventId:'e1',participantId:'p1',idempotencyKey:'occurrence-missing',intakeSource:'participant_viewer',replay:{bytes:replayBytes(),filename:'battle.wowsreplay'},battleLog:log}),/occurrence/i);
    const result=await service.submitScoreCollection({eventId:'e1',participantId:'p1',idempotencyKey:'occurrence-upload-1',intakeSource:'participant_viewer',gameId:'game1',replay:{bytes:replayBytes(),filename:'battle.wowsreplay'},battleLog:log});
    assert.equal(JSON.parse(opened.db.prepare('SELECT event_metadata_json FROM submissions WHERE submission_id=?').get(result.submissionId).event_metadata_json).occurrence_game_id,'game1');
    await assert.rejects(service.submitScoreCollection({eventId:'e1',participantId:'p1',idempotencyKey:'occurrence-upload-1',intakeSource:'participant_viewer',gameId:'game2',replay:{bytes:replayBytes(),filename:'battle.wowsreplay'},battleLog:log}),/occurrence/i);
  });
});

test('per-occurrence replay-only and python.log-only submissions enforce each occurrence policy independently', { skip: 'Legacy raw-log intake is on hold; score-only submission is covered separately.' }, async () => {
  await withSetup(async ({ opened }) => {
    const policy = (replay, pythonLog) => [
      ['personal_score','optional'],['team_score','optional'],['detailed_report','optional'],['credits_xp','optional'],
      ['replay',replay],['python_log',pythonLog],
    ].map(([id,status]) => ({ id, status }));
    const policies = new Map([
      ['game-log', policy('optional','required')],
      ['game-replay', policy('required','optional')],
    ]);
    const configuredOpened = { ...opened, repositories: { ...opened.repositories,
      eventConfigurations: { getLatest: () => ({ event_configuration_id:'config-per-game', configuration:{ rulePackage:{ evidenceCollectionPolicy:{ scope:'per_occurrence_override', items:policy('optional','optional') } } } }) },
      eventGames: { getOccurrenceEvidencePolicy: ({gameId}) => policies.has(gameId) ? { gameId, eventId:'e1', gameStatus:'open', items:policies.get(gameId) } : null },
    } };
    const service = createReplaySubmissionService({ opened:configuredOpened, parser, consentNoticeVersion:'notice-v1' });
    const log = { bytes:Buffer.from('synthetic log-only occurrence'), filename:'python.log', sourcePath:'profile/python.log', sourceLastModified:1794200000000 };

    await assert.rejects(service.submitScoreCollection({ eventId:'e1', participantId:'p1', idempotencyKey:'log-occurrence-missing-log', intakeSource:'participant_viewer', gameId:'game-log', replay:{bytes:replayBytes(),filename:'battle.wowsreplay'} }), /requires python\.log/i);
    const logOnly = await service.submitScoreCollection({ eventId:'e1', participantId:'p1', idempotencyKey:'log-occurrence-only', intakeSource:'participant_viewer', gameId:'game-log', battleLog:log });
    assert.equal(logOnly.replayArtifactId, null);
    assert.equal(logOnly.battleLogStored, true);
    assert.equal(logOnly.logCorrelationStatus, 'parser_unavailable');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM python_log_field_candidates WHERE submission_id=?').get(logOnly.submissionId).n, 0);

    await assert.rejects(service.submitScoreCollection({ eventId:'e1', participantId:'p1', idempotencyKey:'replay-occurrence-missing-replay', intakeSource:'participant_viewer', gameId:'game-replay', battleLog:log }), /requires a replay/i);
    const replayOnly = await service.submitScoreCollection({ eventId:'e1', participantId:'p1', idempotencyKey:'replay-occurrence-only', intakeSource:'participant_viewer', gameId:'game-replay', replay:{bytes:replayBytes(),filename:'battle.wowsreplay'} });
    assert.ok(replayOnly.replayArtifactId);
    assert.equal(replayOnly.battleLogStored, false);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM python_log_field_candidates WHERE submission_id=?').get(replayOnly.submissionId).n, 0);

    await assert.rejects(service.submitScoreCollection({ eventId:'e1', participantId:'p1', idempotencyKey:'log-policy-cannot-authorize-other-game', intakeSource:'participant_viewer', gameId:'game-replay', battleLog:log }), /requires a replay/i);
    await assert.rejects(service.submitScoreCollection({ eventId:'e1', participantId:'p1', idempotencyKey:'replay-policy-cannot-authorize-other-game', intakeSource:'participant_viewer', gameId:'game-log', replay:{bytes:replayBytes(),filename:'battle.wowsreplay'} }), /requires python\.log/i);
  });
});

test('image-only and combined replay-image intake are blocked while image processing is on hold', async () => {
  await withSetup(async ({ opened }) => {
    const service = createReplaySubmissionService({ opened, parser, consentNoticeVersion: 'notice-v1' });
    await assert.rejects(() => service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'image-only-held',
      image: { bytes: syntheticPng(), filename: 'score.png', declaredMediaType: 'image/png' },
    }), (error) => error.code === 'image_processing_on_hold');
    await assert.rejects(() => service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'combined-held',
      replay: { bytes: replayBytes(), filename: 'battle.wowsreplay' },
      image: { bytes: syntheticPng(), filename: 'score.png', declaredMediaType: 'image/png' },
      consentNoticeVersion: 'notice-v1',
    }), (error) => error.code === 'image_processing_on_hold');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM image_artifacts').get().count, 0);
  });
});
test('persists all exposed BattleResults scopes as parser-attributed optional metrics', { skip: replayParsingHold }, async () => {
  await withSetup(async ({ opened }) => {
    const fullParser = {
      async parse() {
        const parsed = parserResult();
        parsed.replay.battleResults = {
          schemaBuild: '13533378', arenaUniqueId: '42', ownerAccountDbId: '123456',
          common: { winner_team_id: 1, duration_sec: 600 },
          players: [
            { accountDbId: '123456', stats: { name: 'Synthetic Pilot', damage: 45231, ships_killed: 2 }, extra: { '500': 7 }, ribbonCounts: { '1': 3 } },
            { accountDbId: '789', stats: { name: 'Other Pilot', damage: 1200 }, extra: {}, ribbonCounts: {} },
          ],
          ownPrivate: { premium_type: 1, account_points_prev: null },
        };
        return parsed;
      },
    };
    const service = createReplaySubmissionService({ opened, parser: fullParser, consentNoticeVersion: 'notice-v1' });
    const submission = await service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'battle-results-metrics',
      replay: { bytes: replayBytes(), filename: 'battle.wowsreplay' },
    });
    const rows = opened.db.prepare('SELECT scope, subject_account_db_id, metric_key, value_json, candidate_status, visibility FROM replay_metric_candidates ORDER BY scope, subject_key, metric_key').all();
    assert.ok(rows.length >= 11, JSON.stringify(rows));
    assert.equal(rows.find((row) => row.scope === 'common' && row.metric_key === 'common.duration_sec').value_json, '600');
    assert.equal(rows.find((row) => row.scope === 'player_public' && row.subject_account_db_id === '123456' && row.metric_key === 'player_public.ships_killed').value_json, '2');
    assert.equal(rows.find((row) => row.scope === 'player_extra' && row.metric_key === 'player_extra.500').value_json, '7');
    assert.equal(rows.find((row) => row.scope === 'ribbon' && row.metric_key === 'ribbon.1').value_json, '3');
    assert.equal(rows.find((row) => row.scope === 'own_private' && row.metric_key === 'own_private.premium_type').visibility, 'admin_only');
    const artifacts = opened.repositories.replayArtifacts.listForSubmission({ submissionId: submission.submissionId });
    const run = artifacts[0].parseRuns[0];
    assert.equal(run.metrics.length, rows.length);
    assert.ok(run.metrics.every((metric) => metric.visibility === 'admin_only'));
  });
});

test('verified roster account and event window do not accept without a matching scheduled game', { skip: replayParsingHold }, async () => {
 await withSetup(async ({ opened }) => {
  opened.db.prepare("UPDATE events SET starts_at = '2026-11-08T11:00:00.000Z', ends_at = '2026-11-08T13:00:00.000Z' WHERE event_id = 'e1'").run();
  opened.repositories.participantGameAccounts.recordVerified({ participantId: 'p1', realm: 'NA', accountDbId: '123456', verifiedBy: 'synthetic-admin', evidenceReference: 'synthetic-roster-check' });
  const localParser = { async parse() { return parserResult({ homeRealm: 'NA', battleStartUtc: '2026-11-08T12:00:00.000Z' }); } };
  const service = createReplaySubmissionService({ opened, parser: localParser, replayEligibilityPolicy: { requiredFields: ['damage'], supportedVersions: ['15.10.0.13533378'] } });
  const result = await service.submitScoreCollection({ eventId: 'e1', participantId: 'p1', idempotencyKey: 'eligible-evidence', replay: { bytes: replayBytes(), filename: 'synthetic.wowsreplay' } });
  const evidence = opened.repositories.replayArtifacts.listForSubmission({ submissionId: result.submissionId });
  const metadata = JSON.parse(evidence[0].parseRuns[0].metadata_json);
  assert.equal(metadata.eventAssessment.matches, true);
  assert.equal(metadata.scheduledGameAssessment.matches, false);
  assert.deepEqual(metadata.scheduledGameAssessment.reasons, ['active_event_configuration_not_verified']);
  assert.equal(metadata.eligibilityAssessment.eligible, false);
  assert.deepEqual(metadata.eligibilityAssessment.reasons, ['scheduled_event_game_not_verified']);
  assert.equal(result.status, 'review_required'); // Reconciliation is not yet implemented.
  opened.repositories.participantGameAccounts.revoke({ participantId: 'p1', realm: 'NA', reason: 'synthetic revocation' });
  const retry = await service.submitScoreCollection({ eventId: 'e1', participantId: 'p1', idempotencyKey: 'revoked-evidence', replay: { bytes: replayBytes(), filename: 'synthetic.wowsreplay' } });
  const revokedEvidence = opened.repositories.replayArtifacts.listForSubmission({ submissionId: retry.submissionId });
  const revokedMetadata = JSON.parse(revokedEvidence[0].parseRuns[0].metadata_json);
  assert.equal(revokedMetadata.eligibilityAssessment.eligible, false);
  assert.deepEqual(revokedMetadata.eligibilityAssessment.reasons, ['participant_identity_not_verified']);
 });
});


test('reconciliation preserves exact replay candidate lineage and rejects altered selections atomically', { skip: replayParsingHold }, async () => {
 await withSetup(async ({ opened }) => {
  const service = createReplaySubmissionService({ opened, parser });
  const submission = await service.submitScoreCollection({ eventId: 'e1', participantId: 'p1', idempotencyKey: 'replay-lineage', replay: { bytes: replayBytes(), filename: 'synthetic.wowsreplay' } });
  const replay = opened.repositories.replayArtifacts.listForSubmission({ submissionId: submission.submissionId });
  const candidates = replay[0].parseRuns[0].fields;
  const fields = candidates.map(candidate => ({ fieldName: candidate.field_name, selectedValue: candidate.candidate_status === 'candidate' ? JSON.parse(candidate.normalized_value_json) : null, selectedCandidateId: null, selectedReplayCandidateId: candidate.candidate_status === 'candidate' ? candidate.replay_candidate_id : null, reviewState: candidate.candidate_status === 'candidate' ? 'populated' : 'absent' }));
  const record = { recordId: 'replay-record', submissionId: submission.submissionId, recordSchemaVersion: 'ten-fields-v1', status: 'incomplete', selectedAt: new Date().toISOString(), reconciliationMethod: 'replay-source-selection', reconciliationVersion: '1' };
  opened.repositories.reconciliations.createRecord({ record, fields });
  opened.repositories.reconciliations.createRecord({ record: { ...record, recordId: 'optional-complete', status: 'complete' }, fields, requiredFields: ['damage'] });
  assert.equal(opened.db.prepare("SELECT status FROM reconciled_records WHERE record_id = 'optional-complete'").get().status, 'complete');
  assert.deepEqual(JSON.parse(opened.db.prepare("SELECT required_fields_json FROM reconciled_records WHERE record_id = 'optional-complete'").get().required_fields_json), ['damage']);
  assert.throws(() => opened.repositories.reconciliations.createRecord({ record: { ...record, recordId: 'missing-required', status: 'complete' }, fields, requiredFields: ['credits'] }), /required fields/);
  const stored = opened.db.prepare("SELECT selected_replay_candidate_id FROM reconciled_fields WHERE record_id = 'replay-record' AND field_name = 'damage'").get();
  assert.equal(stored.selected_replay_candidate_id, candidates.find(candidate => candidate.field_name === 'damage').replay_candidate_id);
  const altered = fields.map(field => field.fieldName === 'damage' ? { ...field, selectedValue: 999999 } : field);
  assert.throws(() => opened.repositories.reconciliations.createRecord({ record: { ...record, recordId: 'altered-record' }, fields: altered }), /Replay candidate must match/);
  assert.equal(opened.db.prepare("SELECT count(*) AS n FROM reconciled_records WHERE record_id = 'altered-record'").get().n, 0);
  assert.throws(() => opened.repositories.reconciliations.createRecord({ record: { ...record, recordId: 'no-transaction' }, fields, insideTransaction: true }), /active transaction/);
  opened.db.exec('BEGIN IMMEDIATE');
  opened.repositories.reconciliations.createRecord({ record: { ...record, recordId: 'caller-transaction' }, fields, insideTransaction: true });
  assert.equal(opened.db.isTransaction, true);
  opened.db.exec('ROLLBACK');
  assert.equal(opened.db.prepare("SELECT count(*) AS n FROM reconciled_records WHERE record_id = 'caller-transaction'").get().n, 0);
 });
});




test('invalid eligibility configuration is rejected before submissions or artifacts are created', async () => {
 await withSetup(async ({ opened }) => {
  for (const replayEligibilityPolicy of [{ requiredFields: [], supportedVersions: [] }, { requiredFields: ['unknown'], supportedVersions: [] }, { requiredFields: ['damage'], supportedVersions: [123] }, { requiredFields: ['damage'], supportedVersions: [], trainingRoomVerified: 'yes' }]) assert.throws(() => createReplaySubmissionService({ opened, parser, replayEligibilityPolicy }), /policy is invalid/);
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM submissions').get().n, 0);
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM replay_artifacts').get().n, 0);
 });
});


test('active confirmed event policy overrides development requirements and preserves configuration provenance', { skip: replayParsingHold }, async () => {
 await withSetup(async ({ opened }) => {
  const time = new Date().toISOString();
  const artifacts = { rulePackage: { scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['damage'] } } };
  const hash = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
  opened.db.prepare("INSERT INTO organizer_setup_drafts (setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES ('policy-draft','v1','{}','in_progress',1,'admin','admin',?,?)").run(time,time);
  opened.db.prepare("INSERT INTO organizer_setup_reviews (review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES ('policy-review','policy-draft',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(hash,time);
  opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations (confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES ('policy-confirmation','policy-draft',1,'v1','v1',?,'policy-review',?,'admin',?)").run(hash,'a'.repeat(64),time);
  const config = opened.repositories.eventConfigurations.activate({ eventId:'e1',confirmationId:'policy-confirmation',artifacts,actor:{identity:'admin',role:'administrator'},reason:'Synthetic approved policy' });
  opened.db.prepare("UPDATE events SET starts_at='2026-11-08T11:00:00.000Z',ends_at='2026-11-08T13:00:00.000Z' WHERE event_id='e1'").run();
  opened.repositories.participantGameAccounts.recordVerified({participantId:'p1',realm:'NA',accountDbId:'123456',verifiedBy:'admin',evidenceReference:'synthetic'});
  const game=opened.repositories.eventGames.create({eventId:'e1',configurationId:config.event_configuration_id,roundNumber:1,gameNumber:1,scoreKind:'damage',startsAt:'2026-11-08T11:00:00.000Z',endsAt:'2026-11-08T13:00:00.000Z',mapName:'spaces/test',battleMode:'RandomBattle',actor:{identity:'admin',role:'administrator'},reason:'Synthetic scheduled game'});
  opened.repositories.eventGames.transition({gameId:game.gameId,nextStatus:'open',actor:{identity:'admin',role:'administrator'},reason:'Open synthetic game'});
  let assignmentWasAtomic = false;
  const assignMatchingReplay = opened.repositories.eventGames.assignMatchingReplay;
  const eventGames = Object.freeze({
    ...opened.repositories.eventGames,
    assignMatchingReplay(input) {
      assignmentWasAtomic = opened.db.isTransaction;
      return assignMatchingReplay(input);
    },
  });
  const repositories = {
    ...opened.repositories,
    eventGames,
    replayArtifacts: createReplayArtifactsRepository({ db: opened.db, eventGames, adminAudit: opened.repositories.adminAudit, artifactsPath: opened.artifactsPath }),
  };
  const service = createReplaySubmissionService({opened:{...opened,repositories},parser:{async parse(){return parserResult({homeRealm:'NA',battleStartUtc:'2026-11-08T12:00:00.000Z',battleResults:{arenaUniqueId:'synthetic-battle-1',players:[]}});}},replayEligibilityPolicy:{requiredFields:['credits'],supportedVersions:[]},replayCompatibility:{supportedVersions:['15.10.0.13533378']}});
  const result = await service.submitScoreCollection({eventId:'e1',participantId:'p1',idempotencyKey:'confirmed-policy-intake',replay:{bytes:replayBytes(),filename:'synthetic.wowsreplay'}});
  const evidence = opened.repositories.replayArtifacts.listForSubmission({submissionId:result.submissionId});
  const metadata = JSON.parse(evidence[0].parseRuns[0].metadata_json);
  assert.equal(metadata.eligibilityAssessment.eligible,true);
  assert.equal(metadata.eventConfigurationId,config.event_configuration_id);
  assert.equal(metadata.eventConfigurationVersion,1);
  assert.equal(metadata.eventConfigurationSha256,hash);
  assert.equal(result.status,'completed');
  assert.equal(result.identityStatus,'confirmed');
  assert.equal(metadata.scheduledGameAssessment.matches,true);
  assert.equal(metadata.scheduledGameAssessment.matchingGameCount,1);
  assert.equal(result.gameAssignment.status,'assigned');
  assert.equal(result.gameAssignment.gameId,game.gameId);
  assert.equal(assignmentWasAtomic,true);
  assert.equal(opened.repositories.eventGames.assignMatchingReplay({submissionId:result.submissionId}).reused,true);
  const assignmentActor={identity:'admin',role:'administrator'};
  const assignmentEvidence=opened.db.prepare('SELECT assignment_method,evidence_reference FROM submission_game_assignments WHERE submission_id=?').get(result.submissionId);
  assert.equal(assignmentEvidence.assignment_method,'verified_schedule_match');
  const cohortEvidence=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
  assert.equal(cohortEvidence.participants.length,1);
  assert.equal(cohortEvidence.assignments.length,1);
  assert.equal(cohortEvidence.assignments[0].submission_id,result.submissionId);
  assert.equal(cohortEvidence.assignments[0].fields.find(field=>field.field_name==='damage').selected_value_json,'45231');
  assert.equal(assignmentEvidence.evidence_reference,evidence[0].parseRuns[0].replay_run_id);
  assert.throws(()=>opened.repositories.eventGames.assign({submissionId:result.submissionId,gameId:game.gameId,actor:assignmentActor,evidenceReference:'duplicate'}),/already has a submission/);
  opened.repositories.eventGames.transition({gameId:game.gameId,nextStatus:'closed',actor:assignmentActor,reason:'Close synthetic game'});
  const reopened = opened.repositories.eventGames.transition({gameId:game.gameId,nextStatus:'open',actor:assignmentActor,reason:'Administrator reopened the occurrence for a documented correction'});
  assert.deepEqual(reopened, { gameId: game.gameId, status: 'open' });
  assert.equal(opened.repositories.eventGames.getOccurrenceEvidencePolicy({gameId:game.gameId}).gameStatus, 'open');
  const identityReview = evidence[0].parseRuns[0].identityReviews[0];
  assert.equal(identityReview.verification_method,'automatic_roster_match');
  assert.equal(identityReview.verification_status,'confirmed');
  assert.ok(identityReview.game_account_link_id);
  const record = opened.db.prepare('SELECT record_id,status,required_fields_json FROM reconciled_records WHERE submission_id=?').get(result.submissionId);
  assert.equal(record.status,'complete');
  assert.deepEqual(JSON.parse(record.required_fields_json),['damage']);
  const damage = opened.db.prepare("SELECT selected_replay_candidate_id,review_state FROM reconciled_fields WHERE record_id=? AND field_name='damage'").get(record.record_id);
  assert.ok(damage.selected_replay_candidate_id);
  assert.equal(damage.review_state,'populated');
  assert.throws(() => opened.repositories.replayArtifacts.acceptEligibleRun({replayRunId:evidence[0].parseRuns[0].replay_run_id,recordId:'duplicate-acceptance',acceptedAt:new Date().toISOString()}), /not ready for acceptance/);
  assert.equal(opened.db.prepare("SELECT count(*) AS n FROM reconciled_records WHERE record_id='duplicate-acceptance'").get().n,0);
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM reconciled_records WHERE submission_id=?').get(result.submissionId).n,1);
  assert.deepEqual(metadata.requiredFields,['damage']);
  assert.equal(metadata.replayIdentity.realm,'NA');
  assert.equal(metadata.replayIdentity.accountDbId,'123456');
  assert.deepEqual(metadata.compatibility.supportedVersions,['15.10.0.13533378']);
  const repeated = await service.submitScoreCollection({eventId:'e1',participantId:'p1',idempotencyKey:'same-replay-new-key',replay:{bytes:replayBytes(),filename:'renamed.wowsreplay'}});
  assert.equal(repeated.status,'cancelled');
  assert.equal(repeated.duplicate,true);
  assert.equal(repeated.originalSubmissionId,result.submissionId);
  const sameBattle = await service.submitScoreCollection({eventId:'e1',participantId:'p1',idempotencyKey:'same-battle-other-bytes',replay:{bytes:replayBytes('different synthetic replay'),filename:'other.wowsreplay'}});
  assert.equal(sameBattle.status,'cancelled');
  assert.equal(sameBattle.originalSubmissionId,result.submissionId);
  const secondParticipant='p2';
  opened.db.prepare('INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES (?,?,?,?,?,?)')
    .run(secondParticipant,'synthetic-second','Synthetic Second',time,time,'active');
  opened.db.prepare('INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES (?,?,?,?)')
    .run('e1',secondParticipant,'participant',time);
  const sharedReplay = await service.submitScoreCollection({eventId:'e1',participantId:secondParticipant,idempotencyKey:'cross-participant-shared-replay',replay:{bytes:replayBytes(),filename:'shared.wowsreplay'}});
  assert.equal(sharedReplay.status,'review_required');
  assert.equal(sharedReplay.acceptanceReasonCode,'cross_participant_replay_hash_match');
  assert.equal(opened.db.prepare("SELECT status FROM submissions WHERE submission_id=?").get(sharedReplay.submissionId).status,'review_required');
  const priorReview=JSON.parse(opened.db.prepare('SELECT event_metadata_json FROM submissions WHERE submission_id=?').get(result.submissionId).event_metadata_json).cross_participant_duplicate_review;
  const currentReview=JSON.parse(opened.db.prepare('SELECT event_metadata_json FROM submissions WHERE submission_id=?').get(sharedReplay.submissionId).event_metadata_json).cross_participant_duplicate_review;
  assert.equal(priorReview.status,'needs_review');
  assert.equal(currentReview.status,'needs_review');
  assert.deepEqual(priorReview.related_submissions.map(item=>item.submissionId),[sharedReplay.submissionId]);
  assert.deepEqual(currentReview.related_submissions.map(item=>item.submissionId),[result.submissionId]);
  assert.equal(opened.db.prepare("SELECT count(*) AS n FROM admin_audit_events WHERE action='submission.shared_replay_hash.flagged'").get().n,1);
  assert.equal(opened.db.prepare("SELECT count(*) AS n FROM submissions WHERE event_id='e1' AND status='completed'").get().n,1);
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM reconciled_records').get().n,1);
 });
});










test('seven accepted synthetic replays produce one confirmed round score and matching standings', { skip: replayParsingHold }, async()=>{
 await withSetup(async({opened})=>{
  const time='2026-11-08T10:00:00.000Z';const actor={identity:'synthetic-admin',role:'administrator'};
  const artifacts={rulePackage:{scoreFieldPolicy:{schemaVersion:2,requiredCoreFields:['damage']},compiledScoringProfile:{ready:true,profile:{formulaProfile:'dwbot-three-family-neutral-coefficients-2026-11-12.v2',gamesPerPlayer:7,classWeights:{Cruiser:3},damage:{pool:100,multiplier:1,tierPower:1}}}}};
  const hash=createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
  opened.db.prepare("INSERT INTO organizer_setup_drafts (setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES ('round-draft','v1','{}','in_progress',1,'admin','admin',?,?)").run(time,time);
  opened.db.prepare("INSERT INTO organizer_setup_reviews (review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES ('round-review','round-draft',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(hash,time);
  opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations (confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES ('round-confirmation','round-draft',1,'v1','v1',?,'round-review',?,'admin',?)").run(hash,'a'.repeat(64),time);
  const config=opened.repositories.eventConfigurations.activate({eventId:'e1',confirmationId:'round-confirmation',artifacts,actor,reason:'Synthetic full round'});
  opened.db.prepare("UPDATE events SET starts_at='2026-11-08T11:00:00.000Z',ends_at='2026-11-08T13:00:00.000Z' WHERE event_id='e1'").run();
  opened.db.prepare("UPDATE scoring_rule_sets SET status='active',source_sha256=? WHERE rule_set_id='r1'").run('d3322510600d0fceeda28172eb54a56702e9ae437706a2da2930a4f5b518ec70');
  opened.repositories.participantGameAccounts.recordVerified({participantId:'p1',realm:'NA',accountDbId:'123456',verifiedBy:actor.identity,evidenceReference:'synthetic-roster'});
  const games=[];
  const base=Date.parse('2026-11-08T12:00:00.000Z');
  for(let g=0;g<7;g++){
   const game=opened.repositories.eventGames.create({eventId:'e1',configurationId:config.event_configuration_id,roundNumber:1,gameNumber:g+1,scoreKind:'damage',startsAt:new Date(base+g*60000).toISOString(),endsAt:new Date(base+g*60000+59000).toISOString(),mapName:'spaces/test',battleMode:'RandomBattle',actor,reason:'Synthetic schedule'});
   opened.repositories.eventGames.transition({gameId:game.gameId,nextStatus:'open',actor,reason:'Synthetic start'});games.push(game);
  }
  let index=0;
  const service=createReplaySubmissionService({opened,shipCatalogs:await loadBundledShipCatalogs(),replayCompatibility:{supportedVersions:['15.10.0.13533378']},parser:{async parse(){const g=index++;return parserResult({homeRealm:'NA',ownVehicleTypeId:'4076778960',battleStartUtc:new Date(base+g*60000+30000).toISOString(),ownStats:{team_id:1,damage:100,exp:1,ships_killed:0},battleResults:{arenaUniqueId:'synthetic-round-battle-'+g,players:[]}});}}});
  for(let g=0;g<7;g++){
   const submission=await service.submitScoreCollection({eventId:'e1',participantId:'p1',idempotencyKey:'round-game-'+g,replay:{bytes:replayBytes('synthetic-game-'+g),filename:'synthetic-'+g+'.wowsreplay'}});
   assert.equal(submission.status,'completed');assert.equal(submission.gameAssignment.status,'assigned');assert.equal(submission.gameAssignment.gameId,games[g].gameId);
   opened.repositories.eventGames.transition({gameId:games[g].gameId,nextStatus:'closed',actor,reason:'Synthetic finish'});
  }
  const scorer=createRoundCalculationService({opened});
  const result=await scorer.calculate({eventId:'e1',roundNumber:1,actor});
  assert.equal(result.stored,true);assert.ok(Math.abs(result.calculation.results[0].score-75)<1e-9);
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM score_results').get().n,1);
  const saved=JSON.parse(opened.db.prepare('SELECT structured_result_json FROM score_results LIMIT 1').get().structured_result_json);
  const selectedReplayCandidate=cohortEvidence.assignments[0].fields.find(field=>field.field_name==='damage').selected_replay_candidate_id;
  assert.equal(saved.inputEvidence.players[0].games[0].scoreFieldEvidence.damage.sourceKind,'replay_candidate');
  assert.equal(saved.inputEvidence.players[0].games[0].scoreFieldEvidence.damage.sourceId,selectedReplayCandidate);
  const projection=opened.repositories.publicTournamentProjection.getPublicProjectionRows({eventId:'e1'});
  assert.equal(projection.standings[0].scoreTotalMicrounits,75000000);assert.equal(projection.standings[0].battleCount,7);
  assert.equal(JSON.stringify(projection).includes(selectedReplayCandidate),false);
  assert.equal((await scorer.calculate({eventId:'e1',roundNumber:1,actor})).results[0].reused,true);
 });
});
test('configured mode mismatch and ambiguous event schedule keep replays unaccepted and unscored', { skip: replayParsingHold }, async () => {
  await withSetup(async ({ opened }) => {
    const time = new Date().toISOString();
    const artifacts = { rulePackage: { scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['damage'] } } };
    const hash = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
    opened.db.prepare("INSERT INTO organizer_setup_drafts (setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES ('mode-draft','v1','{}','in_progress',1,'admin','admin',?,?)").run(time,time);
    opened.db.prepare("INSERT INTO organizer_setup_reviews (review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES ('mode-review','mode-draft',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(hash,time);
    opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations (confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES ('mode-confirmation','mode-draft',1,'v1','v1',?,'mode-review',?,'admin',?)").run(hash,'b'.repeat(64),time);
    const config = opened.repositories.eventConfigurations.activate({
      eventId: 'e1', confirmationId: 'mode-confirmation', artifacts,
      actor: { identity: 'admin', role: 'administrator' }, reason: 'Synthetic configured Training event',
    });
    opened.db.prepare("UPDATE events SET starts_at='2026-11-08T11:00:00.000Z',ends_at='2026-11-08T13:00:00.000Z' WHERE event_id='e1'").run();
    opened.repositories.participantGameAccounts.recordVerified({
      participantId: 'p1', realm: 'NA', accountDbId: '123456', verifiedBy: 'admin', evidenceReference: 'synthetic',
    });
    const game = opened.repositories.eventGames.create({
      eventId: 'e1', configurationId: config.event_configuration_id, roundNumber: 1, gameNumber: 1,
      scoreKind: 'damage', startsAt: '2026-11-08T11:00:00.000Z', endsAt: '2026-11-08T13:00:00.000Z',
      mapName: 'spaces/test', battleMode: 'TrainingBattle',
      actor: { identity: 'admin', role: 'administrator' }, reason: 'Synthetic selected Training mode',
    });
    opened.repositories.eventGames.transition({
      gameId: game.gameId, nextStatus: 'open', actor: { identity: 'admin', role: 'administrator' }, reason: 'Open synthetic game',
    });
    let parsedBattleMode = 'BrawlBattle';
    const mismatchedParser = {
      async parse() {
        return parserResult({ homeRealm: 'NA', battleStartUtc: '2026-11-08T12:00:00.000Z', gameType: parsedBattleMode });
      },
    };
    const service = createReplaySubmissionService({
      opened, parser: mismatchedParser, replayCompatibility: { supportedVersions: ['15.10.0.13533378'] },
    });
    const result = await service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'training-mode-mismatch',
      replay: { bytes: replayBytes(), filename: 'synthetic-training.wowsreplay' },
    });
    const parseRun = opened.db.prepare('SELECT metadata_json FROM replay_parse_runs').get();
    const metadata = JSON.parse(parseRun.metadata_json);
    assert.equal(result.status, 'review_required');
    assert.equal(metadata.eventAssessment.matches, true);
    assert.equal(metadata.scheduledGameAssessment.matches, false);
    assert.deepEqual(metadata.scheduledGameAssessment.reasons, ['scheduled_game_not_matched']);
    assert.equal(metadata.eligibilityAssessment.eligible, false);
    assert.equal(opened.db.prepare("SELECT count(*) AS n FROM submissions WHERE status='completed'").get().n, 0);
    assert.equal(opened.db.prepare('SELECT count(*) AS n FROM reconciled_records').get().n, 0);

    const duplicateGame = opened.repositories.eventGames.create({
      eventId: 'e1', configurationId: config.event_configuration_id, roundNumber: 2, gameNumber: 1,
      scoreKind: 'damage', startsAt: '2026-11-08T11:00:00.000Z', endsAt: '2026-11-08T13:00:00.000Z',
      mapName: 'spaces/test', battleMode: 'TrainingBattle',
      actor: { identity: 'admin', role: 'administrator' }, reason: 'Synthetic overlapping schedule',
    });
    opened.repositories.eventGames.transition({
      gameId: duplicateGame.gameId, nextStatus: 'open',
      actor: { identity: 'admin', role: 'administrator' }, reason: 'Open synthetic overlapping game',
    });
    parsedBattleMode = 'TrainingBattle';
    const ambiguous = await service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'training-mode-ambiguous',
      replay: { bytes: replayBytes('synthetic ambiguous training replay'), filename: 'synthetic-training-ambiguous.wowsreplay' },
    });
    const ambiguousEvidence = opened.repositories.replayArtifacts.listForSubmission({ submissionId: ambiguous.submissionId });
    const ambiguousMetadata = JSON.parse(ambiguousEvidence[0].parseRuns[0].metadata_json);
    assert.equal(ambiguous.status, 'review_required');
    assert.equal(ambiguousMetadata.scheduledGameAssessment.matches, false);
    assert.deepEqual(ambiguousMetadata.scheduledGameAssessment.reasons, ['scheduled_game_ambiguous']);
    assert.equal(ambiguousMetadata.eligibilityAssessment.eligible, false);
    assert.equal(opened.db.prepare("SELECT count(*) AS n FROM submissions WHERE status='completed'").get().n, 0);
    assert.equal(opened.db.prepare('SELECT count(*) AS n FROM reconciled_records').get().n, 0);
  });
});

test('schedule changes before the acceptance transaction keep the replay pending', { skip: replayParsingHold }, async () => {
  await withSetup(async ({ opened }) => {
    const time = new Date().toISOString();
    const artifacts = { rulePackage: { scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['damage'] } } };
    const hash = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
    opened.db.prepare("INSERT INTO organizer_setup_drafts (setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES ('schedule-change-draft','v1','{}','in_progress',1,'admin','admin',?,?)").run(time,time);
    opened.db.prepare("INSERT INTO organizer_setup_reviews (review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES ('schedule-change-review','schedule-change-draft',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(hash,time);
    opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations (confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES ('schedule-change-confirmation','schedule-change-draft',1,'v1','v1',?,'schedule-change-review',?,'admin',?)").run(hash,'c'.repeat(64),time);
    const config = opened.repositories.eventConfigurations.activate({
      eventId: 'e1', confirmationId: 'schedule-change-confirmation', artifacts,
      actor: { identity: 'admin', role: 'administrator' }, reason: 'Synthetic schedule-change gate',
    });
    opened.db.prepare("UPDATE events SET starts_at='2026-11-08T11:00:00.000Z',ends_at='2026-11-08T13:00:00.000Z' WHERE event_id='e1'").run();
    opened.repositories.participantGameAccounts.recordVerified({
      participantId: 'p1', realm: 'NA', accountDbId: '123456', verifiedBy: 'admin', evidenceReference: 'synthetic',
    });
    const game = opened.repositories.eventGames.create({
      eventId: 'e1', configurationId: config.event_configuration_id, roundNumber: 1, gameNumber: 1,
      scoreKind: 'damage', startsAt: '2026-11-08T11:00:00.000Z', endsAt: '2026-11-08T13:00:00.000Z',
      mapName: 'spaces/test', battleMode: 'RandomBattle',
      actor: { identity: 'admin', role: 'administrator' }, reason: 'Synthetic scheduled match',
    });
    opened.repositories.eventGames.transition({
      gameId: game.gameId, nextStatus: 'open', actor: { identity: 'admin', role: 'administrator' }, reason: 'Open synthetic game',
    });
    const originalAccept = opened.repositories.replayArtifacts.acceptEligibleRun;
    const repositories = {
      ...opened.repositories,
      replayArtifacts: {
        ...opened.repositories.replayArtifacts,
        acceptEligibleRun(input) {
          opened.repositories.eventGames.transition({
            gameId: game.gameId, nextStatus: 'void',
            actor: { identity: 'admin', role: 'administrator' }, reason: 'Synthetic schedule changed before acceptance',
          });
          return originalAccept(input);
        },
      },
    };
    const service = createReplaySubmissionService({
      opened: { ...opened, repositories },
      replayCompatibility: { supportedVersions: ['15.10.0.13533378'] },
      parser: { async parse() { return parserResult({ homeRealm: 'NA', battleStartUtc: '2026-11-08T12:00:00.000Z' }); } },
    });
    const result = await service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'schedule-changes-before-acceptance',
      replay: { bytes: replayBytes('synthetic scheduled game changes'), filename: 'synthetic-schedule-change.wowsreplay' },
    });
    assert.equal(result.status, 'review_required');
    assert.equal(result.acceptanceReasonCode, 'scheduled_game_changed_before_acceptance');
    assert.equal(opened.db.prepare("SELECT status FROM submissions WHERE submission_id=?").get(result.submissionId).status, 'review_required');
    assert.equal(opened.db.prepare('SELECT count(*) AS n FROM reconciled_records').get().n, 0);
    assert.equal(opened.db.prepare('SELECT count(*) AS n FROM submission_game_assignments').get().n, 0);
    const metadata = JSON.parse(opened.db.prepare('SELECT event_metadata_json FROM submissions WHERE submission_id=?').get(result.submissionId).event_metadata_json);
    assert.deepEqual(metadata.automatic_acceptance_assessment, {
      status: 'review_required', reason_code: 'scheduled_game_changed_before_acceptance', matching_game_count: 0,
      checked_at: metadata.automatic_acceptance_assessment.checked_at,
    });
    assert.equal(Number.isFinite(Date.parse(metadata.automatic_acceptance_assessment.checked_at)), true);
  });
});

test('unavailable raw parser-output storage prevents an otherwise eligible replay from being accepted', { skip: replayParsingHold }, async () => {
  await withSetup(async ({ opened }) => {
    const time = new Date().toISOString();
    const artifacts = { rulePackage: { scoreFieldPolicy: { schemaVersion: 2, requiredCoreFields: ['damage'] } } };
    const hash = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
    opened.db.prepare("INSERT INTO organizer_setup_drafts (setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES ('artifact-gap-draft','v1','{}','in_progress',1,'admin','admin',?,?)").run(time,time);
    opened.db.prepare("INSERT INTO organizer_setup_reviews (review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES ('artifact-gap-review','artifact-gap-draft',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(hash,time);
    opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations (confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES ('artifact-gap-confirmation','artifact-gap-draft',1,'v1','v1',?,'artifact-gap-review',?,'admin',?)").run(hash,'d'.repeat(64),time);
    const config = opened.repositories.eventConfigurations.activate({
      eventId: 'e1', confirmationId: 'artifact-gap-confirmation', artifacts,
      actor: { identity: 'admin', role: 'administrator' }, reason: 'Synthetic output-artifact gate',
    });
    opened.db.prepare("UPDATE events SET starts_at='2026-11-08T11:00:00.000Z',ends_at='2026-11-08T13:00:00.000Z' WHERE event_id='e1'").run();
    opened.repositories.participantGameAccounts.recordVerified({
      participantId: 'p1', realm: 'NA', accountDbId: '123456', verifiedBy: 'admin', evidenceReference: 'synthetic',
    });
    const game = opened.repositories.eventGames.create({
      eventId: 'e1', configurationId: config.event_configuration_id, roundNumber: 1, gameNumber: 1,
      scoreKind: 'damage', startsAt: '2026-11-08T11:00:00.000Z', endsAt: '2026-11-08T13:00:00.000Z',
      mapName: 'spaces/test', battleMode: 'RandomBattle',
      actor: { identity: 'admin', role: 'administrator' }, reason: 'Synthetic scheduled match',
    });
    opened.repositories.eventGames.transition({
      gameId: game.gameId, nextStatus: 'open', actor: { identity: 'admin', role: 'administrator' }, reason: 'Open synthetic game',
    });
    let outputStoreCalls = 0;
    const service = createReplaySubmissionService({
      opened,
      replayCompatibility: { supportedVersions: ['15.10.0.13533378'] },
      parser: { async parse() { return parserResult({ homeRealm: 'NA', battleStartUtc: '2026-11-08T12:00:00.000Z' }); } },
      verifyReplayResultOutputImpl: async () => {
        if (outputStoreCalls === 5) throw new Error('synthetic stored output missing');
        return true;
      },
      storeReplayResultOutputImpl: async ({ rawResultBytes }) => {
        outputStoreCalls += 1;
        if (outputStoreCalls === 1) throw new Error('synthetic storage fault');
        const output = {
          storageKey: 'replay-results/ab/11111111-1111-4111-8111-111111111111.json',
          sha256: createHash('sha256').update(rawResultBytes).digest('hex'),
          byteLength: rawResultBytes.length,
        };
        if (outputStoreCalls === 2) output.sha256 = '0'.repeat(64);
        if (outputStoreCalls === 3) output.byteLength += 1;
        if (outputStoreCalls === 4) output.storageKey = '../unlinked-output.json';
        return {
          ...output,
        };
      },
    });
    const result = await service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'output-artifact-unavailable',
      replay: { bytes: replayBytes('synthetic output artifact failure'), filename: 'synthetic-output-failure.wowsreplay' },
    });
    const run = opened.db.prepare('SELECT replay_run_id, status, redacted_error_code, output_storage_key, output_sha256, output_byte_length, metadata_json FROM replay_parse_runs').get();
    const metadata = JSON.parse(run.metadata_json);
    assert.equal(result.status, 'review_required');
    assert.equal(run.status, 'failed');
    assert.equal(run.redacted_error_code, 'raw_result_unavailable');
    assert.equal(run.output_storage_key, null);
    assert.equal(run.output_sha256, null);
    assert.equal(run.output_byte_length, null);
    assert.equal(metadata.eligibilityAssessment.eligible, false);
    assert.ok(metadata.eligibilityAssessment.reasons.includes('raw_parser_output_not_preserved'));
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM reconciled_records').get().count, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM score_results').get().count, 0);
    assert.throws(() => opened.repositories.replayArtifacts.acceptEligibleRun({
      replayRunId: run.replay_run_id, recordId: 'missing-output-artifact', acceptedAt: new Date().toISOString(),
    }), /parser output artifact is not preserved/i);

    const mismatched = await service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'output-artifact-hash-mismatch',
      replay: { bytes: replayBytes('synthetic output hash mismatch'), filename: 'synthetic-output-hash-mismatch.wowsreplay' },
    });
    const mismatchedRun = opened.db.prepare('SELECT replay_run_id, status, redacted_error_code, output_storage_key, output_sha256, output_byte_length, metadata_json FROM replay_parse_runs ORDER BY rowid DESC LIMIT 1').get();
    const mismatchedMetadata = JSON.parse(mismatchedRun.metadata_json);
    assert.equal(mismatched.status, 'review_required');
    assert.equal(mismatchedRun.status, 'failed');
    assert.equal(mismatchedRun.redacted_error_code, 'raw_result_unavailable');
    assert.equal(mismatchedRun.output_storage_key, null);
    assert.equal(mismatchedRun.output_sha256, null);
    assert.equal(mismatchedRun.output_byte_length, null);
    assert.equal(mismatchedMetadata.eligibilityAssessment.eligible, false);
    assert.ok(mismatchedMetadata.eligibilityAssessment.reasons.includes('raw_parser_output_not_preserved'));
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM reconciled_records').get().count, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM score_results').get().count, 0);

    for (const [fault, payload] of [
      ['byte-length mismatch', 'synthetic output length mismatch'],
      ['invalid storage key', 'synthetic output invalid key'],
    ]) {
      const failed = await service.submitScoreCollection({
        eventId: 'e1', participantId: 'p1', idempotencyKey: 'output-artifact-' + fault.replaceAll(' ', '-'),
        replay: { bytes: replayBytes(payload), filename: payload + '.wowsreplay' },
      });
      const failedRun = opened.db.prepare('SELECT r.replay_run_id, r.status, r.redacted_error_code, r.output_storage_key, r.output_sha256, r.output_byte_length, r.metadata_json FROM replay_parse_runs r JOIN replay_artifacts a ON a.replay_artifact_id = r.replay_artifact_id WHERE a.submission_id = ?').get(failed.submissionId);
      const failedMetadata = JSON.parse(failedRun.metadata_json);
      assert.equal(failed.status, 'review_required', fault);
      assert.equal(failedRun.status, 'failed', fault);
      assert.equal(failedRun.redacted_error_code, 'raw_result_unavailable', fault);
      assert.equal(failedRun.output_storage_key, null, fault);
      assert.equal(failedRun.output_sha256, null, fault);
      assert.equal(failedRun.output_byte_length, null, fault);
      assert.equal(failedMetadata.eligibilityAssessment.eligible, false, fault);
    }
    const missingFile = await service.submitScoreCollection({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'output-artifact-file-missing',
      replay: { bytes: replayBytes('synthetic output file missing'), filename: 'synthetic-output-file-missing.wowsreplay' },
    });
    const missingFileRun = opened.db.prepare('SELECT r.status, r.redacted_error_code, r.output_storage_key, r.metadata_json FROM replay_parse_runs r JOIN replay_artifacts a ON a.replay_artifact_id=r.replay_artifact_id WHERE a.submission_id=?').get(missingFile.submissionId);
    assert.equal(missingFile.status, 'review_required');
    assert.equal(missingFileRun.status, 'failed');
    assert.equal(missingFileRun.redacted_error_code, 'raw_result_unavailable');
    assert.equal(missingFileRun.output_storage_key, null);
    assert.equal(JSON.parse(missingFileRun.metadata_json).eligibilityAssessment.eligible, false);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM reconciled_records').get().count, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM score_results').get().count, 0);
  });
});

 
// These cases exercise the real acceptance transaction with synthetic parser
// evidence in a fully migrated temporary database. They do not activate replay
// score extraction or invoke a parser; the production feature hold is intact.
for (const scenario of [
  {name:'selected occurrence mismatch', selected:'occurrence-other', assessed:'occurrence-match', reason:'selected_game_not_matched'},
  {name:'schedule identity changed since assessment', selected:null, assessed:'occurrence-other', reason:'scheduled_game_changed_before_acceptance'},
  {name:'same arena conflicting measurement',selected:'occurrence-match',assessed:'occurrence-match',reason:'same_battle_conflict'},
  {name:'matching explicit occurrence', selected:'occurrence-match', assessed:'occurrence-match', reason:null},
  {name:'missing-original', selected:'occurrence-match', assessed:'occurrence-match', fault:'missing-original'},
  {name:'tampered-original', selected:'occurrence-match', assessed:'occurrence-match', fault:'tampered-original'},
  {name:'missing-output', selected:'occurrence-match', assessed:'occurrence-match', fault:'missing-output'},
  {name:'tampered-output', selected:'occurrence-match', assessed:'occurrence-match', fault:'tampered-output'},
  {name:'retired-original', selected:'occurrence-match', assessed:'occurrence-match', fault:'retired-original'},
  {name:'missing-identity', selected:'occurrence-match', assessed:'occurrence-match', fault:'missing-identity'},
  {name:'wrong-account', selected:'occurrence-match', assessed:'occurrence-match', fault:'wrong-account'},
  {name:'duplicate-identity', selected:'occurrence-match', assessed:'occurrence-match', fault:'duplicate-identity'},
  {name:'identity-update-ignored', selected:'occurrence-match', assessed:'occurrence-match', fault:'identity-update-ignored'},
]) {
  test('acceptance transaction: '+scenario.name, async () => {
    await withSetup(async ({ opened }) => {
      const db=opened.db;
      const time='2026-11-08T12:30:00.000Z';
      const config=JSON.stringify({rulePackage:{scoreFieldPolicy:{schemaVersion:2,requiredCoreFields:['damage']}}});
      const hash=createHash('sha256').update(config).digest('hex');
      // Seed a synthetic confirmed event and two occurrences. The second
      // occurrence is now void; replay evidence independently matches the first.
      db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('occurrence-draft','v1','{}','complete_for_host_review','synthetic-admin','synthetic-admin',?,?,?)").run(time,time,time);
      db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('occurrence-review','occurrence-draft',1,'v1','v1',?,'approved_for_prerequisites','synthetic-admin',?)").run(hash,time);
      db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('occurrence-confirmation','occurrence-draft',1,'v1','v1',?,'occurrence-review',?,'synthetic-admin',?)").run(hash,hash,time);
      db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES('occurrence-config','e1',1,'occurrence-confirmation',?,?,'synthetic-admin',?,'Synthetic acceptance fixture')").run(config,hash,time);
      db.exec("UPDATE events SET starts_at='2026-11-08T11:00:00.000Z',ends_at='2026-11-08T13:00:00.000Z' WHERE event_id='e1'");
      const insertGame=db.prepare("INSERT INTO event_games(game_id,event_id,event_configuration_id,round_number,game_number,score_kind,starts_at,ends_at,map_name,battle_mode,status,created_at,primary_metric) VALUES(?,'e1','occurrence-config',1,?,'damage','2026-11-08T11:00:00.000Z','2026-11-08T13:00:00.000Z','spaces/test','RandomBattle',?,?,'damage')");
      insertGame.run('occurrence-match',1,'open',time);
      insertGame.run('occurrence-other',2,'void',time);
      opened.repositories.participantGameAccounts.recordVerified({participantId:'p1',realm:'NA',accountDbId:'123456',verifiedBy:'synthetic-admin',evidenceReference:'synthetic test account'});
      const submissionId='occurrence-submission',runId='occurrence-run',artifactId='occurrence-artifact';

      const originalBytes=replayBytes('synthetic acceptance boundary');
      const originalKey='replays/synthetic-acceptance.wowsreplay';
      await fs.mkdir(path.join(opened.artifactsPath,'replays'),{recursive:true});
      await fs.writeFile(path.join(opened.artifactsPath,...originalKey.split('/')),originalBytes);
      db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES(?,'e1','p1','synthetic-acceptance','review_required',?,?)").run(submissionId,time,JSON.stringify({occurrence_game_id:scenario.selected}));
      db.prepare("INSERT INTO replay_artifacts(replay_artifact_id,submission_id,storage_key,sha256,media_type,byte_length,original_filename,created_at) VALUES(?,?,?,?,'application/x-world-of-warships-replay',?,'synthetic.wowsreplay',?)").run(artifactId,submissionId,originalKey,createHash('sha256').update(originalBytes).digest('hex'),originalBytes.length,time);
      const output=await storeReplayResultOutput({opened,rawResultBytes:Buffer.from('{"synthetic":true,"damage":0}')});
      const metadata={eligibilityAssessment:{eligible:true},eventConfigurationId:'occurrence-config',requiredFields:['damage'],
        battleStartUtc:'2026-11-08T12:00:00.000Z',mapName:'spaces/test',gameType:'RandomBattle',
        scheduledGameAssessment:{matches:true,matchingGameCount:1,matchedGameId:scenario.assessed},
        replayIdentity:{realm:'NA',accountDbId:'123456'},arenaUniqueId:'synthetic-occurrence'};
      db.prepare("INSERT INTO replay_parse_runs(replay_run_id,replay_artifact_id,parser_name,parser_version,status,started_at,finished_at,output_storage_key,output_sha256,output_byte_length,metadata_json) VALUES(?,?,'synthetic','1','review_required',?,?,?,?,?,?)").run(runId,artifactId,time,time,output.storageKey,output.sha256,output.byteLength,JSON.stringify(metadata));
      db.prepare("INSERT INTO replay_identity_reviews(identity_review_id,replay_run_id,participant_id,replay_account_db_id,verification_status,verification_method,created_at) VALUES('occurrence-review-id',?,'p1','123456','pending','pending_local_review',?)").run(runId,time);
      const candidate=db.prepare("INSERT INTO replay_field_candidates(replay_candidate_id,replay_run_id,field_name,raw_value_json,normalized_value_json,source_path,candidate_status,review_state,created_at) VALUES(?,?,?,?,?,? ,?,'review_required',?)");
      for(const field of ['result','player','map','mode','battleStart','credits','freeXp','damage','xp','kills']) {
        const known=field==='damage';
        candidate.run('occurrence-'+field,runId,field,known?'0':null,known?'0':null,'synthetic.'+field,known?'candidate':'missing',time);
      }
      if (scenario.reason==='same_battle_conflict') {
        db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES('prior-result','e1','p1','prior-key','completed',?,?)").run(time,JSON.stringify({intake_source:'discord'}));
        db.prepare("INSERT INTO replay_artifacts(replay_artifact_id,submission_id,storage_key,sha256,media_type,byte_length,original_filename,created_at) VALUES('prior-art','prior-result','prior.wowsreplay',?,'application/x-world-of-warships-replay',10,'prior.wowsreplay',?)").run('7'.repeat(64),time);
        db.prepare("INSERT INTO replay_parse_runs(replay_run_id,replay_artifact_id,parser_name,parser_version,status,started_at,finished_at,metadata_json) VALUES('prior-run','prior-art','synthetic','1','review_required',?,?,?)").run(time,time,JSON.stringify(metadata));
        candidate.run('prior-damage','prior-run','damage','99','99','synthetic.damage','candidate',time);
      }
      if (scenario.fault) {
        const originalPath=path.join(opened.artifactsPath,...originalKey.split('/'));
        const outputPath=path.join(opened.artifactsPath,...output.storageKey.split('/'));
        switch (scenario.fault) {
          case 'missing-original': await fs.unlink(originalPath); break;
          case 'tampered-original': await fs.writeFile(originalPath,Buffer.alloc(originalBytes.length,65)); break;
          case 'missing-output': await fs.unlink(outputPath); break;
          case 'tampered-output': await fs.writeFile(outputPath,Buffer.alloc(output.byteLength,65)); break;
          case 'retired-original': db.prepare("UPDATE replay_artifacts SET deletion_state='deleted' WHERE replay_artifact_id=?").run(artifactId); break;
          case 'missing-identity': db.prepare('DELETE FROM replay_identity_reviews WHERE replay_run_id=?').run(runId); break;
          case 'wrong-account': db.prepare("UPDATE replay_identity_reviews SET replay_account_db_id='654321' WHERE replay_run_id=?").run(runId); break;
          case 'duplicate-identity': db.prepare("INSERT INTO replay_identity_reviews(identity_review_id,replay_run_id,participant_id,replay_account_db_id,verification_status,verification_method,created_at) VALUES('second-review',?,'p1','123456','pending','pending_local_review',?)").run(runId,time); break;
          case 'identity-update-ignored': db.exec('CREATE TEMP TRIGGER suppress_identity_confirmation BEFORE UPDATE ON replay_identity_reviews BEGIN SELECT RAISE(IGNORE); END'); break;
          default: assert.fail('Unknown fault');
        }
        const snapshot=()=>['submissions','replay_artifacts','replay_parse_runs','replay_identity_reviews','replay_field_candidates','reconciled_records','reconciled_fields','submission_game_assignments','score_results'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
        const previous=snapshot();
        assert.throws(()=>opened.repositories.replayArtifacts.acceptEligibleRun({replayRunId:runId,recordId:'occurrence-record',acceptedAt:time}),/integrity verification|missing, ambiguous or mismatched|changed before acceptance/);
        assert.deepEqual(snapshot(),previous);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
        assert.equal(db.isTransaction,false);
        return;
      }
      const result=opened.repositories.replayArtifacts.acceptEligibleRun({replayRunId:runId,recordId:'occurrence-record',acceptedAt:time});
      if(scenario.reason) {
        assert.equal(result.status,'review_required');
        assert.equal(result.acceptanceReasonCode,scenario.reason);
        if (scenario.reason==='same_battle_conflict') {
          const saved=JSON.parse(db.prepare('SELECT event_metadata_json FROM submissions WHERE submission_id=?').get(submissionId).event_metadata_json);
          assert.deepEqual(saved.automatic_acceptance_assessment.conflict,{fields:['damage'],submissionIds:['prior-result'],replayRunId:runId,gameId:'occurrence-match'});
          assert.equal(db.prepare("SELECT status FROM submissions WHERE submission_id='prior-result'").get().status,'completed');
        }
        const persisted=db.prepare('SELECT status,event_metadata_json FROM submissions WHERE submission_id=?').get(submissionId);
        assert.equal(persisted.status,'review_required');
        assert.equal(JSON.parse(persisted.event_metadata_json).automatic_acceptance_assessment.reason_code,scenario.reason);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reconciled_records WHERE submission_id=?').get(submissionId).n,0);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submission_game_assignments WHERE submission_id=?').get(submissionId).n,0);
        assert.equal(db.prepare('SELECT verification_status FROM replay_identity_reviews WHERE replay_run_id=?').get(runId).verification_status,'pending');
      } else {
        assert.equal(result.status,'completed');
        assert.equal(result.gameAssignment.gameId,'occurrence-match');
        assert.equal(db.prepare('SELECT game_id FROM submission_game_assignments WHERE submission_id=?').get(submissionId).game_id,'occurrence-match');
        assert.equal(db.prepare("SELECT selected_value_json FROM reconciled_fields WHERE record_id='occurrence-record' AND field_name='damage'").get().selected_value_json,'0');
      }
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM score_results').get().n,0);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
      assert.equal(db.isTransaction,false);
    });
  });
}

test('migrated database: historical arena-bound log lineage survives account replacement and rejects a corrected field', async () => {
  await withSetup(async ({ opened }) => {
    // Synthetic legacy retained evidence only; this does not enable raw-log
    // intake or the held replay parser in production.
    const db=opened.db;
    const opening='2026-11-08T11:00:00.000Z', accepted='2026-11-08T12:30:00.000Z';
    const selected='2026-11-08T12:40:00.000Z', revoked='2026-11-08T13:00:00.000Z';
    const actor={role:'administrator',identity:'synthetic-admin'};
    const policy=publishedFixturePolicy({stages:[{format:'swiss',rounds:2}],seeding:'registration',placement:'adjacent',reseed:false,separate:false,resetFinal:false,scoring:'points',win:3,draw:1,loss:0,byePoints:0,bestN:null,tiebreaks:FIXED_METRIC_TIEBREAKS,drawSeed:'synthetic'});
    const items=['personal_score','team_score','detailed_report','credits_xp','replay','python_log'].map(id=>({id,status:['replay','python_log'].includes(id)?'optional':'not_collected'}));
    const config=JSON.stringify({rulePackage:{tournamentPolicy:{status:'host_review_required',policy},scoreFieldPolicy:{schemaVersion:2,requiredCoreFields:['damage']},evidenceCollectionPolicy:{schemaVersion:1,status:'host_selected_policy_occurrence_enforced',scope:'per_occurrence_override',items}}});
    const hash=createHash('sha256').update(config).digest('hex');
    db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('arena-draft','v1','{}','complete_for_host_review','synthetic-admin','synthetic-admin',?,?,?)").run(opening,opening,opening);
    db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('arena-review','arena-draft',1,'v1','v1',?,'approved_for_prerequisites','synthetic-admin',?)").run(hash,opening);
    db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('arena-confirmation','arena-draft',1,'v1','v1',?,'arena-review',?,'synthetic-admin',?)").run(hash,hash,opening);
    db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES('arena-config','e1',1,'arena-confirmation',?,?,'synthetic-admin',?,'Synthetic historical evidence')").run(config,hash,opening);
    db.exec("UPDATE events SET format='recurring',starts_at='2026-11-08T11:00:00.000Z',ends_at='2026-11-08T13:00:00.000Z' WHERE event_id='e1'; UPDATE event_participants SET team_assignment='Blue' WHERE event_id='e1' AND participant_id='p1'");
    db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES('p2','synthetic-opponent','Synthetic Opponent',?,?)").run(opening,opening);
    db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,team_assignment,joined_at) VALUES('e1','p2','participant','Red',?)").run(opening);
    db.prepare("INSERT INTO event_games(game_id,event_id,event_configuration_id,round_number,game_number,score_kind,starts_at,ends_at,map_name,battle_mode,status,created_at,primary_metric) VALUES('arena-game','e1','arena-config',1,1,'damage',?,'2026-11-08T13:00:00.000Z','spaces/test','RandomBattle','planned',?,'damage')").run(opening,opening);
    db.prepare("INSERT INTO event_game_evidence_policies(game_id,statuses_json,policy_version,updated_by,updated_at,reason) VALUES('arena-game',?,1,'synthetic-admin',?,'Synthetic evidence policy')").run(JSON.stringify(items),opening);
    const state={stageIndex:0,rosterMode:'team',policy,entrants:[{id:'Blue'},{id:'Red'}],stageSeeds:['Blue','Red'],withdrawn:[],rounds:[],completed:[],finished:false};
    db.prepare('INSERT INTO published_fixture_revisions VALUES(?,?,?)').run('e1',1,JSON.stringify(state));
    db.prepare('INSERT INTO published_fixture_revisions VALUES(?,?,?)').run('e1',2,JSON.stringify({...state,rounds:[[{a:'Blue',b:'Red',lane:'swiss',bye:false,outcome:null}]]}));
    const service=createPublishedFixtureService({db});
    const binding=service.change('e1',{action:'bind_game',revision:2,gameId:'arena-game',roundIndex:0,index:0,reason:'Synthetic fixture binding'},actor).gameBinding;
    const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value;}catch(error){db.exec('ROLLBACK');throw error;}};
    tx(()=>{captureGameOpeningSnapshot({db,eventId:'e1',gameId:'arena-game',openedAt:opening});db.exec("UPDATE event_games SET status='open' WHERE game_id='arena-game'");});

    const accounts=opened.repositories.participantGameAccounts;
    const account=accounts.recordVerified({participantId:'p1',realm:'NA',accountDbId:'123456',verifiedBy:actor.identity,evidenceReference:'synthetic original account',verifiedAt:opening});
    const submissionId='arena-submission',runId='arena-run',artifactId='arena-artifact',recordId='arena-record';
    const replay=replayBytes('synthetic historical arena');
    const replayHash=createHash('sha256').update(replay).digest('hex');
    const logBytes=Buffer.from('synthetic historical battle log');
    const logHash=createHash('sha256').update(logBytes).digest('hex');
    const replayKey='replays/synthetic-arena.wowsreplay',logKey='participant-logs/synthetic-arena.log';
    await fs.mkdir(path.join(opened.artifactsPath,'replays'),{recursive:true});
    await fs.mkdir(path.join(opened.artifactsPath,'participant-logs'),{recursive:true});
    await fs.writeFile(path.join(opened.artifactsPath,...replayKey.split('/')),replay);
    await fs.writeFile(path.join(opened.artifactsPath,...logKey.split('/')),logBytes);
    db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES(?,'e1','p1','synthetic-arena','review_required',?,?)").run(submissionId,accepted,JSON.stringify({occurrence_game_id:'arena-game',replay_sha256:replayHash,battle_log_sha256:logHash}));
    db.prepare("INSERT INTO replay_artifacts(replay_artifact_id,submission_id,storage_key,sha256,media_type,byte_length,original_filename,created_at) VALUES(?,?,?,?,'application/x-world-of-warships-replay',?,'synthetic.wowsreplay',?)").run(artifactId,submissionId,replayKey,replayHash,replay.length,accepted);
    db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('arena-log',?,'participant_python_log',?,?,'python-log-v1',?,?,'participant_battle_log','{}')").run(submissionId,logKey,logHash,accepted,logBytes.length);
    opened.repositories.eventGames.associateEvidenceSubmission({submissionId,gameId:'arena-game',evidenceKind:'replay_python_log',evidenceCategory:'replay_python_log',actorIdentity:'synthetic',associatedAt:accepted});
    const output=await storeReplayResultOutput({opened,rawResultBytes:Buffer.from('{"synthetic":true,"damage":1}')});
    const arena='123456789';
    const metadata={eligibilityAssessment:{eligible:true},eventConfigurationId:'arena-config',eventConfigurationVersion:1,eventConfigurationSha256:hash,requiredFields:['damage'],
      battleStartUtc:'2026-11-08T12:00:00.000Z',mapName:'spaces/test',gameType:'RandomBattle',scheduledGameAssessment:{matches:true,matchingGameCount:1,matchedGameId:'arena-game'},
      replayIdentity:{realm:'NA',accountDbId:'123456'},arenaUniqueId:arena,
      participantPythonLogCorrelation:{status:'matched',matchCount:1,expectedArenaUniqueId:arena,mappingVersion:'python-log-crosswalk-2026-11-12.v1',parser:{name:'dwbot-python-log-structural',version:'1'},source:{sha256:logHash},candidatePaths:['data.shipsKilled'],replayMetadataAnchor:{method:'arena-id-only',parser:{name:'wows-replay-parser',version:'0.1.4'}}}};
    db.prepare("INSERT INTO replay_parse_runs(replay_run_id,replay_artifact_id,parser_name,parser_version,status,started_at,finished_at,output_storage_key,output_sha256,output_byte_length,metadata_json) VALUES(?,?,'synthetic','1','review_required',?,?,?,?,?,?)").run(runId,artifactId,accepted,accepted,output.storageKey,output.sha256,output.byteLength,JSON.stringify(metadata));
    db.prepare("INSERT INTO replay_identity_reviews(identity_review_id,replay_run_id,participant_id,replay_account_db_id,verification_status,verification_method,created_at) VALUES('arena-identity',?,'p1','123456','pending','pending_local_review',?)").run(runId,accepted);
    const insertField=db.prepare("INSERT INTO replay_field_candidates(replay_candidate_id,replay_run_id,field_name,raw_value_json,normalized_value_json,source_path,candidate_status,review_state,created_at) VALUES(?,?,?,?,?,?,?,'review_required',?)");
    for(const field of ['result','player','map','mode','battleStart','credits','freeXp','damage','xp','kills']){
      const known=field==='damage';
      insertField.run('arena-'+field,runId,field,known?'1':null,known?'1':null,'synthetic.'+field,known?'candidate':'missing',accepted);
    }
    const logRepo=opened.repositories.pythonLogCandidates;
    assert.equal(logRepo.recordMatchedCandidates({evidenceId:'arena-log',submissionId,evidenceSha256:logHash,arenaUniqueId:arena,parserVersion:'1',mappingVersion:'python-log-crosswalk-2026-11-12.v1',eventConfigurationId:'arena-config',eventConfigurationVersion:1,eventConfigurationSha256:hash,clientBuild:null,clientBuildStatus:'unavailable',matchedAt:accepted,allowedFieldCodes:['kills'],candidates:[{fieldCode:'kills',rawValue:0,normalizedValue:0,unit:'ships',sourcePath:'data.shipsKilled',lineNumber:1,status:'mapped'}]}).recorded,true);
    assert.equal(opened.repositories.replayArtifacts.acceptEligibleRun({replayRunId:runId,recordId,acceptedAt:accepted}).status,'completed');
    assert.equal(db.prepare('SELECT game_account_link_id FROM replay_identity_reviews WHERE replay_run_id=?').get(runId).game_account_link_id,account.game_account_link_id);
    const candidateId=logRepo.listForSubmission({submissionId}).find(x=>x.fieldCode==='kills').candidateId;
    const reconciled=opened.repositories.reconciliations.selectPythonLogCandidate({recordId,fieldName:'kills',candidateId,eventConfigurationId:'arena-config',actor,localOwnerAuthorized:true,reason:'Synthetic selected historical log',selectedAt:selected});
    assert.equal(reconciled.selectedValue,0);
    assert.equal(reconciled.selectedAt,selected);
    const input={eventId:'e1',gameId:'arena-game',fixtureKey:binding.fixtureKey,expectedRevision:3,submissionId,recordId,metric:'kills'};
    const before=service.read('e1');
    const result=tx(()=>service.inspectArenaBoundLogMetric(input));
    assert.equal(result.value,0);assert.equal(result.participantId,'p1');assert.equal(result.side,'a');assert.equal(result.measurementScope,'participant');
    assert.equal(result.replayRunId,runId);
    accounts.revoke({participantId:'p1',realm:'NA',reason:'Synthetic later account change',revokedAt:revoked});
    assert.equal(accounts.getActive({participantId:'p1',realm:'NA'}),null);
    accounts.recordVerified({participantId:'p1',realm:'NA',accountDbId:'654321',verifiedBy:actor.identity,evidenceReference:'synthetic replacement',verifiedAt:revoked});
    assert.deepEqual(tx(()=>service.verifyArenaBoundLogMetric({...input,expectedArenaBoundRevision:result.arenaBoundRevision})),result);
    // A correction is a separate audited decision, not a retroactive account
    // revocation side effect. The old raw-source token must stop being usable.
    opened.repositories.corrections.applyCorrection({correctionId:'arena-correction',recordId,fieldName:'kills',priorValueJson:'0',correctedValueJson:'2',actorIdentity:actor.identity,actorRole:actor.role,reason:'Synthetic retrospective evidence correction',correctedAt:'2026-11-08T13:10:00.000Z'});
    assert.throws(()=>tx(()=>service.verifyArenaBoundLogMetric({...input,expectedArenaBoundRevision:result.arenaBoundRevision})),{code:'selected_log_provenance_unavailable'});
    assert.equal(db.prepare("SELECT selected_correction_id FROM reconciled_fields WHERE record_id=? AND field_name='kills'").get(recordId).selected_correction_id,'arena-correction');
    assert.deepEqual(service.read('e1'),before);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM score_results').get().n,0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});


// Append to tests/replay-submissions.test.js after the existing fixture definitions.
test('replay receipt remains bound to its persisted event and participant on duplicate key', async () => {
  await withSetup(async ({ opened }) => {
    const db = opened.db;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES (?,?,?,?,?,?)')
      .run('p2','synthetic-scope-p2','Synthetic scope participant',now,now,'active');
    db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES ('e2','SYN2','Synthetic scope event','pilot','UTC','active','pending','r1',?,?)").run(now,now);
    for (const [eventId,participantId] of [['e1','p2'],['e2','p1'],['e2','p2']]) {
      db.prepare('INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES (?,?,?,?)').run(eventId,participantId,'participant',now);
    }
    const service = createReplaySubmissionService({ opened, parser, consentNoticeVersion: 'notice-v1' });
    const input = {eventId:'e1',participantId:'p1',idempotencyKey:'scope-regression',replay:{bytes:replayBytes(),filename:'battle.wowsreplay'}};
    const first = await service.submitScoreCollection(input);
    const state = () => JSON.stringify(['submissions','submission_trace_context','replay_artifacts','replay_parse_runs','replay_field_candidates'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()));
    const before = state();
    for (const [eventId,participantId] of [['e1','p2'],['e2','p1'],['e2','p2']]) {
      await assert.rejects(service.submitScoreCollection({...input,eventId,participantId}), /idempotency/i);
      assert.equal(state(),before);
    }
    const duplicate = await service.submitScoreCollection(input);
    assert.equal(duplicate.submissionId,first.submissionId);
    assert.equal(duplicate.duplicate,true);
    assert.equal('eventId' in duplicate,false);
    assert.equal('participantId' in duplicate,false);
    assert.equal(state(),before);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});

test('replay uniqueness-conflict recovery verifies the persisted owner before reuse', async () => {
  await withSetup(async ({ opened }) => {
    const db = opened.db;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES (?,?,?,?,?,?)')
      .run('p2','synthetic-race-p2','Synthetic race participant',now,now,'active');
    db.prepare('INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES (?,?,?,?)').run('e1','p2','participant',now);
    const input = {eventId:'e1',participantId:'p1',idempotencyKey:'scope-winner',replay:{bytes:replayBytes(),filename:'battle.wowsreplay'}};
    const first = await createReplaySubmissionService({ opened, parser, consentNoticeVersion:'notice-v1' }).submitScoreCollection(input);
    const repository = opened.repositories.submissions;
    const state = () => JSON.stringify(['submissions','submission_trace_context','replay_artifacts','replay_parse_runs','replay_field_candidates'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()));
    const before = state();
    // Deterministically enter the real SQLite uniqueness-error recovery path.
    // Only the initial read is hidden; all inserts and subsequent reads are real.
    for (const participantId of ['p1','p2']) {
      let reads = 0;
      const adapted = {...opened,repositories:{...opened.repositories,submissions:{...repository,findByIdempotencyKey:query=>++reads===1?null:repository.findByIdempotencyKey(query)}}};
      const service = createReplaySubmissionService({opened:adapted,parser,consentNoticeVersion:'notice-v1'});
      if (participantId === 'p1') {
        const receipt = await service.submitScoreCollection({...input,participantId});
        assert.equal(receipt.duplicate,true);
        assert.equal(receipt.submissionId,first.submissionId);
      } else {
        await assert.rejects(service.submitScoreCollection({...input,participantId}),/UNIQUE constraint failed: submissions\.idempotency_key/i);
      }
      assert.equal(reads,2);
      assert.equal(state(),before);
      assert.equal(db.isTransaction,false);
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});

test('replay duplicate review participates in an explicitly owned transaction without committing caller writes', async () => {
  await withSetup(async ({ opened }) => {
    const now = new Date().toISOString();
    opened.db.prepare('INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES (?,?,?,?,?,?)')
      .run('p2','synthetic-tx-second','Synthetic Second',now,now,'active');
    opened.db.prepare('INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES (?,?,?,?)')
      .run('e1','p2','participant',now);
    const service = createReplaySubmissionService({ opened, parser, consentNoticeVersion: 'notice-v1' });
    const bytes = replayBytes('transaction ownership');
    const first = await service.submitScoreCollection({ eventId:'e1', participantId:'p1', idempotencyKey:'tx-review-first', replay:{ bytes, filename:'battle.wowsreplay' } });
    const second = await service.submitScoreCollection({ eventId:'e1', participantId:'p2', idempotencyKey:'tx-review-second', replay:{ bytes, filename:'battle.wowsreplay' } });
    const read = () => opened.db.prepare('SELECT submission_id,event_metadata_json FROM submissions ORDER BY submission_id').all();
    const auditCount = () => opened.db.prepare("SELECT count(*) AS n FROM admin_audit_events WHERE action='submission.shared_replay_hash.flagged'").get().n;
    const before = read();
    const auditBefore = auditCount();
    assert.equal(before.length,2);
    assert.ok(before.every(row=>JSON.parse(row.event_metadata_json).cross_participant_duplicate_review.status==='needs_review'));
    opened.db.exec('BEGIN IMMEDIATE');
    try {
      opened.db.prepare("UPDATE submissions SET event_metadata_json=json_remove(event_metadata_json,'$.cross_participant_duplicate_review') WHERE submission_id IN (?,?)").run(first.submissionId,second.submissionId);
      assert.ok(read().every(row=>!JSON.parse(row.event_metadata_json).cross_participant_duplicate_review));
      const review = opened.repositories.replayArtifacts.flagCrossParticipantDuplicate({ replayArtifactId:second.replayArtifactId, detectedAt:now, insideTransaction:true });
      assert.equal(review.status,'needs_review');
      assert.equal(opened.db.isTransaction,true);
      assert.ok(read().every(row=>JSON.parse(row.event_metadata_json).cross_participant_duplicate_review.status==='needs_review'));
      assert.equal(auditCount(),auditBefore+1);
    } finally {
      if (opened.db.isTransaction) opened.db.exec('ROLLBACK');
    }
    assert.deepEqual(read(),before);
    assert.equal(auditCount(),auditBefore);
    assert.equal(opened.db.isTransaction,false);
    assert.throws(()=>opened.repositories.replayArtifacts.flagCrossParticipantDuplicate({ replayArtifactId:second.replayArtifactId, detectedAt:now, insideTransaction:true }),/active transaction/i);
    assert.deepEqual(read(),before);
    assert.equal(auditCount(),auditBefore);
  });
});

// These synthetic migrated-database cases are not a feature activation.
for (const fault of ['receipt', 'artifact', 'duplicate-review']) {
  test('replay-only intake rolls back receipt, artifact and duplicate flags: ' + fault, async () => {
    await withSetup(async ({ opened }) => {
      const db = opened.db;
      const now = new Date().toISOString();
      db.prepare('INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES (?,?,?,?,?,?)')
        .run('p2','atomic-replay-p2','Synthetic second',now,now,'active');
      db.prepare('INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES (?,?,?,?)').run('e1','p2','participant',now);
      const service = createReplaySubmissionService({ opened, parser, consentNoticeVersion:'notice-v1' });
      const bytes = replayBytes('atomic replay');
      await service.submitScoreCollection({eventId:'e1',participantId:'p1',idempotencyKey:'atomic-first',replay:{bytes,filename:'battle.wowsreplay'}});
      const input = {eventId:'e1',participantId:'p2',idempotencyKey:'atomic-second',replay:{bytes,filename:'battle.wowsreplay'}};
      const state = () => ['submissions','submission_trace_context','replay_artifacts','replay_parse_runs','replay_field_candidates','admin_audit_events'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
      const files = async () => (await fs.readdir(path.join(opened.artifactsPath,'replays'),{recursive:true,withFileTypes:true})).filter(entry=>entry.isFile()).map(entry=>path.relative(opened.artifactsPath,path.join(entry.parentPath,entry.name))).sort();
      const before = state();
      const beforeFiles = await files();
      const trigger = fault==='receipt' ? 'BEFORE INSERT ON submissions' : fault==='artifact' ? 'BEFORE INSERT ON replay_artifacts' : 'BEFORE UPDATE OF event_metadata_json ON submissions';
      db.exec("CREATE TEMP TRIGGER synthetic_atomic_failure "+trigger+" BEGIN SELECT RAISE(ABORT,'synthetic atomic failure'); END");
      try {
        await assert.rejects(service.submitScoreCollection(input), /synthetic atomic failure/);
        assert.deepEqual(state(),before);
        assert.deepEqual(await files(),beforeFiles);
        assert.equal(db.isTransaction,false);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
      } finally { db.exec('DROP TRIGGER synthetic_atomic_failure'); }
      const recovered = await service.submitScoreCollection(input);
      assert.equal(recovered.duplicate,false);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submissions').get().n,2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM replay_artifacts').get().n,2);
      assert.equal((await files()).length,beforeFiles.length+1);
      assert.equal(db.isTransaction,false);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    });
  });
}

// The first admission read passes; the later read under BEGIN IMMEDIATE denies.
// The repository read is injected to deterministically model the authorization change.
for (const change of ['participant', 'membership', 'policy']) {
  test('staged replay intake rechecks admission before committing: ' + change, async () => {
    await withSetup(async ({ opened }) => {
      const db = opened.db;
      const original = opened.repositories.submissions;
      let transactionalRead = false;
      const check = () => { if (db.isTransaction) transactionalRead = true; return db.isTransaction; };
      const submissions = {
        ...original,
        getParticipantConsent(query) {
          const row = original.getParticipantConsent(query);
          return change === 'participant' && check() ? { ...row, deletionState: 'deleted' } : row;
        },
        getEventMembership(query) {
          const row = original.getEventMembership(query);
          return change === 'membership' && check() ? { ...row, eventRole: 'spectator' } : row;
        },
      };
      const eventConfigurations = { getLatest() {
        const denied = change === 'policy' && check();
        return { configuration: { rulePackage: { evidenceCollectionPolicy: {
          scope: 'tournament_wide', items: ['personal_score','team_score','detailed_report','credits_xp','replay','python_log']
            .map(id => ({ id, status: denied && id === 'replay' ? 'not_collected' : 'optional' })),
        } } } };
      } };
      const adapted = { ...opened, repositories: { ...opened.repositories, submissions, eventConfigurations } };
      const service = createReplaySubmissionService({ opened: adapted, parser, consentNoticeVersion: 'notice-v1' });
      const input = { eventId:'e1', participantId:'p1', intakeSource:'participant_viewer', idempotencyKey:'staged-admission-'+change,
        replay:{ bytes:replayBytes('admission race'), filename:'battle.wowsreplay' } };
      const reason = { participant:/Participant is not available/, membership:/Participant is not eligible/, policy:/does not collect replay/ }[change];
      await assert.rejects(service.submitScoreCollection(input), reason);
      assert.equal(transactionalRead, true);
      for (const table of ['submissions','submission_trace_context','replay_artifacts','replay_parse_runs']) {
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,0);
      }
      const entries = await fs.readdir(path.join(opened.artifactsPath,'replays'),{recursive:true,withFileTypes:true});
      assert.equal(entries.filter(entry=>entry.isFile()).length,0);
      assert.equal(db.isTransaction,false);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    });
  });
}

test('selected replay game uses captured evidence policy for each intake channel, not latest configuration', async () => {
  for (const intakeSource of ['local_browser','participant_viewer','discord']) {
    await withSetup(async ({ opened }) => {
      const db=opened.db;
      const at='2026-11-08T11:00:00.000Z';
      const ids=['personal_score','team_score','detailed_report','credits_xp','replay','python_log'];
      const policy=status=>({schemaVersion:1,scope:'tournament_wide',status:'host_selected_policy_tournament_wide',
        items:ids.map(id=>({id,status:id==='replay'?status:'optional'}))});
      for (const [i,status] of [[1,'not_collected'],[2,'optional']]) {
        const config=JSON.stringify({rulePackage:{evidenceCollectionPolicy:policy(status)}});
        const digest=createHash('sha256').update(config).digest('hex');
        const draft='frozen-draft-'+i, review='frozen-review-'+i, confirmation='frozen-confirmation-'+i, configuration='frozen-config-'+i;
        db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES(?,'v1','{}','complete_for_host_review','admin','admin',?,?,?)").run(draft,at,at,at);
        db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES(?,?,1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(review,draft,digest,at);
        db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES(?,?,1,'v1','v1',?,?,?,'admin',?)").run(confirmation,draft,digest,review,digest,at);
        db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES(?,'e1',?,?,?,?,'admin',?,'Synthetic frozen policy')").run(configuration,i,confirmation,config,digest,at);
      }
      db.prepare("INSERT INTO event_games(game_id,event_id,event_configuration_id,round_number,game_number,score_kind,starts_at,ends_at,map_name,battle_mode,status,created_at,primary_metric) VALUES('frozen-game','e1','frozen-config-1',1,1,'damage',?,'2026-11-08T13:00:00.000Z','spaces/test','RandomBattle','planned',?,'damage')").run(at,at);
      db.exec('BEGIN IMMEDIATE');
      try {
        captureGameOpeningSnapshot({db,eventId:'e1',gameId:'frozen-game',openedAt:at});
        db.exec("UPDATE event_games SET status='open' WHERE game_id='frozen-game'; COMMIT");
      } catch(error) { db.exec('ROLLBACK'); throw error; }
      const service=createReplaySubmissionService({opened,parser});
      await assert.rejects(service.submitScoreCollection({eventId:'e1',gameId:'frozen-game',participantId:'p1',intakeSource,idempotencyKey:'frozen-'+intakeSource,
        replay:{bytes:replayBytes(),filename:'synthetic.wowsreplay'}}),/does not collect replay/);
      for(const table of ['submissions','submission_trace_context','replay_artifacts','replay_parse_runs'])assert.equal(db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,0);
      assert.equal(db.isTransaction,false);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    });
  }
});

for (const firstSource of ['participant_viewer','discord']) {
  test('cross-channel replay reuses one artifact and durable receipt starting with ' + firstSource,async()=>{
    await withSetup(async ({opened})=>{
      const items=['personal_score','team_score','detailed_report','credits_xp','replay','python_log']
        .map(id=>({id,status:id==='replay'?'required':'not_collected'}));
      const configured={configuration:{rulePackage:{evidenceCollectionPolicy:{scope:'tournament_wide',items}}}};
      const runtime={...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest:()=>configured}}};
      const service=createReplaySubmissionService({opened:runtime,parser,consentNoticeVersion:'notice-v1'});
      const submit=(intakeSource,idempotencyKey,bytes=replayBytes())=>service.submitScoreCollection({
        eventId:'e1',participantId:'p1',intakeSource,idempotencyKey,replay:{bytes,filename:intakeSource+'.wowsreplay'}
      });
      const secondSource=firstSource==='discord'?'participant_viewer':'discord';
      const key=source=>source==='discord'?'discord:synthetic-interaction':'reader-replay:synthetic-request';
      const original=await submit(firstSource,key(firstSource));
      const scope={eventId:'e1',participantId:'p1',gameId:null,intakeSource:secondSource,
        idempotencyKey:key(secondSource),sha256:createHash('sha256').update(replayBytes()).digest('hex')};
      opened.db.exec('BEGIN IMMEDIATE');
      try {
        for(const changed of [{gameId:'other-game'},{eventId:'other-event'},{participantId:'other-player'}])
          assert.equal(opened.repositories.submissions.reuseReplay({...scope,...changed}),null);
      } finally { opened.db.exec('ROLLBACK'); }
      const recovered=await submit(secondSource,key(secondSource));
      assert.equal(recovered.submissionId,original.submissionId);
      assert.equal(recovered.duplicate,true);
      assert.equal((await submit(secondSource,key(secondSource))).submissionId,original.submissionId);
      assert.equal(opened.repositories.submissions.findByIdempotencyKey({idempotencyKey:key(secondSource)}).submissionId,original.submissionId);
      await assert.rejects(submit(secondSource,key(secondSource),replayBytes('changed')),/idempotency/i);
      for(const table of ['submissions','replay_artifacts']) assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,1);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM replay_staging_claims').get().n,0);
      assert.notEqual((await submit(secondSource,key(secondSource)+'-other',replayBytes('changed'))).submissionId,original.submissionId);
    });
  });
}

test('concurrent Discord and Reader uploads on separate connections claim one replay and parser run',async()=>{
  await withSetup(async ({opened,dataDir})=>{
    const second=openDatabase({dataDir});
    try {
      const eventConfigurations={getLatest:()=>({configuration:{rulePackage:{evidenceCollectionPolicy:{
        scope:'tournament_wide',items:['personal_score','team_score','detailed_report','credits_xp','replay','python_log'].map(id=>({id,status:'optional'}))
      }}}})};
      const service=connection=>createReplaySubmissionService({
        opened:{...connection,repositories:{...connection.repositories,eventConfigurations}},parser
      });
      const request=(intakeSource,idempotencyKey)=>({intakeSource,idempotencyKey,eventId:'e1',participantId:'p1',
        replay:{bytes:replayBytes(),filename:'same.wowsreplay'}});
      const inputs=[request('discord','discord:parallel'),request('participant_viewer','reader-replay:parallel')];
      const results=await Promise.all([opened,second].map((db,i)=>service(db).submitScoreCollection(inputs[i])));
      assert.equal(results[0].submissionId,results[1].submissionId);
      assert.equal(results.filter(row=>row.duplicate).length,1);
      for(const input of inputs) assert.equal(second.repositories.submissions.findByIdempotencyKey(input).submissionId,results[0].submissionId);
      for(const table of ['submissions','replay_artifacts','replay_parse_runs']) {
        assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,1,table);
      }
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM replay_staging_claims').get().n,0);
      assert.deepEqual(opened.db.prepare('PRAGMA foreign_key_check').all(),[]);
    } finally {second.close();}
  });
});
