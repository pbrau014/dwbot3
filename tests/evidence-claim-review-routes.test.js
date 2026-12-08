import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';

async function withServer(actor, apiServices, run) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-evidence-routes-'));
  const opened = openDatabase({ dataDir });
  const app = await startLocalServer({ dataDir, opened, resolveLocalActor: async () => actor, apiServices });
  try { await run(app); }
  finally { await app.close(); opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

async function session(app) {
  const response = await fetch(app.origin + '/api/session', {
    method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ launchToken: app.launchToken }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).sessionToken;
}

function headers(app, token, contentType = 'application/json') {
  return { origin: app.origin, 'x-dwbot-session-token': token, 'content-type': contentType };
}

test('owner-local admin routes list private screenshot and score-claim queues and submit reasoned decisions', async () => {
  const actor = { identity: 'synthetic-admin', participantId: 'admin-1', role: 'administrator' };
  const calls = [];
  const apiServices = {
    screenshotEvidence: {
      listReviewQueue: (input) => { calls.push(['screenshots', input]); return [{ uploadId: 'upload_1234567890123456', screenshotKind: 'team_score' }]; },
      review: async (input) => { calls.push(['screenshotReview', input]); return { uploadId: input.uploadId, reviewState: input.decision }; },
    },
    participantManualRewardClaimReview: {
      listReviewQueue: (input) => { calls.push(['claims', input]); return [{ claimId: 'claim-1', metricCode: 'base_xp', value: 949 }]; },
      review: async (input) => { calls.push(['claimReview', input]); return { claimId: input.claimId, reviewState: input.decision }; },
    },
  };

  await withServer(actor, apiServices, async (app) => {
    const token = await session(app);
    const screenshotQueue = await fetch(app.origin + '/api/screenshot-evidence?reviewState=pending_review', { headers: headers(app, token) });
    assert.equal(screenshotQueue.status, 200);
    assert.equal((await screenshotQueue.json()).items[0].screenshotKind, 'team_score');
    const claimQueue = await fetch(app.origin + '/api/participant-reward-claims', { headers: headers(app, token) });
    assert.equal(claimQueue.status, 200);
    assert.equal((await claimQueue.json()).items[0].metricCode, 'base_xp');

    const screenshotReview = await fetch(app.origin + '/api/screenshot-evidence/upload_1234567890123456/review', {
      method: 'POST', headers: headers(app, token), body: JSON.stringify({ decision: 'accepted', reason: 'Matches the submitted battle.' }),
    });
    assert.equal(screenshotReview.status, 200);
    assert.equal((await screenshotReview.json()).reviewState, 'accepted');

    const missingComparison = await fetch(app.origin + '/api/participant-reward-claims/claim-1/review', {
      method: 'POST', headers: headers(app, token), body: JSON.stringify({ decision: 'accepted_for_score', reason: 'Checked against the accepted Team Score screenshot.' }),
    });
    assert.equal(missingComparison.status, 400);

    const claimReview = await fetch(app.origin + '/api/participant-reward-claims/claim-1/review', {
      method: 'POST', headers: headers(app, token), body: JSON.stringify({ decision: 'accepted_for_score', reason: 'Checked against the accepted Team Score screenshot.', sourceComparisonReviewed: false }),
    });
    assert.equal(claimReview.status, 200);
    assert.equal((await claimReview.json()).reviewState, 'accepted_for_score');
    assert.equal(calls.filter(([name]) => name === 'screenshotReview')[0][1].actor.identity, 'synthetic-admin');
    assert.equal(calls.filter(([name]) => name === 'claimReview')[0][1].reason, 'Checked against the accepted Team Score screenshot.');
  });
});

test('participant sessions cannot list or decide on private screenshot evidence or score claims', async () => {
  const actor = { identity: 'synthetic-player', participantId: 'player-1', role: 'participant' };
  await withServer(actor, {
    screenshotEvidence: { listReviewQueue: () => { throw new Error('must not be called'); }, review: async () => { throw new Error('must not be called'); } },
    participantManualRewardClaimReview: { listReviewQueue: () => { throw new Error('must not be called'); }, review: async () => { throw new Error('must not be called'); } },
  }, async (app) => {
    const token = await session(app);
    for (const url of ['/api/screenshot-evidence', '/api/participant-reward-claims']) {
      const response = await fetch(app.origin + url, { headers: headers(app, token) });
      assert.equal(response.status, 403, url);
    }
    const screenshotDecision = await fetch(app.origin + '/api/screenshot-evidence/upload_1234567890123456/review', {
      method: 'POST', headers: headers(app, token), body: JSON.stringify({ decision: 'accepted', reason: 'not allowed' }),
    });
    assert.equal(screenshotDecision.status, 403);
    const claimDecision = await fetch(app.origin + '/api/participant-reward-claims/claim-1/review', {
      method: 'POST', headers: headers(app, token), body: JSON.stringify({ decision: 'accepted_for_score', reason: 'not allowed' }),
    });
    assert.equal(claimDecision.status, 403);
  });
});

test('owner-local python.log candidate reconciliation route requires reviewed admin input and preserves the service boundary', async () => {
  const actor = { identity: 'synthetic-admin', participantId: 'admin-1', role: 'administrator' };
  const calls = [];
  const reconciliation = { reconcile: async (input) => { calls.push(input); return { recordId: input.recordId, fieldName: input.fieldName, selectedValue: 5 }; } };
  await withServer(actor, { pythonLogCandidateReconciliation: reconciliation }, async (app) => {
    const token = await session(app);
    const missingAcknowledgement = await fetch(app.origin + '/api/python-log-candidates/candidate-1/reconcile', {
      method: 'POST', headers: headers(app, token),
      body: JSON.stringify({ recordId: 'record-1', fieldName: 'damage', reason: 'Matched the same battle.', sourceComparisonReviewed: false }),
    });
    assert.equal(missingAcknowledgement.status, 400);
    assert.equal(calls.length, 0);
    const selected = await fetch(app.origin + '/api/python-log-candidates/candidate-1/reconcile', {
      method: 'POST', headers: headers(app, token),
      body: JSON.stringify({ recordId: 'record-1', fieldName: 'damage', reason: 'Matched the same battle.', sourceComparisonReviewed: true }),
    });
    assert.equal(selected.status, 200);
    assert.equal((await selected.json()).selectedValue, 5);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].candidateId, 'candidate-1');
    assert.equal(calls[0].actor.identity, 'synthetic-admin');
  });
});

test('participant sessions cannot use the python.log candidate reconciliation route', async () => {
  const actor = { identity: 'synthetic-player', participantId: 'player-1', role: 'participant' };
  await withServer(actor, { pythonLogCandidateReconciliation: { reconcile: async () => { throw new Error('must not be called'); } } }, async (app) => {
    const token = await session(app);
    const response = await fetch(app.origin + '/api/python-log-candidates/candidate-1/reconcile', {
      method: 'POST', headers: headers(app, token),
      body: JSON.stringify({ recordId: 'record-1', fieldName: 'damage', reason: 'not allowed', sourceComparisonReviewed: true }),
    });
    assert.equal(response.status, 403);
  });
});
